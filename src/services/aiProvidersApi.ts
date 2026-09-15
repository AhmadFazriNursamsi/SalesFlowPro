const API_BASE = '/api';

const getAuthHeaders = () => {
  const token = localStorage.getItem('sfp_auth_token') || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
};

export interface AIModelInfo {
  modelName: string;
  displayName: string;
  providerCode: string;
  status: 'ACTIVE' | 'DEPRECATED' | 'PREVIEW';
  isDefault?: boolean;
  supportsVision: boolean;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  contextWindow?: number;
  description: string;
  deprecationNotice?: string;
  recommendedAlternative?: string;
}

export interface AIProviderConfig {
  id: string;
  tenantId?: string | null;
  providerCode: 'GEMINI' | 'OPENAI' | 'ANTHROPIC' | string;
  displayName: string;
  modelName: string;
  endpoint?: string | null;
  enabled: boolean;
  isDefault: boolean;
  configured?: boolean;
  maskedApiKey?: string | null;
  isDeprecated?: boolean;
  deprecationNotice?: string | null;
  recommendedModel?: string | null;
  sortOrder: number;
  capabilities: {
    vision?: boolean;
    functionCalling?: boolean;
    streaming?: boolean;
    [key: string]: any;
  };
  parameters: {
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    [key: string]: any;
  };
  createdAt?: string;
  updatedAt?: string;
}

export interface TenantAIProviderOption {
  providerCode: string;
  displayName: string;
  modelName: string;
  isDefault: boolean;
  configured?: boolean;
  maskedApiKey?: string | null;
  hasCustomKey?: boolean;
  isDeprecated?: boolean;
  deprecationNotice?: string | null;
  recommendedModel?: string | null;
  capabilities: Record<string, any>;
}

export const aiProvidersApi = {
  // Super Admin: Get platform providers
  getPlatformProviders: async (): Promise<AIProviderConfig[]> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/platform`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to fetch platform AI providers (HTTP ${res.status})`);
    }
    const data = await res.json();
    return data.providers || [];
  },

  // Super Admin: Create platform provider
  createPlatformProvider: async (
    payload: Omit<AIProviderConfig, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>
  ): Promise<any> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/platform`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Failed to create platform AI provider (HTTP ${res.status})`);
    }
    return data;
  },

  // Super Admin: Update platform provider
  updatePlatformProvider: async (
    id: string,
    payload: Partial<Omit<AIProviderConfig, 'id' | 'tenantId'>>
  ): Promise<any> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/platform/${id}`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Failed to update platform AI provider (HTTP ${res.status})`);
    }
    return data;
  },

  // Tenant Admin: Get providers available for tenant
  getTenantProviders: async (): Promise<TenantAIProviderOption[]> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/tenant`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to fetch tenant AI providers (HTTP ${res.status})`);
    }
    const data = await res.json();
    return data.providers || [];
  },

  // Tenant Admin: Select active default provider for tenant
  selectTenantProvider: async (providerCode: string): Promise<any> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/tenant/select`, {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify({ providerCode })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Failed to select tenant AI provider (HTTP ${res.status})`);
    }
    return data;
  },

  // Super Admin / Tenant Admin: Set or Replace API key (Encrypted AES-256-GCM)
  saveProviderSecret: async (providerCode: string, apiKey: string): Promise<any> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/${encodeURIComponent(providerCode)}/secret`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ apiKey })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Failed to save API key (HTTP ${res.status})`);
    }
    return data;
  },

  // Super Admin / Tenant Admin: Revoke API key
  revokeProviderSecret: async (providerCode: string): Promise<any> => {
    const res = await fetch(`${API_BASE}/master-data/ai-providers/${encodeURIComponent(providerCode)}/secret`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Failed to revoke API key (HTTP ${res.status})`);
    }
    return data;
  },

  // Get catalog models for a provider
  getProviderModels: async (providerCode: string): Promise<AIModelInfo[]> => {
    try {
      const res = await fetch(`${API_BASE}/master-data/ai-providers/models/${encodeURIComponent(providerCode)}`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return data.models || [];
    } catch {
      return [];
    }
  }
};
