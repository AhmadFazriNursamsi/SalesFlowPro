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
    activeContext?: ActiveContext,
    signal?: AbortSignal,
    requestId?: string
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
    message?: string;
    code?: string;
    correlationId?: string;
    retryAfterSeconds?: number;
  }> => {
    // 35-second client timeout hierarchy
    const timeoutMs = 35000;
    const internalController = new AbortController();
    const timeoutId = setTimeout(() => {
      internalController.abort(new Error('CLIENT_TIMEOUT'));
    }, timeoutMs);

    // If caller provided an AbortSignal, abort when caller signals
    if (signal) {
      if (signal.aborted) {
        internalController.abort(signal.reason);
      } else {
        signal.addEventListener('abort', () => internalController.abort(signal.reason), { once: true });
      }
    }

    try {
      const headers = getAuthHeaders();
      if (requestId) {
        headers['X-Request-Id'] = requestId;
      }

      const res = await fetch(`${API_BASE}/chat/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message, conversationId, activeContext, requestId }),
        signal: internalController.signal
      });
      const data = await res.json().catch(() => ({}));
      const correlationId = res.headers.get('X-Request-Id') || data.correlationId;

      const retryAfterHeader = res.headers.get('Retry-After');
      const parsedHeaderSec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : undefined;
      const retryAfterSeconds = typeof data.retryAfterSeconds === 'number'
        ? data.retryAfterSeconds
        : (!isNaN(parsedHeaderSec as number) ? parsedHeaderSec : undefined);

      if (!res.ok) {
        return {
          success: false,
          reply: '',
          conversationId: conversationId || '',
          messageId: '',
          error: data.message || data.error || `HTTP ${res.status}: Gagal memproses pesan AI`,
          message: data.message || data.error || `HTTP ${res.status}: Gagal memproses pesan AI`,
          code: data.code || (res.status === 504 ? 'PROVIDER_TIMEOUT' : res.status === 429 ? 'CHAT_RATE_LIMITED' : 'CHAT_PROCESSING_FAILED'),
          correlationId,
          retryAfterSeconds
        };
      }
      return {
        ...data,
        correlationId,
        retryAfterSeconds
      };
    } catch (err: any) {
      if (err.name === 'AbortError' || err.message === 'CLIENT_TIMEOUT' || internalController.signal.aborted) {
        const isUserCancel = signal?.aborted;
        return {
          success: false,
          reply: '',
          conversationId: conversationId || '',
          messageId: '',
          error: isUserCancel
            ? 'Permintaan dibatalkan oleh pengguna.'
            : 'Layanan AI tidak merespons dalam batas waktu (35s timeout). Silakan coba lagi.',
          message: isUserCancel
            ? 'Permintaan dibatalkan oleh pengguna.'
            : 'Layanan AI tidak merespons dalam batas waktu (35s timeout). Silakan coba lagi.',
          code: isUserCancel ? 'USER_CANCELLED' : 'PROVIDER_TIMEOUT'
        };
      }
      console.error('[chatApi.sendMessage]', err);
      return {
        success: false,
        reply: '',
        conversationId: conversationId || '',
        messageId: '',
        error: 'Gagal terhubung ke server chat SalesFlow Pro.',
        message: 'Gagal terhubung ke server chat SalesFlow Pro.',
        code: 'NETWORK_ERROR'
      };
    } finally {
      clearTimeout(timeoutId);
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
