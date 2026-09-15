export interface AIMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: AIToolCall[];
}

export interface AIToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
  thoughtSignature?: string;
}

export interface AIToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

export interface AIRequest {
  messages: AIMessage[];
  systemInstruction?: string;
  tools?: AIToolDefinition[];
  modelName: string;
  endpoint?: string;
  parameters?: {
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
  };
}

export interface AIResponse {
  content: string;
  toolCalls?: AIToolCall[];
  tokensUsed?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
}

export interface AIProviderAdapter {
  readonly providerCode: string;
  generateResponse(input: AIRequest, apiKey: string): Promise<AIResponse>;
}

export interface AIProviderConfigRow {
  id: string;
  tenantId: string | null;
  providerCode: 'GEMINI' | 'OPENAI' | 'ANTHROPIC';
  displayName: string;
  modelName: string;
  endpoint: string | null;
  enabled: number | boolean;
  isDefault: number | boolean;
  sortOrder: number;
  capabilities: string | Record<string, any> | null;
  parameters: string | Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
}

export interface AIExecutionContext {
  userId: string;
  tenantId: string;
  userRole: string;
  userDataScope: string;
  isPlatformUser?: boolean;
}

export class AIProviderError extends Error {
  code: string;
  statusCode: number;

  constructor(message: string, code: string, statusCode: number = 500) {
    super(message);
    this.name = 'AIProviderError';
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, AIProviderError.prototype);
  }
}

