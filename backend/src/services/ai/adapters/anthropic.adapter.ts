import { AIProviderAdapter, AIRequest, AIResponse, AIToolCall } from '../types';

export class AnthropicAdapter implements AIProviderAdapter {
  readonly providerCode = 'ANTHROPIC' as const;

  async generateResponse(input: AIRequest, apiKey: string): Promise<AIResponse> {
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY_REQUIRED');
    }

    const endpoint = input.endpoint || 'https://api.anthropic.com/v1';
    const model = input.modelName || 'claude-3-5-sonnet-20241022';
    const url = `${endpoint.replace(/\/+$/, '')}/messages`;

    const messages: any[] = [];
    for (const m of input.messages) {
      if (m.role === 'tool') {
        messages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.toolCallId || 'tool_call_1',
              content: m.content
            }
          ]
        });
      } else if (m.role === 'assistant') {
        const contentParts: any[] = [];
        if (m.content) {
          contentParts.push({ type: 'text', text: m.content });
        }
        if (m.toolCalls) {
          for (const tc of m.toolCalls) {
            contentParts.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.arguments
            });
          }
        }
        messages.push({ role: 'assistant', content: contentParts });
      } else {
        messages.push({ role: 'user', content: m.content });
      }
    }

    const body: any = {
      model,
      messages,
      max_tokens: input.parameters?.maxTokens ?? 2048,
      temperature: input.parameters?.temperature ?? 0.2
    };

    if (input.systemInstruction) {
      body.system = input.systemInstruction;
    }

    if (input.tools && input.tools.length > 0) {
      body.tools = input.tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters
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
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`ANTHROPIC_API_ERROR: HTTP ${res.status} - ${errText.substring(0, 200)}`);
      }

      const data = await res.json() as any;
      let text = '';
      const toolCalls: AIToolCall[] = [];

      if (Array.isArray(data.content)) {
        for (const part of data.content) {
          if (part.type === 'text') {
            text += part.text;
          } else if (part.type === 'tool_use') {
            toolCalls.push({
              id: part.id,
              name: part.name,
              arguments: part.input || {}
            });
          }
        }
      }

      const finishReason = toolCalls.length > 0 ? 'tool_calls' : (data.stop_reason === 'tool_use' ? 'tool_calls' : 'stop');
      const usage = data.usage;

      return {
        content: text,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        tokensUsed: usage ? {
          promptTokens: usage.input_tokens || 0,
          completionTokens: usage.output_tokens || 0,
          totalTokens: (usage.input_tokens || 0) + (usage.output_tokens || 0)
        } : undefined,
        finishReason: finishReason === 'tool_calls' ? 'tool_calls' : 'stop'
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
