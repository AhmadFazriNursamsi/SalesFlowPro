import { pool } from '../../db';
import { getProviderApiKey, hasProviderApiKey } from '../../env';
import { decryptAiSecret } from '../../utils/aiEncryption';
import {
  AIProviderAdapter,
  AIProviderConfigRow,
  AIRequest,
  AIResponse,
  AIMessage,
  AIExecutionContext,
  AIToolCall,
  AIProviderError
} from './types';
import { GeminiAdapter } from './adapters/gemini.adapter';
import { OpenAIAdapter } from './adapters/openai.adapter';
import { AnthropicAdapter } from './adapters/anthropic.adapter';
import { CRM_TOOL_DEFINITIONS, getScopedCRMTools, executeCRMTool, CRMToolResult } from './crmTools';
import { validateModelSupport } from './modelCatalog';
import { RequestTracer } from '../../utils/requestTracer';

export class AIGatewayService {
  private static adapters: Map<string, AIProviderAdapter> = new Map<string, AIProviderAdapter>([
    ['GEMINI', new GeminiAdapter()],
    ['OPENAI', new OpenAIAdapter()],
    ['ANTHROPIC', new AnthropicAdapter()]
  ]);

  // Allows injecting mock adapters for automated tests without external API calls
  public static registerMockAdapter(providerCode: string, adapter: AIProviderAdapter) {
    this.adapters.set(providerCode.toUpperCase(), adapter);
  }

  public static resetAdapters() {
    this.adapters = new Map<string, AIProviderAdapter>([
      ['GEMINI', new GeminiAdapter()],
      ['OPENAI', new OpenAIAdapter()],
      ['ANTHROPIC', new AnthropicAdapter()]
    ]);
  }

  /**
   * Resolves the API key in memory for provider execution.
   * Priority:
   * 1. Decrypted secret from ai_provider_secrets for tenantId.
   * 2. Decrypted secret from ai_provider_secrets for platform (tenantId IS NULL).
   * 3. Server environment variable fallback (getProviderApiKey).
   *
   * If not configured, throws PROVIDER_NOT_CONFIGURED.
   */
  public static async resolveApiKey(providerCode: string, tenantId?: string | null): Promise<string> {
    const code = providerCode.toUpperCase().trim();

    // 1. Tenant secret from database
    if (tenantId) {
      try {
        const [tRows]: any = await pool.query(
          `SELECT encryptedApiKey FROM ai_provider_secrets WHERE tenantId = ? AND providerCode = ? LIMIT 1`,
          [tenantId, code]
        );
        if (tRows.length > 0 && tRows[0].encryptedApiKey) {
          const decrypted = decryptAiSecret(tRows[0].encryptedApiKey);
          if (decrypted && decrypted.trim().length > 0) {
            return decrypted.trim();
          }
        }
      } catch (err: any) {
        console.error('[AI Gateway] Error querying tenant AI secret:', err.message);
      }
    }

    // 2. Platform secret from database (tenantId IS NULL)
    try {
      const [pRows]: any = await pool.query(
        `SELECT encryptedApiKey FROM ai_provider_secrets WHERE tenantId IS NULL AND providerCode = ? LIMIT 1`,
        [code]
      );
      if (pRows.length > 0 && pRows[0].encryptedApiKey) {
        const decrypted = decryptAiSecret(pRows[0].encryptedApiKey);
        if (decrypted && decrypted.trim().length > 0) {
          return decrypted.trim();
        }
      }
    } catch (err: any) {
      console.error('[AI Gateway] Error querying platform AI secret:', err.message);
    }

    // 3. Environment variable fallback
    const envKey = getProviderApiKey(code);
    if (envKey && envKey.trim().length > 0 && !envKey.includes('your_') && !envKey.includes('_key_here')) {
      return envKey.trim();
    }

    throw new AIProviderError('PROVIDER_NOT_CONFIGURED: Layanan AI belum dikonfigurasi oleh administrator sistem.', 'PROVIDER_NOT_CONFIGURED', 400);
  }

