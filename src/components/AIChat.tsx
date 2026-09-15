import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { chatApi, ChatMessage, ChatActionPreview } from '../services/chatApi';

export const AIChat: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init-1',
      sender: 'assistant',
      content: 'Halo! Saya adalah SalesFlow Pro AI Assistant. Saya dapat membantu memeriksa jadwal follow-up, tugas hari ini, ringkasan pelanggan, atau menyiapkan draf aksi CRM untuk Anda.',
      createdAt: new Date().toISOString(),
    }
  ]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [lastCorrelationId, setLastCorrelationId] = useState<string | null>(null);
  const [activeProviderName, setActiveProviderName] = useState<string>('AI Gateway');
  const [actionResolvingId, setActionResolvingId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const isSendingRef = useRef(false);

  // Timer for loading state
  useEffect(() => {
    if (isLoading) {
      setElapsedSeconds(0);
      timerRef.current = setInterval(() => {
        setElapsedSeconds(s => s + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      setElapsedSeconds(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isLoading]);

  // Timer for rate-limit cooldown
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const interval = setInterval(() => {
      setCooldownSeconds(prev => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [cooldownSeconds]);

  // Compute active page context from URL
  const pageContext = useMemo(() => {
    const path = location.pathname;
    const parts = path.split('/').filter(Boolean);

    if (parts[0] === 'customers' && parts[1]) {
      return { entityType: 'CUSTOMER', entityId: parts[1], label: `Customer #${parts[1].substring(0, 8)}`, route: path };
    }
    if (parts[0] === 'projects' && parts[1]) {
      return { entityType: 'PROJECT', entityId: parts[1], label: `Project #${parts[1].substring(0, 8)}`, route: path };
    }
    if (parts[0] === 'tasks') {
      return { entityType: 'TASK', label: 'Halaman Tugas / Tasks', route: path };
    }
    if (parts[0] === 'follow-ups' || parts[0] === 'followups') {
      return { entityType: 'FOLLOW_UP', label: 'Halaman Follow-ups', route: path };
    }
    if (parts[0] === 'visits') {
      return { entityType: 'VISIT', label: 'Halaman Kunjungan / Visits', route: path };
    }
    if (parts[0] === 'dashboard') {
      return { entityType: 'DASHBOARD', label: 'Sales Dashboard', route: path };
    }
    return { label: 'General CRM', route: path };
  }, [location.pathname]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [messages, isOpen, isLoading]);

  // Load existing conversation on open if not loaded
  useEffect(() => {
    if (isOpen && !conversationId) {
      chatApi.getConversations().then(convs => {
        if (convs.length > 0) {
          const latest = convs[0];
          setConversationId(latest.id);
          chatApi.getConversationDetail(latest.id).then(detail => {
            if (detail && detail.messages && detail.messages.length > 0) {
              setMessages(detail.messages);
            }
          });
        }
      });
      chatApi.getTenantAIProviders().then(res => {
        if (res.success && res.providers.length > 0) {
          const def = res.providers.find(p => p.isDefault) || res.providers[0];
          setActiveProviderName(def.displayName || def.providerCode);
        }
      });
    }
  }, [isOpen]);

  const handleCancelRequest = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort('USER_CANCELLED');
      abortControllerRef.current = null;
    }
    setIsLoading(false);
  };

  const handleSendMessage = async (retryText?: string) => {
    const textToSend = retryText || inputValue;
    if (!textToSend.trim() || isLoading || isSendingRef.current || cooldownSeconds > 0) return;

    isSendingRef.current = true;

    // Cancel any previous pending request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort('NEW_MESSAGE_SENT');
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setErrorMessage(null);
    setErrorCode(null);

    const clientRequestId = `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const userMsg: ChatMessage = {
      id: `client-${Date.now()}`,
      sender: 'user',
      content: textToSend.trim(),
      createdAt: new Date().toISOString(),
    };

    setMessages(prev => [...prev, userMsg]);
    if (!retryText) setInputValue('');
    setIsLoading(true);

    const activeCtx = {
      entityType: pageContext.entityType,
      entityId: pageContext.entityId,
      route: pageContext.route
    };

    try {
      const res = await chatApi.sendMessage(
        userMsg.content,
        conversationId || undefined,
        activeCtx,
        controller.signal,
        clientRequestId
      );

      setIsLoading(false);
      abortControllerRef.current = null;

      if (res.correlationId) {
        setLastCorrelationId(res.correlationId);
      }

      if (!res.success) {
        if (res.code === 'USER_CANCELLED') {
          return;
        }
        setErrorCode(res.code || 'UNKNOWN_ERROR');

        if (res.code === 'CHAT_RATE_LIMITED' || res.code === 'PROVIDER_RATE_LIMITED') {
          const waitSec = res.retryAfterSeconds && res.retryAfterSeconds > 0 ? res.retryAfterSeconds : 15;
          setCooldownSeconds(waitSec);
          setErrorMessage(res.message || `Terlalu banyak permintaan. Silakan tunggu ${waitSec} detik sebelum mencoba lagi.`);
        } else if (res.code === 'PROVIDER_QUOTA_EXCEEDED') {
          setErrorMessage(res.message || 'Kuota API provider Gemini telah habis. Silakan hubungi administrator untuk memperbarui kuota atau beralih provider.');
        } else if (res.code === 'REQUEST_IN_PROGRESS') {
          setErrorMessage(res.message || 'Permintaan sebelumnya masih diproses. Silakan tunggu respon selesai.');
        } else {
          setErrorMessage(res.message || res.error || 'Terjadi kesalahan saat memproses jawaban AI.');
        }
        return;
      }

      if (res.conversationId && res.conversationId !== conversationId) {
        setConversationId(res.conversationId);
      }

      if (res.providerCode) {
        setActiveProviderName(res.modelName || res.providerCode);
      }

      const aiMsg: ChatMessage = {
        id: res.messageId || `ai-${Date.now()}`,
        sender: 'assistant',
        content: res.reply,
        actionPreview: res.actionPreview,
        tokensUsed: res.tokensUsed?.totalTokens,
        createdAt: new Date().toISOString(),
      };

      setMessages(prev => [...prev, aiMsg]);
    } catch (err: any) {
      setIsLoading(false);
      abortControllerRef.current = null;
      setErrorMessage('Terjadi kesalahan tidak terduga pada aplikasi chat.');
    } finally {
      isSendingRef.current = false;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleConfirmAction = async (preview: ChatActionPreview, messageId: string) => {
    setActionResolvingId(preview.id);
    const res = await chatApi.confirmAction(preview.id);
    setActionResolvingId(null);

    if (res.success) {
      setMessages(prev => prev.map(m => {
        if (m.id === messageId && m.actionPreview) {
          return {
            ...m,
            actionPreview: {
              ...m.actionPreview,
              status: 'CONFIRMED',
              resultRecordId: res.recordId
            }
          };
        }
        return m;
      }));
    } else {
      alert(`Gagal mengonfirmasi aksi: ${res.error || 'Terjadi kesalahan server'}`);
    }
  };

  const handleCancelAction = async (preview: ChatActionPreview, messageId: string) => {
    setActionResolvingId(preview.id);
    const res = await chatApi.cancelAction(preview.id);
    setActionResolvingId(null);

    if (res.success) {
      setMessages(prev => prev.map(m => {
        if (m.id === messageId && m.actionPreview) {
          return {
            ...m,
            actionPreview: {
              ...m.actionPreview,
              status: 'CANCELLED'
            }
          };
        }
        return m;
      }));
    }
  };

  const handleClearChat = async () => {
    if (conversationId) {
      await chatApi.deleteConversation(conversationId);
    }
    setConversationId(null);
    setMessages([
      {
        id: `init-${Date.now()}`,
        sender: 'assistant',
        content: 'Percakapan baru telah dimulai. Apa yang bisa saya bantu terkait aktivitas sales Anda hari ini?',
        createdAt: new Date().toISOString()
      }
    ]);
    setErrorMessage(null);
  };

  return (
    <div className="fixed bottom-6 right-6 z-50 flex flex-col items-end font-['Inter',sans-serif]">
      {/* Chat Window */}
      {isOpen && (
        <div className="w-[390px] max-w-[calc(100vw-32px)] h-[560px] max-h-[calc(100vh-100px)] bg-white rounded-2xl shadow-[0_12px_45px_rgba(0,0,0,0.18)] border border-slate-200 mb-4 flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-300">
          
          {/* Header */}
          <div className="bg-gradient-to-r from-indigo-700 via-indigo-600 to-[#4f46e5] px-4 py-3 text-white flex flex-col gap-1.5 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center backdrop-blur-sm shadow-inner">
                  <span className="material-symbols-outlined text-[19px]">smart_toy</span>
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-sm font-bold tracking-wide leading-tight">SalesFlow AI</h3>
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  </div>
                  <p className="text-[10px] text-indigo-100 font-medium">Model: {activeProviderName}</p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={handleClearChat}
                  title="Mulai Percakapan Baru"
                  className="w-7 h-7 rounded-full hover:bg-white/20 flex items-center justify-center transition-colors text-indigo-100 hover:text-white"
                >
                  <span className="material-symbols-outlined text-[17px]">restart_alt</span>
                </button>
                <button 
                  onClick={() => setIsOpen(false)}
                  title="Tutup Chat"
                  className="w-7 h-7 rounded-full hover:bg-white/20 flex items-center justify-center transition-colors"
                >
                  <span className="material-symbols-outlined text-[19px]">close</span>
                </button>
              </div>
            </div>

            {/* Context Badge */}
            <div className="flex items-center gap-1.5 px-2.5 py-1 bg-black/15 rounded-lg text-[11px] text-indigo-50 border border-white/10 overflow-hidden">
              <span className="material-symbols-outlined text-[13px] shrink-0 text-indigo-200">near_me</span>
              <span className="truncate">Konteks: <strong className="font-semibold text-white">{pageContext.label}</strong></span>
            </div>
          </div>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50/60">
            {messages.map((msg) => (
              <div 
                key={msg.id} 
                className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div 
                  className={`max-w-[86%] rounded-2xl px-4 py-2.5 text-sm ${
                    msg.sender === 'user' 
                      ? 'bg-indigo-600 text-white rounded-br-sm shadow-sm' 
                      : 'bg-white border border-slate-200/90 text-slate-800 rounded-bl-sm shadow-sm'
                  }`}
                >
                  <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>

                  {/* Confirmation Card for Action Previews */}
                  {msg.actionPreview && (
                    <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-2">
                      <div className="flex items-center justify-between pb-1.5 border-b border-slate-200/80">
                        <span className="font-bold text-slate-800 flex items-center gap-1">
                          <span className="material-symbols-outlined text-[15px] text-indigo-600">assignment</span>
                          {msg.actionPreview.actionType === 'CREATE_FOLLOW_UP' && 'Usulan Follow-up'}
                          {msg.actionPreview.actionType === 'CREATE_TASK' && 'Usulan Tugas Baru'}
                          {msg.actionPreview.actionType === 'CREATE_VISIT' && 'Usulan Jadwal Kunjungan'}
                        </span>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${
                          msg.actionPreview.status === 'CONFIRMED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : msg.actionPreview.status === 'CANCELLED'
                            ? 'bg-slate-200 text-slate-600'
                            : 'bg-amber-100 text-amber-800'
                        }`}>
                          {msg.actionPreview.status}
                        </span>
                      </div>

                      {/* Action Payload Details */}
                      <div className="space-y-1 text-slate-600">
                        {msg.actionPreview.payload.customerName && (
                          <div className="flex items-center justify-between">
                            <span>Pelanggan:</span>
                            <span className="font-semibold text-slate-800">{msg.actionPreview.payload.customerName}</span>
                          </div>
                        )}
                        {msg.actionPreview.payload.title && (
                          <div className="flex items-center justify-between">
                            <span>Topik/Judul:</span>
                            <span className="font-medium text-slate-800">{msg.actionPreview.payload.title}</span>
                          </div>
                        )}
                        {(msg.actionPreview.payload.followUpDate || msg.actionPreview.payload.dueDate || msg.actionPreview.payload.planDate) && (
                          <div className="flex items-center justify-between">
                            <span>Tanggal:</span>
                            <span className="font-mono text-indigo-700">
                              {msg.actionPreview.payload.followUpDate || msg.actionPreview.payload.dueDate || msg.actionPreview.payload.planDate}
                            </span>
                          </div>
                        )}
                        {msg.actionPreview.payload.priority && (
                          <div className="flex items-center justify-between">
                            <span>Prioritas:</span>
                            <span className="font-semibold text-slate-700">{msg.actionPreview.payload.priority}</span>
                          </div>
                        )}
                        {msg.actionPreview.payload.purpose && (
                          <div className="text-slate-700 italic">
                            "{msg.actionPreview.payload.purpose}"
                          </div>
                        )}
                      </div>

                      {/* Interactive Buttons */}
                      {msg.actionPreview.status === 'PENDING' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            disabled={actionResolvingId === msg.actionPreview.id}
                            onClick={() => handleConfirmAction(msg.actionPreview!, msg.id)}
                            className="flex-1 py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg font-semibold flex items-center justify-center gap-1 transition-colors"
                          >
                            <span className="material-symbols-outlined text-[14px]">check</span>
                            Konfirmasi & Simpan
                          </button>
                          <button
                            disabled={actionResolvingId === msg.actionPreview.id}
                            onClick={() => handleCancelAction(msg.actionPreview!, msg.id)}
                            className="py-1.5 px-2.5 bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 rounded-lg font-medium transition-colors"
                          >
                            Batalkan
                          </button>
                        </div>
                      )}

                      {/* Success link to record */}
                      {msg.actionPreview.status === 'CONFIRMED' && msg.actionPreview.resultRecordId && (
                        <div className="pt-1 flex items-center justify-between text-emerald-700 font-medium">
                          <span className="flex items-center gap-1 text-[11px]">
                            <span className="material-symbols-outlined text-[14px]">check_circle</span>
                            Tersimpan di CRM!
                          </span>
                          <button
                            onClick={() => {
                              if (msg.actionPreview?.actionType === 'CREATE_FOLLOW_UP') navigate('/follow-ups');
                              else if (msg.actionPreview?.actionType === 'CREATE_TASK') navigate('/tasks');
                              else if (msg.actionPreview?.actionType === 'CREATE_VISIT') navigate('/visits');
                              setIsOpen(false);
                            }}
                            className="text-[11px] underline hover:text-emerald-900 font-semibold"
                          >
                            Buka Record &rarr;
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <span className={`text-[9px] mt-1.5 block font-medium ${msg.sender === 'user' ? 'text-indigo-200 text-right' : 'text-slate-400'}`}>
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              </div>
            ))}
            
            {/* Loading Indicator with Timer & Cancel */}
            {isLoading && (
              <div className="flex justify-start">
                <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-4 py-2.5 shadow-sm flex items-center justify-between gap-3 text-xs text-slate-500 font-medium w-full max-w-[86%]">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1 items-center">
                      <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.3s]"></div>
                      <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.15s]"></div>
                      <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce"></div>
                    </div>
                    <span>Memproses data CRM... ({elapsedSeconds}s)</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelRequest}
                    className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200 transition-colors"
                  >
                    Batalkan
                  </button>
                </div>
              </div>
            )}

            {/* Error Banner with Retry and Correlation ID */}
            {errorMessage && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-rose-600 shrink-0">
                      {errorCode === 'PROVIDER_QUOTA_EXCEEDED' ? 'hourglass_disabled' : errorCode === 'REQUEST_IN_PROGRESS' ? 'pending' : 'error'}
                    </span>
                    <span>{errorMessage}</span>
                  </div>
                  {errorCode !== 'PROVIDER_QUOTA_EXCEEDED' && errorCode !== 'REQUEST_IN_PROGRESS' && (
                    <button
                      type="button"
                      disabled={cooldownSeconds > 0 || isLoading}
                      onClick={() => {
                        const lastUserMsg = [...messages].reverse().find(m => m.sender === 'user');
                        if (lastUserMsg) handleSendMessage(lastUserMsg.content);
                      }}
                      className="shrink-0 text-indigo-700 underline font-semibold hover:text-indigo-900 disabled:text-slate-400 disabled:no-underline disabled:cursor-not-allowed"
                    >
                      {cooldownSeconds > 0 ? `Coba Lagi (${cooldownSeconds}s)` : 'Coba Lagi'}
                    </button>
                  )}
                </div>
                {lastCorrelationId && (
                  <div className="text-[10px] text-slate-400 font-mono pl-5">
                    Support Ref: {lastCorrelationId}
                  </div>
                )}
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Area */}
          <div className="p-3 bg-white border-t border-slate-100">
            <div className="flex items-end gap-2 bg-slate-50 border border-slate-200 rounded-xl p-2 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500 transition-all">
              <textarea
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={isLoading || cooldownSeconds > 0}
                placeholder={cooldownSeconds > 0 ? `Tunggu cooldown selesai (${cooldownSeconds}s)...` : "Tanya jadwal, follow-up, customer, atau buat task..."}
                className="flex-1 bg-transparent text-sm max-h-28 outline-none resize-none py-1.5 px-2 text-slate-800 placeholder-slate-400 disabled:opacity-50"
                rows={1}
                style={{ minHeight: '36px' }}
              />
              <button
                onClick={() => handleSendMessage()}
                disabled={!inputValue.trim() || isLoading || cooldownSeconds > 0}
                className="w-9 h-9 shrink-0 rounded-lg bg-indigo-600 text-white flex items-center justify-center hover:bg-indigo-700 disabled:opacity-40 disabled:hover:bg-indigo-600 transition-colors shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">send</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Action Button */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={`w-14 h-14 rounded-full shadow-lg flex items-center justify-center transition-transform hover:scale-105 active:scale-95 ${
          isOpen ? 'bg-slate-800 text-white' : 'bg-gradient-to-r from-indigo-600 to-[#4744e5] text-white'
        }`}
      >
        <span className={`material-symbols-outlined text-2xl transition-transform duration-300 ${isOpen ? 'rotate-90 scale-0' : 'rotate-0 scale-100'}`}>
          smart_toy
        </span>
        <span className={`material-symbols-outlined text-2xl absolute transition-transform duration-300 ${isOpen ? 'rotate-0 scale-100' : '-rotate-90 scale-0'}`}>
          close
        </span>
      </button>
    </div>
  );
};
