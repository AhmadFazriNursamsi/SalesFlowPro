export type ModelStatus = 'ACTIVE' | 'DEPRECATED' | 'PREVIEW';

export interface AIModelDefinition {
  modelName: string;
  displayName: string;
  providerCode: 'GEMINI' | 'OPENAI' | 'ANTHROPIC';
  status: ModelStatus;
  isDefault?: boolean;
  supportsVision: boolean;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  contextWindow?: number;
  description: string;
  deprecationNotice?: string;
  recommendedAlternative?: string;
}

export const AI_MODEL_CATALOG: Record<string, AIModelDefinition[]> = {
  GEMINI: [
    {
      modelName: 'gemini-3.6-flash',
      displayName: 'Gemini 3.6 Flash (Recommended)',
      providerCode: 'GEMINI',
      status: 'ACTIVE',
      isDefault: true,
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 1000000,
      description: 'Model multimodal Google terbaru dengan kecepatan tinggi dan akurasi function calling unggul.'
    },
    {
      modelName: 'gemini-3.5-flash',
      displayName: 'Gemini 3.5 Flash',
      providerCode: 'GEMINI',
      status: 'ACTIVE',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 1000000,
      description: 'Model multimodal stabil dengan keseimbangan latensi dan performa.'
    },
    {
      modelName: 'gemini-3.1-pro-preview',
      displayName: 'Gemini 3.1 Pro (Preview)',
      providerCode: 'GEMINI',
      status: 'PREVIEW',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 1000000,
      description: 'Model penalaran tingkat lanjut Google untuk analisis logika dan perencanaan kompleks.'
    },
    {
      modelName: 'gemini-3.1-flash-lite',
      displayName: 'Gemini 3.1 Flash-Lite',
      providerCode: 'GEMINI',
      status: 'ACTIVE',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 1000000,
      description: 'Model ultra cepat dan hemat biaya untuk respons cepat interaktif.'
    },
    {
      modelName: 'gemini-1.5-flash',
      displayName: 'Gemini 1.5 Flash (Deprecated)',
      providerCode: 'GEMINI',
      status: 'DEPRECATED',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      description: 'Model lama yang telah ditarik dan dinonaktifkan oleh Google Generative Language API (HTTP 404).',
      deprecationNotice: 'Model gemini-1.5-flash tidak lagi tersedia di Google AI API. Segera alihkan ke gemini-3.6-flash.',
      recommendedAlternative: 'gemini-3.6-flash'
    },
    {
      modelName: 'gemini-2.5-flash',
      displayName: 'Gemini 2.5 Flash (Deprecated)',
      providerCode: 'GEMINI',
      status: 'DEPRECATED',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      description: 'Model lama yang tidak lagi dibuka untuk pengguna baru oleh Google (HTTP 404).',
      deprecationNotice: 'Model gemini-2.5-flash tidak lagi tersedia. Segera alihkan ke gemini-3.6-flash.',
      recommendedAlternative: 'gemini-3.6-flash'
    }
  ],
  OPENAI: [
    {
      modelName: 'gpt-4o-mini',
      displayName: 'GPT-4o Mini (Recommended)',
      providerCode: 'OPENAI',
      status: 'ACTIVE',
      isDefault: true,
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 128000,
      description: 'Model efisien dan cerdas untuk berbagai kebutuhan CRM dan tool calling.'
    },
    {
      modelName: 'gpt-4o',
      displayName: 'GPT-4o High Performance',
      providerCode: 'OPENAI',
      status: 'ACTIVE',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 128000,
      description: 'Model flagship OpenAI dengan kapabilitas analitis dan penalaran terbaik.'
    }
  ],
  ANTHROPIC: [
    {
      modelName: 'claude-3-5-sonnet-20241022',
      displayName: 'Claude 3.5 Sonnet',
      providerCode: 'ANTHROPIC',
      status: 'ACTIVE',
      isDefault: true,
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 200000,
      description: 'Model Anthropic tercanggih dengan pemahaman konteks tinggi.'
    },
    {
      modelName: 'claude-3-haiku-20240307',
      displayName: 'Claude 3 Haiku',
      providerCode: 'ANTHROPIC',
      status: 'ACTIVE',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStreaming: true,
      contextWindow: 200000,
      description: 'Model ringkas dan cepat untuk tugas repetitif.'
    }
  ]
};

export function getProviderModels(providerCode: string): AIModelDefinition[] {
  const code = providerCode.toUpperCase().trim();
  return AI_MODEL_CATALOG[code] || [];
}

export function getModelDefinition(providerCode: string, modelName: string): AIModelDefinition | undefined {
  const models = getProviderModels(providerCode);
  return models.find(m => m.modelName.toLowerCase() === modelName.toLowerCase());
}

export function getDefaultModel(providerCode: string): string {
  const models = getProviderModels(providerCode);
  const def = models.find(m => m.isDefault);
  if (def) return def.modelName;
  const firstActive = models.find(m => m.status === 'ACTIVE');
  if (firstActive) return firstActive.modelName;
  if (providerCode.toUpperCase() === 'GEMINI') return 'gemini-3.6-flash';
  if (providerCode.toUpperCase() === 'OPENAI') return 'gpt-4o-mini';
  if (providerCode.toUpperCase() === 'ANTHROPIC') return 'claude-3-5-sonnet-20241022';
  return 'default';
}

export function validateModelSupport(
  providerCode: string,
  modelName: string
): { isValid: boolean; isDeprecated: boolean; error?: string; recommendation?: string } {
  const code = providerCode.toUpperCase().trim();
  const def = getModelDefinition(code, modelName);

  if (!def) {
    if (code === 'GEMINI' && (modelName.includes('1.5') || modelName.includes('2.5'))) {
      return {
        isValid: false,
        isDeprecated: true,
        error: `Model '${modelName}' tidak lagi didukung oleh Google AI (HTTP 404).`,
        recommendation: 'gemini-3.6-flash'
      };
    }
    return {
      isValid: true,
      isDeprecated: false
    };
  }

  if (def.status === 'DEPRECATED') {
    return {
      isValid: false,
      isDeprecated: true,
      error: def.deprecationNotice || `Model '${modelName}' telah dihentikan oleh provider.`,
      recommendation: def.recommendedAlternative || getDefaultModel(code)
    };
  }

  return {
    isValid: true,
    isDeprecated: false
  };
}