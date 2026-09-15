const API_BASE = '/api';

const getAuthHeaders = () => {
  const token = localStorage.getItem('sfp_auth_token') || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
};

export interface ChatActionPreview {
  id: string;
  actionType: 'CREATE_FOLLOW_UP' | 'CREATE_TASK' | 'CREATE_VISIT';
  payload: Record<string, any>;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';
  resultRecordId?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string | Date;
  actionPreview?: ChatActionPreview | null;
  tokensUsed?: number;
}

export interface ChatConversation {
  id: string;
  title: string;
  entityType?: string;
  entityId?: string;
  createdAt: string;
  updatedAt: string;
  lastMessage?: string;
  messages?: ChatMessage[];
}

export interface ActiveContext {
  entityType?: string;
  entityId?: string;
  route?: string;
}

export const chatApi = {
  sendMessage: async (
    message: string,
    conversationId?: string,
    activeContext?: ActiveContext
  ): Promise<{
    success: boolean;
    reply: string;
    conversationId: string;
    messageId: string;
    actionPreview?: ChatActionPreview | null;
    providerCode?: string;
    modelName?: string;
    tokensUsed?: { promptTokens: number; completionTokens: number; totalTokens: number };
    error?: string;
    code?: string;
  }> => {
    try {
      const res = await fetch(`${API_BASE}/chat/messages`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ message, conversationId, activeContext })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          success: false,
          reply: '',
          conversationId: conversationId || '',
          messageId: '',
          error: data.error || `HTTP ${res.status}: Gagal memproses pesan AI`,
          code: data.code
        };
      }
      return data;
    } catch (err: any) {
      console.error('[chatApi.sendMessage]', err);
      return {
        success: false,
        reply: '',
        conversationId: conversationId || '',
        messageId: '',
        error: 'Gagal terhubung ke server chat SalesFlow Pro.'
      };
    }
  },

  getConversations: async (): Promise<ChatConversation[]> => {
    try {
      const res = await fetch(`${API_BASE}/chat/conversations`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data.conversations) ? data.conversations : [];
    } catch (err) {
      console.error('[chatApi.getConversations]', err);
      return [];
    }
  },

  getConversationDetail: async (conversationId: string): Promise<ChatConversation | null> => {
    try {
      const res = await fetch(`${API_BASE}/chat/conversations/${encodeURIComponent(conversationId)}`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data.conversation || null;
    } catch (err) {
      console.error('[chatApi.getConversationDetail]', err);
      return null;
    }
  },

  deleteConversation: async (conversationId: string): Promise<boolean> => {
    try {
      const res = await fetch(`${API_BASE}/chat/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'DELETE',
        headers: getAuthHeaders()
      });
      return res.ok;
    } catch (err) {
      console.error('[chatApi.deleteConversation]', err);
      return false;
    }
  },

  confirmAction: async (actionPreviewId: string): Promise<{
    success: boolean;
    recordId?: string;
    actionType?: string;
    message?: string;
    error?: string;
  }> => {
    try {
      const res = await fetch(`${API_BASE}/chat/actions/confirm`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ actionPreviewId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { success: false, error: data.error || 'Konfirmasi aksi gagal' };
      }
      return data;
    } catch (err: any) {
      console.error('[chatApi.confirmAction]', err);
      return { success: false, error: 'Gagal terhubung ke server.' };
    }
  },

  cancelAction: async (actionPreviewId: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const res = await fetch(`${API_BASE}/chat/actions/${encodeURIComponent(actionPreviewId)}/cancel`, {
        method: 'POST',
        headers: getAuthHeaders()
      });
      const data = await res.json().catch(() => ({}));
      return { success: res.ok, message: data.message };
    } catch (err: any) {
      console.error('[chatApi.cancelAction]', err);
      return { success: false };
    }
  },

  getTenantAIProviders: async (): Promise<{
    success: boolean;
    tenantId?: string;
    providers: Array<{
      providerCode: string;
      displayName: string;
      modelName: string;
      isDefault: boolean;
      capabilities?: Record<string, any>;
    }>;
  }> => {
    try {
      const res = await fetch(`${API_BASE}/master-data/ai-providers/tenant`, {
        headers: getAuthHeaders()
      });
      if (!res.ok) return { success: false, providers: [] };
      return await res.json();
    } catch (err) {
      console.error('[chatApi.getTenantAIProviders]', err);
      return { success: false, providers: [] };
    }
  },

  selectTenantAIProvider: async (providerCode: string): Promise<{
    success: boolean;
    message?: string;
    error?: string;
  }> => {
    try {
      const res = await fetch(`${API_BASE}/master-data/ai-providers/tenant/select`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ providerCode })
      });
      const data = await res.json().catch(() => ({}));
      return { success: res.ok, message: data.message, error: data.error };
    } catch (err) {
      console.error('[chatApi.selectTenantAIProvider]', err);
      return { success: false, error: 'Gagal memilih provider.' };
    }
  }
};