  /**
   * Resolve active AI provider for a tenant.
   * Priority:
   * 1. Active default provider configured specifically for tenant.
   * 2. Active default provider configured globally at platform level (tenantId IS NULL).
   * 3. First enabled provider available for tenant or platform.
   */
  public static async resolveActiveProvider(tenantId?: string | null): Promise<AIProviderConfigRow> {
    if (tenantId) {
      // 1. Tenant-specific override
      const [tenantRows]: any = await pool.query(
        `SELECT * FROM ai_provider_configs 
         WHERE tenantId = ? AND enabled = 1 
         ORDER BY isDefault DESC, sortOrder ASC LIMIT 1`,
        [tenantId]
      );
      if (tenantRows.length > 0) {
        const tRow = tenantRows[0];
        // Ensure platform policy allows this provider
        const [platCheck]: any = await pool.query(
          `SELECT * FROM ai_provider_configs 
           WHERE tenantId IS NULL AND providerCode = ? AND enabled = 1`,
          [tRow.providerCode]
        );
        if (platCheck.length > 0) {
          return tRow;
        }
        console.warn(`[AI Gateway] Tenant selected provider ${tRow.providerCode} is disabled by platform policy. Falling back to platform default.`);
      }
    }

    // 2. Platform blueprint default
    const [platRows]: any = await pool.query(
      `SELECT * FROM ai_provider_configs 
       WHERE tenantId IS NULL AND enabled = 1 
       ORDER BY isDefault DESC, sortOrder ASC LIMIT 1`
    );
    if (platRows.length > 0) {
      return platRows[0];
    }

    throw new AIProviderError('PROVIDER_NOT_CONFIGURED: Layanan AI belum dikonfigurasi oleh administrator sistem.', 'PROVIDER_NOT_CONFIGURED', 400);
  }

  /**
   * Sanitizes prompt text by stripping potential tokens, passwords, and sensitive keys.
   */
  public static sanitizePrompt(text: string): string {
    if (!text) return '';
    return text
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [REDACTED]')
      .replace(/password\s*[:=]\s*['"]?[^'"\s]+['"]?/gi, 'password: [REDACTED]')
      .replace(/(AIza[0-9A-Za-z-_]{35})/g, '[REDACTED_KEY]')
      .replace(/(sk-[a-zA-Z0-9]{20,})/g, '[REDACTED_KEY]');
  }

