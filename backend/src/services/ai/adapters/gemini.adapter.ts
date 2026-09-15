import { AIProviderAdapter, AIRequest, AIResponse, AIToolCall } from '../types';

export class GeminiAdapter implements AIProviderAdapter {
  readonly providerCode = 'GEMINI' as const;

  async generateResponse(input: AIRequest, apiKey: string): Promise<AIResponse> {
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY_REQUIRED');
    }

    const endpoint = input.endpoint || 'https://generativelanguage.googleapis.com';
    const model = input.modelName || 'gemini-1.5-flash';
    const url = `${endpoint.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    // Build Gemini contents payload
    const contents = input.messages
      .filter(m => m.role !== 'system')
      .map(m => {
        let role = m.role === 'assistant' ? 'model' : 'user';
        const parts: any[] = [];
        if (m.content) {
          parts.push({ text: m.content });
        }
        if (m.toolCalls && m.toolCalls.length > 0) {
          for (const tc of m.toolCalls) {
            parts.push({
              functionCall: {
                name: tc.name,
                args: tc.arguments
              }
            });
          }
        }
        if (m.role === 'tool' && m.name) {
          role = 'function';
          parts.push({
            functionResponse: {
              name: m.name,
              response: { content: m.content }
            }
          });
        }
        return { role, parts };
      });

    const body: any = { contents };

    if (input.systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: input.systemInstruction }]
      };
    }

    if (input.tools && input.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: input.tools.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters
          }))
        }
      ];
    }

    if (input.parameters) {
      body.generationConfig = {
        temperature: input.parameters.temperature ?? 0.2,
        maxOutputTokens: input.parameters.maxTokens ?? 2048
      };
    }

    const timeoutMs = input.parameters?.timeoutMs ?? 20000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`GEMINI_API_ERROR: HTTP ${res.status} - ${errText.substring(0, 200)}`);
      }

      const data = await res.json() as any;
      const candidate = data.candidates?.[0];
      const contentParts = candidate?.content?.parts || [];
      
      let text = '';
      const toolCalls: AIToolCall[] = [];

      for (const part of contentParts) {
        if (part.text) {
          text += part.text;
        }
        if (part.functionCall) {
          toolCalls.push({
            id: `call_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args || {}
          });
        }
      }

      const finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';
      const usage = data.usageMetadata;

      return {
        content: text,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        tokensUsed: usage ? {
          promptTokens: usage.promptTokenCount || 0,
          completionTokens: usage.candidatesTokenCount || 0,
          totalTokens: usage.totalTokenCount || 0
        } : undefined,
        finishReason
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
