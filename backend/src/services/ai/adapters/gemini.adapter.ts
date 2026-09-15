import { AIProviderAdapter, AIRequest, AIResponse, AIToolCall, AIProviderError } from '../types';
import { getDefaultModel } from '../modelCatalog';

export class GeminiAdapter implements AIProviderAdapter {
  readonly providerCode = 'GEMINI' as const;

  async generateResponse(input: AIRequest, apiKey: string): Promise<AIResponse> {
    if (!apiKey) {
      throw new AIProviderError('GEMINI_API_KEY_REQUIRED: API Key Gemini belum dikonfigurasi.', 'PROVIDER_NOT_CONFIGURED', 400);
    }

    const endpoint = input.endpoint || 'https://generativelanguage.googleapis.com';
    let model = input.modelName || getDefaultModel('GEMINI');

    // Prevent obsolete deprecated models from failing at runtime
    if (model === 'gemini-1.5-flash') {
      model = getDefaultModel('GEMINI');
    }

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
            const fcPart: any = {
              functionCall: {
                name: tc.name,
                args: tc.arguments,
                ...(tc.id ? { id: tc.id } : {})
              }
            };
            if (tc.thoughtSignature) {
              fcPart.thoughtSignature = tc.thoughtSignature;
            }
            parts.push(fcPart);
          }
        }
        if (m.role === 'tool' && m.name) {
          role = 'user'; // Gemini v1beta expects 'user' role with functionResponse
          let parsedResponse: any = m.content;
          try {
            parsedResponse = JSON.parse(m.content);
          } catch {
            parsedResponse = { content: m.content };
          }
          let responseObj: any;
          if (Array.isArray(parsedResponse)) {
            responseObj = { results: parsedResponse };
          } else if (typeof parsedResponse === 'object' && parsedResponse !== null) {
            responseObj = parsedResponse;
          } else {
            responseObj = { output: parsedResponse };
          }
          parts.push({
            functionResponse: {
              name: m.name,
              response: responseObj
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

    // Upstream timeout hierarchy: 30 seconds
    const timeoutMs = input.parameters?.timeoutMs ?? 30000;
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
        if (res.status === 404 || errText.includes('not found') || errText.includes('NOT_FOUND')) {
          throw new AIProviderError(
            `Model AI yang dipilih ('${model}') tidak ditemukan atau tidak tersedia untuk provider Gemini (HTTP 404). Silakan perbarui ke 'gemini-3.6-flash' di Master Data AI Provider.`,
            'PROVIDER_MODEL_NOT_FOUND',
            404
          );
        }
        if (res.status === 401 || res.status === 403 || errText.includes('API_KEY_INVALID') || errText.includes('PERMISSION_DENIED')) {
          throw new AIProviderError(
            'Kredensial atau API key provider Gemini tidak valid atau tidak memiliki izin akses (HTTP 401/403).',
            'PROVIDER_INVALID_KEY',
            401
          );
        }
        if (res.status === 400) {
          throw new AIProviderError(
            `Parameter atau format permintaan tidak valid untuk provider Gemini: ${errText.substring(0, 200)}`,
            'INVALID_REQUEST',
            400
          );
        }
        if (res.status === 429 || errText.includes('RESOURCE_EXHAUSTED')) {
          const lower = errText.toLowerCase();
          const isDailyOrPlanQuota = lower.includes('quota') && (lower.includes('daily') || lower.includes('billing') || lower.includes('plan') || lower.includes('per_day') || lower.includes('exhausted'));
          if (isDailyOrPlanQuota && !lower.includes('per_minute')) {
            throw new AIProviderError(
              'Batas kuota layanan Google Gemini telah habis untuk periode ini (PROVIDER_QUOTA_EXCEEDED). Hubungi administrator sistem.',
              'PROVIDER_QUOTA_EXCEEDED',
              429
            );
          }
          throw new AIProviderError(
            'Batas frekuensi permintaan ke provider Gemini terlampaui (PROVIDER_RATE_LIMITED). Silakan tunggu sebentar.',
            'PROVIDER_RATE_LIMITED',
            429
          );
        }
        if (res.status === 408 || res.status === 504 || errText.includes('DEADLINE_EXCEEDED')) {
          throw new AIProviderError(
            'Permintaan ke provider Gemini melebihi batas waktu (timeout).',
            'PROVIDER_TIMEOUT',
            504
          );
        }
        if (res.status >= 500) {
          throw new AIProviderError(
            'Layanan Google Generative Language saat ini sedang tidak tersedia atau mengalami gangguan (HTTP 500/503).',
            'PROVIDER_UNAVAILABLE',
            503
          );
        }
        throw new AIProviderError(
          `Gagal berkomunikasi dengan provider Gemini (HTTP ${res.status}).`,
          'PROVIDER_ERROR',
          res.status
        );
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
            id: part.functionCall.id || `call_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args || {},
            thoughtSignature: part.thoughtSignature || part.thought_signature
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
    } catch (err: any) {
      if (err instanceof AIProviderError) {
        throw err;
      }
      if (err.name === 'AbortError') {
        throw new AIProviderError(
          'Permintaan ke provider Gemini melebihi batas waktu (timeout).',
          'PROVIDER_TIMEOUT',
          504
        );
      }
      throw new AIProviderError(
        'Gagal berkomunikasi dengan provider Gemini.',
        'PROVIDER_UNAVAILABLE',
        503
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