  /**
   * Execute chat completion with intent-scoped function calling loop and latency tracing.
   */
  public static async processChat(
    context: AIExecutionContext,
    messages: AIMessage[],
    activeContext?: { entityType?: string; entityId?: string; route?: string },
    tracer?: RequestTracer
  ): Promise<{
    reply: string;
    actionPreview?: CRMToolResult;
    providerCode: string;
    modelName: string;
    tokensUsed: { promptTokens: number; completionTokens: number; totalTokens: number };
    correlationId?: string;
  }> {
    const startTime = Date.now();
    const providerConfig = await this.resolveActiveProvider(context.tenantId);
    const providerCode = providerConfig.providerCode.toUpperCase();
    const adapter = this.adapters.get(providerCode);

    if (tracer) {
      tracer.providerCode = providerCode;
      tracer.modelName = providerConfig.modelName;
      tracer.mark('provider_resolution', 'SUCCESS');
    }

    if (!adapter) {
      throw new AIProviderError(`PROVIDER_NOT_CONFIGURED: Layanan AI belum dikonfigurasi oleh administrator sistem.`, 'PROVIDER_NOT_CONFIGURED', 400);
    }

    // Validate model compatibility against catalog
    const modelValidation = validateModelSupport(providerCode, providerConfig.modelName);
    if (!modelValidation.isValid) {
      const err = new AIProviderError(
        modelValidation.error || `Model AI yang dipilih ('${providerConfig.modelName}') tidak tersedia atau tidak kompatibel dengan provider.`,
        'PROVIDER_MODEL_NOT_FOUND',
        404
      );
      if (tracer) {
        tracer.mark('model_validation', 'FAILED', { error: 'PROVIDER_MODEL_NOT_FOUND' });
      }
      await pool.query(
        `INSERT INTO ai_usage_logs (id, tenantId, userId, providerCode, modelName, latencyMs, status, errorMessage)
         VALUES (UUID(), ?, ?, ?, ?, ?, 'FAILED', ?)`,
        [context.tenantId, context.userId, providerCode, providerConfig.modelName, Date.now() - startTime, err.message.substring(0, 250)]
      ).catch(() => {});
      throw err;
    }

    if (tracer) {
      tracer.mark('model_validation', 'SUCCESS');
    }

    // Verify API Key in database secrets or server environment (strictly decrypted in memory)
    const apiKey = await this.resolveApiKey(providerCode, context.tenantId);
    if (tracer) {
      tracer.mark('secret_resolution', 'SUCCESS');
    }

    // Parse parameters
    let params: any = {};
    if (providerConfig.parameters) {
      params = typeof providerConfig.parameters === 'string'
        ? JSON.parse(providerConfig.parameters)
        : providerConfig.parameters;
    }

    // Construct robust system persona & grounding instructions
    let systemInstruction = `
Anda adalah SalesFlow Pro AI Assistant, asisten CRM penjualan profesional dan cerdas untuk perusahaan.
Identitas Pengguna:
- User ID: ${context.userId}
- Tenant ID: ${context.tenantId}
- Role: ${context.userRole}
- Data Scope: ${context.userDataScope}

Aturan Ketat & Keamanan:
1. Anda HANYA boleh mengakses data pelanggan, proyek, tugas, follow-up, dan jadwal melalui tools resmi yang disediakan.
2. DILARANG KERAS mengarang (hallucinate) nama customer, ID data, atau nominal penjualan yang tidak ada di dalam hasil tools.
3. JANGAN PERNAH menampilkan atau meminta API key, password, token sesi, atau data sensitif sistem.
4. Anda TIDAK BISA menulis atau mengubah database CRM secara langsung. Untuk tindakan seperti membuat follow-up, task, atau visit, gunakan tool Action Preview yang relevan (misalnya createFollowUpPreview). Tindakan tersebut akan diajukan sebagai DRAFT konfirmasi untuk disetujui pengguna terlebih dahulu.
5. Jawablah dengan bahasa Indonesia yang ramah, ringkas, terstruktur, dan profesional.
    `.trim();

    if (activeContext && (activeContext.entityType || activeContext.route)) {
      systemInstruction += `\nKonteks Halaman Saat Ini: ${activeContext.entityType || 'General'} (ID: ${activeContext.entityId || '-'}, Route: ${activeContext.route || '-'})`;
    }

    // Sanitize user messages
    const sanitizedMessages: AIMessage[] = messages.map(m => ({
      ...m,
      content: this.sanitizePrompt(m.content)
    }));

    const lastUserMsg = [...sanitizedMessages].reverse().find(m => m.role === 'user')?.content || '';
    
    // Select scoped CRM tools dynamically based on user intent and multi-turn context
    const scopedTools = getScopedCRMTools(lastUserMsg, sanitizedMessages, context.userRole, context.userDataScope);
    if (tracer) {
      tracer.mark('tool_selection', 'SUCCESS', { scopedToolCount: scopedTools.length });
    }

    const conversationHistory: AIMessage[] = [...sanitizedMessages];
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let finalContent = '';
    let generatedActionPreview: CRMToolResult | undefined;

    // Tool calling iteration loop (max 3 rounds, max 5 tool executions to avoid loops)
    let rounds = 0;
    const maxRounds = 3;
    let totalToolExecutions = 0;
    const maxToolExecutions = 5;

    while (rounds < maxRounds) {
      rounds++;

      const aiRequest: AIRequest = {
        messages: conversationHistory,
        systemInstruction,
        tools: scopedTools.length > 0 ? scopedTools : undefined,
        modelName: providerConfig.modelName,
        endpoint: providerConfig.endpoint || undefined,
        parameters: {
          temperature: params.temperature ?? 0.2,
          maxTokens: params.maxTokens ?? 2048,
          timeoutMs: params.timeoutMs ?? 30000 // 30-second upstream timeout hierarchy
        }
      };

      if (tracer) {
        tracer.mark(`upstream_request_round_${rounds}`);
      }

      let response: AIResponse;
      try {
        response = await adapter.generateResponse(aiRequest, apiKey);
      } catch (err: any) {
        if (tracer) {
          tracer.mark(`upstream_error_round_${rounds}`, 'FAILED', {
            code: err.code || 'UNKNOWN'
          });
          tracer.logSummary('error');
        }
        console.error(`[AI Gateway] Error calling ${providerCode}:`, err.message);
        // Log failure in ai_usage_logs
        await pool.query(
          `INSERT INTO ai_usage_logs (id, tenantId, userId, providerCode, modelName, latencyMs, status, errorMessage)
           VALUES (UUID(), ?, ?, ?, ?, ?, 'FAILED', ?)`,
          [context.tenantId, context.userId, providerCode, providerConfig.modelName, Date.now() - startTime, err.message?.substring(0, 250)]
        ).catch(() => {});
        throw err;
      }

      if (tracer) {
        tracer.mark(`upstream_response_round_${rounds}`, 'SUCCESS');
      }

      if (response.tokensUsed) {
        totalPromptTokens += response.tokensUsed.promptTokens;
        totalCompletionTokens += response.tokensUsed.completionTokens;
      }

      finalContent = response.content || '';

      // Check for tool calls
      if (response.toolCalls && response.toolCalls.length > 0) {
        conversationHistory.push({
          role: 'assistant',
          content: response.content || '',
          toolCalls: response.toolCalls
        });

        for (const tc of response.toolCalls) {
          if (totalToolExecutions >= maxToolExecutions) {
            console.warn(`[AI Gateway] Reached max tool execution limit (${maxToolExecutions}). Skipping additional calls.`);
            break;
          }
          totalToolExecutions++;

          if (tracer) {
            tracer.mark(`tool_execution_${tc.name}`);
          }

          const toolResult = await executeCRMTool(tc.name, tc.arguments, context);
          if (toolResult.isActionPreview) {
            generatedActionPreview = toolResult;
          }

          conversationHistory.push({
            role: 'tool',
            name: tc.name,
            toolCallId: tc.id,
            content: JSON.stringify(toolResult.data || toolResult.actionPayload || { success: toolResult.success, error: toolResult.error })
          });
        }
      } else {
        // No further tool calls, finished!
        break;
      }
    }

    const latencyMs = Date.now() - startTime;
    if (tracer) {
      tracer.mark('ai_gateway_complete', 'SUCCESS');
      tracer.logSummary('info');
    }

    // Log success in ai_usage_logs
    await pool.query(
      `INSERT INTO ai_usage_logs (id, tenantId, userId, providerCode, modelName, promptTokens, completionTokens, totalTokens, latencyMs, status)
       VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?, ?, 'SUCCESS')`,
      [
        context.tenantId,
        context.userId,
        providerCode,
        providerConfig.modelName,
        totalPromptTokens,
        totalCompletionTokens,
        totalPromptTokens + totalCompletionTokens,
        latencyMs
      ]
    ).catch(() => {});

    return {
      reply: finalContent,
      actionPreview: generatedActionPreview,
      providerCode,
      modelName: providerConfig.modelName,
      tokensUsed: {
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        totalTokens: totalPromptTokens + totalCompletionTokens
      },
      correlationId: tracer?.correlationId
    };
  }
}
