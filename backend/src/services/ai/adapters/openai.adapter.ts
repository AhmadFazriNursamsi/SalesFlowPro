import { AIProviderAdapter, AIRequest, AIResponse, AIToolCall, AIProviderError } from '../types';
import { getDefaultModel } from '../modelCatalog';

export class OpenAIAdapter implements AIProviderAdapter {
  readonly providerCode = 'OPENAI' as const;

  async generateResponse(input: AIRequest, apiKey: string): Promise<AIResponse> {
    if (!apiKey) {
      throw new AIProviderError('OPENAI_API_KEY_REQUIRED: API Key OpenAI belum dikonfigurasi.', 'PROVIDER_NOT_CONFIGURED', 400);
    }

    const endpoint = input.endpoint || 'https://api.openai.com/v1';
    const model = input.modelName || getDefaultModel('OPENAI');
    const url = `${endpoint.replace(/\/+$/, '')}/chat/completions`;

    const messages: any[] = [];
    if (input.systemInstruction) {
      messages.push({ role: 'system', content: input.systemInstruction });
    }

    for (const m of input.messages) {
      if (m.role === 'tool') {
        messages.push({
          role: 'tool',
          tool_call_id: m.toolCallId || 'call_default',
          content: m.content
        });
      } else if (m.role === 'assistant') {
        const item: any = { role: 'assistant', content: m.content || null };
        if (m.toolCalls && m.toolCalls.length > 0) {
          item.tool_calls = m.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments)
            }
          }));
        }
        messages.push(item);
      } else {
        messages.push({ role: m.role, content: m.content });
      }
    }

    const body: any = {
      model,
      messages,
      temperature: input.parameters?.temperature ?? 0.2,
      max_tokens: input.parameters?.maxTokens ?? 2048
    };

    if (input.tools && input.tools.length > 0) {
      body.tools = input.tools.map(t => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }
      }));
    }

    const timeoutMs = input.parameters?.timeoutMs ?? 20000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (res.status === 404 || errText.includes('model_not_found')) {
          throw new AIProviderError(`Model AI yang dipilih ('${model}') tidak ditemukan untuk provider OpenAI (HTTP 404).`, 'PROVIDER_MODEL_NOT_FOUND', 404);
        }
        if (res.status === 401 || res.status === 403 || errText.includes('invalid_api_key')) {
          throw new AIProviderError('Kredensial atau API key provider OpenAI tidak valid atau tidak memiliki izin akses (HTTP 401/403).', 'PROVIDER_INVALID_KEY', 401);
        }
        if (res.status === 429) {
          throw new AIProviderError('Batas kuota atau rate limit provider OpenAI telah terlampaui (HTTP 429).', 'PROVIDER_RATE_LIMITED', 429);
        }
        if (res.status >= 500) {
          throw new AIProviderError('Layanan OpenAI saat ini sedang tidak tersedia atau mengalami gangguan (HTTP 500/503).', 'PROVIDER_UNAVAILABLE', 503);
        }
        throw new AIProviderError(`Gagal berkomunikasi dengan provider OpenAI (HTTP ${res.status}).`, 'PROVIDER_ERROR', res.status);
      }

      const data = await res.json() as any;
      const choice = data.choices?.[0];
      const message = choice?.message;

      const toolCalls: AIToolCall[] = [];
      if (message?.tool_calls) {
        for (const tc of message.tool_calls) {
          let args = {};
          try {
            args = JSON.parse(tc.function.arguments);
          } catch (e) {
            args = {};
          }
          toolCalls.push({
            id: tc.id,
            name: tc.function.name,
            arguments: args
          });
        }
      }

      const finishReason = toolCalls.length > 0 ? 'tool_calls' : (choice?.finish_reason || 'stop');
      const usage = data.usage;

      return {
        content: message?.content || '',
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        tokensUsed: usage ? {
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
          totalTokens: usage.total_tokens || 0
        } : undefined,
        finishReason: finishReason === 'tool_calls' ? 'tool_calls' : 'stop'
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
