import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { aiProvidersApi, AIProviderConfig, TenantAIProviderOption, AIModelInfo } from '../../services/aiProvidersApi';

interface AIProviderSettingsPageProps {
  mode?: 'platform' | 'tenant' | 'auto';
  embedded?: boolean;
}

export const AIProviderSettingsPage: React.FC<AIProviderSettingsPageProps> = ({
  mode = 'auto',
  embedded = false
}) => {
  const { currentUser, currentTenant } = useAuth();
  const isSuperAdmin = (currentUser as any)?.isPlatformUser || currentUser?.role === 'SUPER_ADMIN';

  // Determine resolved mode: 'platform' for Super Admin, 'tenant' for Tenant Admin
  const resolvedMode = mode === 'auto' 
    ? (isSuperAdmin ? 'platform' : 'tenant') 
    : mode;

  // Platform State
  const [platformProviders, setPlatformProviders] = useState<AIProviderConfig[]>([]);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AIProviderConfig | null>(null);
  const [availableModels, setAvailableModels] = useState<AIModelInfo[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);

  // Tenant State
  const [tenantProviders, setTenantProviders] = useState<TenantAIProviderOption[]>([]);

  // Common State
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Form State (for Super Admin editing provider config)
  const [displayName, setDisplayName] = useState('');
  const [modelName, setModelName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [sortOrder, setSortOrder] = useState(0);
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [capVision, setCapVision] = useState(true);
  const [capTools, setCapTools] = useState(true);
  const [capStreaming, setCapStreaming] = useState(true);

  // Secret Management Modal State
  const [showSecretModal, setShowSecretModal] = useState(false);
  const [secretProviderCode, setSecretProviderCode] = useState<string | null>(null);
  const [secretProviderName, setSecretProviderName] = useState<string>('');
  const [secretIsConfigured, setSecretIsConfigured] = useState<boolean>(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKeyText, setShowApiKeyText] = useState(false);
  const [secretSubmitting, setSecretSubmitting] = useState(false);

  // Revoke Confirm Modal State
  const [showRevokeModal, setShowRevokeModal] = useState(false);
  const [revokeProviderCode, setRevokeProviderCode] = useState<string | null>(null);
  const [revokeProviderName, setRevokeProviderName] = useState<string>('');
  const [revokeSubmitting, setRevokeSubmitting] = useState(false);

  const loadData = async () => {
    setIsLoading(true);
    setError(null);
    try {
      if (resolvedMode === 'platform') {
        const data = await aiProvidersApi.getPlatformProviders();
        setPlatformProviders(data);
      } else {
        const data = await aiProvidersApi.getTenantProviders();
        setTenantProviders(data);
      }
    } catch (err: any) {
      setError(err.message || 'Gagal memuat konfigurasi provider AI.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [resolvedMode]);

  useEffect(() => {
    if (successMsg) {
      const t = setTimeout(() => setSuccessMsg(null), 3500);
      return () => clearTimeout(t);
    }
  }, [successMsg]);

  const numberOrFallback = (val: any, fb: number) => {
    const n = Number(val);
    return isNaN(n) ? fb : n;
  };

  const openEditModal = (provider: AIProviderConfig) => {
    setEditingProvider(provider);
    setDisplayName(provider.displayName || '');
    setModelName(provider.modelName || '');
    setEndpoint(provider.endpoint || '');
    setEnabled(Boolean(provider.enabled));
    setIsDefault(Boolean(provider.isDefault));
    setSortOrder(provider.sortOrder || 0);
    setTemperature(numberOrFallback(provider.parameters?.temperature, 0.7));
    setMaxTokens(numberOrFallback(provider.parameters?.maxTokens, 2048));
    setCapVision(provider.capabilities?.vision !== false);
    setCapTools(provider.capabilities?.functionCalling !== false);
    setCapStreaming(provider.capabilities?.streaming !== false);
    setShowEditModal(true);

    // Fetch catalog models for this provider
    setIsLoadingModels(true);
    aiProvidersApi.getProviderModels(provider.providerCode)
      .then(models => setAvailableModels(models))
      .catch(() => setAvailableModels([]))
      .finally(() => setIsLoadingModels(false));
  };

  const handleQuickMigrateModel = async (provider: AIProviderConfig) => {
    const targetModel = provider.recommendedModel || (provider.providerCode === 'GEMINI' ? 'gemini-3.6-flash' : 'gpt-4o-mini');
    const targetDisplay = provider.providerCode === 'GEMINI' ? 'Google Gemini 3.6 Flash' : 'OpenAI GPT-4o-mini';
    setSavingId(provider.id);
    setError(null);
    try {
      await aiProvidersApi.updatePlatformProvider(provider.id, {
        modelName: targetModel,
        displayName: targetDisplay
      });
      setSuccessMsg(`Model untuk ${provider.displayName} berhasil dimigrasikan ke ${targetModel}.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Gagal memigrasikan model.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSavePlatformProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProvider) return;

    setSavingId(editingProvider.id);
    setError(null);
    try {
      await aiProvidersApi.updatePlatformProvider(editingProvider.id, {
        displayName,
        modelName,
        endpoint: endpoint.trim() ? endpoint.trim() : null,
        enabled,
        isDefault,
        sortOrder: Number(sortOrder),
        capabilities: {
          vision: capVision,
          functionCalling: capTools,
          streaming: capStreaming
        },
        parameters: {
          temperature: Number(temperature),
          maxTokens: Number(maxTokens)
        }
      });
      setShowEditModal(false);
      setSuccessMsg(`Konfigurasi provider ${editingProvider.providerCode} berhasil diperbarui.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Gagal menyimpan konfigurasi provider.');
    } finally {
      setSavingId(null);
    }
  };

  const handleSelectTenantProvider = async (providerCode: string) => {
    setSavingId(providerCode);
    setError(null);
    try {
      await aiProvidersApi.selectTenantProvider(providerCode);
      setSuccessMsg(`Provider AI aktif untuk workspace berhasil diubah ke ${providerCode}.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Gagal mengganti provider AI workspace.');
    } finally {
      setSavingId(null);
    }
  };

  const openSecretModal = (code: string, name: string, isConfigured: boolean) => {
    setSecretProviderCode(code);
    setSecretProviderName(name);
    setSecretIsConfigured(isConfigured);
    setApiKeyInput(''); // NEVER prefill with old key
    setShowApiKeyText(false);
    setShowSecretModal(true);
  };

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secretProviderCode || !apiKeyInput.trim()) return;

    if (apiKeyInput.trim().length < 4) {
      setError('API key harus memiliki minimal 4 karakter.');
      return;
    }

    setSecretSubmitting(true);
    setError(null);
    try {
      const res = await aiProvidersApi.saveProviderSecret(secretProviderCode, apiKeyInput.trim());
      setShowSecretModal(false);
      setApiKeyInput('');
      setSuccessMsg(res.message || `API key untuk ${secretProviderCode} berhasil disimpan.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Gagal menyimpan API key.');
    } finally {
      setSecretSubmitting(false);
    }
  };

  const openRevokeModal = (code: string, name: string) => {
    setRevokeProviderCode(code);
    setRevokeProviderName(name);
    setShowRevokeModal(true);
  };

  const handleRevokeSecret = async () => {
    if (!revokeProviderCode) return;

    setRevokeSubmitting(true);
    setError(null);
    try {
      const res = await aiProvidersApi.revokeProviderSecret(revokeProviderCode);
      setShowRevokeModal(false);
      setRevokeProviderCode(null);
      setSuccessMsg(res.message || `API key untuk ${revokeProviderCode} berhasil dicabut.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Gagal mencabut API key.');
    } finally {
      setRevokeSubmitting(false);
    }
  };

  return (
    <div className={embedded ? 'space-y-6' : 'p-8 max-w-7xl mx-auto space-y-6'}>
      {/* Header */}
      {!embedded && (
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-6 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <span className="material-symbols-outlined text-24px">smart_toy</span>
              </div>
              <div>
                <h1 className="text-2xl font-bold text-slate-900">
                  {resolvedMode === 'platform' ? 'AI Provider Management (Platform)' : 'AI Assistant Settings (Tenant)'}
                </h1>
                <p className="text-sm text-slate-500 mt-1">
                  {resolvedMode === 'platform' 
                    ? 'Konfigurasi provider AI, enkripsi API key, model, dan parameter runtime platform.' 
                    : 'Pilih provider AI default dan konfigurasi API key khusus untuk workspace Anda.'
                  }
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={loadData}
              disabled={isLoading}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50"
            >
              <span className="material-symbols-outlined text-[18px]">refresh</span>
              <span>Refresh</span>
            </button>
          </div>
        </div>
      )}

      {/* Security Banner: Explicit Zero-Secret & AES-256-GCM Architecture */}
      <div className="bg-slate-50 p-4.5 rounded-xl border border-slate-200 flex items-start gap-3.5">
        <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center flex-shrink-0 mt-0.5">
          <span className="material-symbols-outlined text-[20px]">shield_lock</span>
        </div>
        <div className="text-sm text-slate-700 flex-1">
          <div className="font-semibold text-slate-900 mb-0.5">
            Garansi Keamanan Kredensial (Secure by Design & AES-256-GCM)
          </div>
          <p className="leading-relaxed">
            API key yang disimpan dienkripsi secara aman menggunakan authenticated encryption <strong>AES-256-GCM</strong> dengan server secret key (<code className="font-mono text-xs bg-slate-200 px-1.5 py-0.5 rounded">AI_SECRET_ENCRYPTION_KEY</code>). Plaintext API key tidak pernah disimpan di database atau dikirim ke frontend. Sistem hanya menampilkan 4 karakter pertama diikuti masking (<code className="font-mono text-xs bg-slate-200 px-1.5 py-0.5 rounded">xxxx****************</code>) sebagai konfirmasi.
          </p>
        </div>
      </div>

      {/* Notifications */}
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-lg text-sm flex items-center gap-2.5">
          <span className="material-symbols-outlined text-emerald-600">check_circle</span>
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-lg text-sm flex items-center gap-2.5">
          <span className="material-symbols-outlined text-rose-600">error</span>
          <span>{error}</span>
        </div>
      )}

      {/* Loading State */}
      {isLoading ? (
        <div className="py-12 flex flex-col items-center justify-center gap-3">
          <span className="material-symbols-outlined text-36px text-indigo-600 animate-spin">
            progress_activity
          </span>
          <span className="text-sm text-slate-500">Memuat konfigurasi provider AI...</span>
        </div>
      ) : resolvedMode === 'platform' ? (
        /* SUPER ADMIN: PLATFORM VIEW */
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">
              Daftar Platform AI Provider
            </h2>
            <span className="text-xs text-slate-500">
              Total: {platformProviders.length} provider
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {platformProviders.map((prov) => (
              <div 
                key={prov.id} 
                className={`bg-white rounded-xl border ${
                  prov.isDefault ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-slate-200'
                } p-5 shadow-sm flex flex-col justify-between gap-4 hover:shadow-md transition`}
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center text-slate-700">
                        <span className="material-symbols-outlined">
                          {prov.providerCode === 'GEMINI' ? 'smart_toy' : prov.providerCode === 'OPENAI' ? 'psychology' : 'memory'}
                        </span>
                      </div>
                      <div>
                        <div className="font-bold text-slate-900 text-base">{prov.displayName}</div>
                        <div className="text-xs font-mono text-slate-400">{prov.providerCode}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {prov.isDefault && (
                        <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                          Default
                        </span>
                      )}
                      <span className={`px-2 py-0.5 text-[11px] font-semibold rounded-full ${prov.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                        {prov.enabled ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2.5 text-sm border-t border-slate-100 pt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Model:</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-medium text-slate-800">{prov.modelName}</span>
                        {prov.isDeprecated ? (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200" title={prov.deprecationNotice || 'Model telah dihentikan oleh provider (HTTP 404)'}>
                            <span className="material-symbols-outlined text-[12px]">warning</span>
                            Deprecated
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            Active
                          </span>
                        )}
                      </div>
                    </div>

                    {prov.isDeprecated && (
                      <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          <span className="material-symbols-outlined text-[16px] text-rose-600 mt-0.5">error</span>
                          <div>
                            <div className="font-semibold">Model Tidak Lagi Tersedia (HTTP 404)</div>
                            <div className="text-[11px] text-rose-700">{prov.deprecationNotice || 'Model ini telah dihentikan oleh Google dan memicu HTTP 404.'}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleQuickMigrateModel(prov)}
                          disabled={savingId !== null}
                          className="shrink-0 px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white font-medium rounded text-[11px] flex items-center gap-1 shadow-sm transition"
                        >
                          Migrasi ke {prov.recommendedModel || '3.6-flash'}
                        </button>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Endpoint:</span>
                      <span className="text-xs font-mono text-slate-600 truncate max-w-[180px]" title={prov.endpoint || 'Default SDK'}>
                        {prov.endpoint || '(Default SDK)'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">API Key Status:</span>
                      {prov.configured ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                          <span className="material-symbols-outlined text-[13px]">shield_check</span>
                          Configured
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                          <span className="material-symbols-outlined text-[13px]">key_off</span>
                          Not Configured
                        </span>
                      )}
                    </div>
                    {prov.configured && prov.maskedApiKey && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Masked Key:</span>
                        <code className="font-mono text-xs font-semibold bg-slate-100 text-slate-800 px-2 py-0.5 rounded border border-slate-200">
                          {prov.maskedApiKey}
                        </code>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Temperature:</span>
                      <span className="font-medium text-slate-800">{prov.parameters?.temperature ?? 0.7}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Max Tokens:</span>
                      <span className="font-medium text-slate-800">{prov.parameters?.maxTokens ?? 2048}</span>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2">
                    <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                      {prov.capabilities?.vision ? '+ Vision' : '- Vision'}
                    </span>
                    <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                      {prov.capabilities?.functionCalling ? '+ CRM Tools' : '- Tools'}
                    </span>
                    <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                      {prov.capabilities?.streaming ? '+ Stream' : '- Stream'}
                    </span>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                  <div className="flex items-center gap-1.5">
                    {prov.configured ? (
                      <>
                        <button
                          onClick={() => openSecretModal(prov.providerCode, prov.displayName, true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 transition"
                          title="Ganti API Key dengan yang baru"
                        >
                          <span className="material-symbols-outlined text-[15px]">key</span>
                          Ganti Key
                        </button>
                        <button
                          onClick={() => openRevokeModal(prov.providerCode, prov.displayName)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 transition"
                          title="Cabut API Key ini"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete_sweep</span>
                          Revoke
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => openSecretModal(prov.providerCode, prov.displayName, false)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 transition"
                      >
                        <span className="material-symbols-outlined text-[15px]">add_moderator</span>
                        Set API Key
                      </button>
                    )}
                  </div>
                  <button
                    onClick={() => openEditModal(prov)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-indigo-600 bg-indigo-50 hover:bg-indigo-100 transition"
                  >
                    <span className="material-symbols-outlined text-[15px]">edit</span>
                    Konfigurasi
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* TENANT ADMIN: SELECTION VIEW */
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">
              Provider AI Tersedia untuk Workspace Anda
            </h2>
            <span className="text-xs text-slate-500">
              Tenant: {currentTenant?.name || 'Current Tenant'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {tenantProviders.map((topt) => (
              <div 
                key={topt.providerCode}
                className={`bg-white rounded-xl border ${topt.isDefault ? 'border-indigo-600 ring-2 ring-indigo-500' : 'border-slate-200'} p-5 shadow-sm flex flex-col justify-between gap-4 transition`}
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center text-slate-700">
                        <span className="material-symbols-outlined">
                          {topt.providerCode === 'GEMINI' ? 'smart_toy' : topt.providerCode === 'OPENAI' ? 'psychology' : 'memory'}
                        </span>
                      </div>
                      <div>
                        <div className="font-bold text-slate-900">{topt.displayName}</div>
                        <div className="text-xs font-mono text-slate-400">{topt.providerCode}</div>
                      </div>
                    </div>
                    <div>
                      {topt.isDefault ? (
                        <span className="px-2.5 py-1 text-xs font-semibold rounded-full bg-indigo-600 text-white flex items-center gap-1">
                          <span className="material-symbols-outlined text-[14px]">check</span>
                          Aktif
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-slate-100 text-slate-500">
                          Tersedia
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2 text-sm border-t border-slate-100 pt-3">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Model Default:</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-medium text-slate-800">{topt.modelName}</span>
                        {topt.isDeprecated && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200" title={topt.deprecationNotice || 'Model telah dihentikan oleh provider'}>
                            Deprecated
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Status API Key:</span>
                      {topt.configured ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                          <span className="material-symbols-outlined text-[13px]">shield_check</span>
                          Configured
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                          <span className="material-symbols-outlined text-[13px]">key_off</span>
                          Not Configured
                        </span>
                      )}
                    </div>
                    {topt.hasCustomKey && topt.maskedApiKey ? (
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500">Workspace Key:</span>
                        <code className="font-mono text-xs font-semibold bg-slate-100 text-slate-800 px-2 py-0.5 rounded border border-slate-200">
                          {topt.maskedApiKey}
                        </code>
                      </div>
                    ) : topt.configured ? (
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500">Sumber Kunci:</span>
                        <span className="text-xs text-indigo-600 font-medium bg-indigo-50 px-2 py-0.5 rounded">Platform Default</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between">
                      <span className="text-slate-500">Kapabilitas:</span>
                      <span className="text-xs font-medium text-indigo-600">Vision, CRM Tools, Stream</span>
                    </div>
                  </div>

                  <div className="mt-4 p-1.5">
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Assistant workspace akan memakai provider ini untuk suggestions, follow-up automation, dan reporting.
                    </p>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => openSecretModal(topt.providerCode, topt.displayName, Boolean(topt.hasCustomKey))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 transition"
                    >
                      <span className="material-symbols-outlined text-[14px]">key</span>
                      {topt.hasCustomKey ? 'Ganti Workspace Key' : 'Set Workspace Key'}
                    </button>
                    {topt.hasCustomKey && (
                      <button
                        onClick={() => openRevokeModal(topt.providerCode, topt.displayName)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-rose-600 hover:bg-rose-50 transition"
                        title="Hapus custom key workspace dan gunakan default platform"
                      >
                        <span className="material-symbols-outlined text-[14px]">delete_sweep</span>
                        Revoke
                      </button>
                    )}
                  </div>
                  <button
                    onClick={() => handleSelectTenantProvider(topt.providerCode)}
                    disabled={topt.isDefault || savingId === topt.providerCode}
                    className={`w-full py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-2 transition ${
                      topt.isDefault
                        ? 'bg-slate-100 text-slate-400 cursor-default'
                        : 'bg-indigo-600 text-white hover:bg-indigo-700'
                    }`}
                  >
                    {savingId === topt.providerCode ? (
                      <span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span>
                    ) : topt.isDefault ? (
                      <span className="material-symbols-outlined text-[18px]">check_circle</span>
                    ) : (
                      <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
                    )}
                    <span>{topt.isDefault ? 'Provider Aktif Saat Ini' : 'Pilih & Aktifkan'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SUPER ADMIN: Edit Provider Modal */}
      {showEditModal && editingProvider && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-[550px] max-w-full shadow-2xl">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-lg">
                  Konfigurasi {editingProvider.providerCode}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">Atur model, endpoint, parameter, dan status provider platform.</p>
              </div>
              <button 
                onClick={() => setShowEditModal(false)}
                className="text-slate-400 hover:text-slate-600 px-2 py-1 rounded-md"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <form onSubmit={handleSavePlatformProvider} className="p-5 space-y-4.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Tampilan (Display Name)</label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">Nama Model (Model Name)</label>
                    {availableModels.length > 0 && (
                      <span className="text-[11px] text-slate-500">
                        {isLoadingModels ? 'Memuat katalog...' : 'Katalog Model Tersedia'}
                      </span>
                    )}
                  </div>
                  
                  {availableModels.length > 0 ? (
                    <div className="space-y-1.5">
                      <select
                        value={modelName}
                        onChange={(e) => {
                          const val = e.target.value;
                          setModelName(val);
                          const matched = availableModels.find(m => m.modelName === val);
                          if (matched && editingProvider?.providerCode === 'GEMINI') {
                            setDisplayName(`Google ${matched.displayName.replace(' (Recommended)', '')}`);
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                      >
                        {availableModels.map((m) => (
                          <option key={m.modelName} value={m.modelName} disabled={m.status === 'DEPRECATED'}>
                            {m.displayName} ({m.modelName}) {m.status === 'DEPRECATED' ? '— [DEPRECATED / 404]' : m.status === 'PREVIEW' ? '— [PREVIEW]' : '— [ACTIVE]'}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                        <span>Model aktif:</span>
                        <code className="font-mono font-semibold bg-slate-100 px-1 py-0.5 rounded text-slate-800">{modelName}</code>
                      </div>
                    </div>
                  ) : (
                    <input
                      type="text"
                      required
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                    />
                  )}

                  {/* Deprecation warning banner */}
                  {(modelName.includes('1.5') || modelName.includes('2.5') || availableModels.find(m => m.modelName === modelName)?.status === 'DEPRECATED') && (
                    <div className="mt-2 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[16px] text-rose-600">warning</span>
                        <span>Model '{modelName}' telah ditarik Google (HTTP 404).</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setModelName('gemini-3.6-flash');
                          setDisplayName('Google Gemini 3.6 Flash');
                        }}
                        className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded font-medium text-[11px] shrink-0"
                      >
                        Ganti ke gemini-3.6-flash
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Endpoint URL (Opsional, wajib HTTPS)</label>
                <input
                  type="url"
                  placeholder="https://generativelanguage.googleapis.com"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Temperature (0.0 - 2.0)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={temperature}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Max Tokens (100 - 8192)</label>
                  <input
                    type="number"
                    min="100"
                    max="8192"
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">Kapabilitas yang Diaktifkan</label>
                <div className="flex items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={capVision} onChange={(ee) => setCapVision(ee.target.checked)} className="rounded text-indigo-600" />
                    Vision / Images
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={capTools} onChange={(ee) => setCapTools(ee.target.checked)} className="rounded text-indigo-600" />
                    CRM Function Calling
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={capStreaming} onChange={(ee) => setCapStreaming(ee.target.checked)} className="rounded text-indigo-600" />
                    Streaming
                  </label>
                </div>
              </div>

              <div className="bg-slate-50 p-3.5 rounded-lg border border-slate-200 space-y-3">
                <label className="inline-flex items-center justify-between w-full cursor-pointer">
                  <span className="text-sm font-medium text-slate-800">Aktifkan Provider (Enabled)</span>
                  <input type="checkbox" checked={enabled} onChange={(ee) => setEnabled(ee.target.checked)} className="rounded text-indigo-600 w-5 h-5" />
                </label>
                <label className="inline-flex items-center justify-between w-full cursor-pointer">
                  <span className="text-sm font-medium text-slate-800">Jadikan Default Platform</span>
                  <input type="checkbox" checked={isDefault} onChange={(ee) => setIsDefault(ee.target.checked)} className="rounded text-indigo-600 w-5 h-5" />
                </label>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingId !== null}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 flex items-center gap-2"
                >
                  {savingId ? (
                    <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
                  ) : null}
                  Simpan Konfigurasi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set / Replace API Key Modal */}
      {showSecretModal && secretProviderCode && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-[500px] max-w-full shadow-2xl">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">key</span>
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">
                    {secretIsConfigured ? 'Ganti API Key' : 'Konfigurasi API Key'} {secretProviderName}
                  </h3>
                  <p className="text-xs text-slate-500">{secretProviderCode} — AES-256-GCM Encrypted</p>
                </div>
              </div>
              <button
                onClick={() => { setShowSecretModal(false); setApiKeyInput(''); }}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-md"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <form onSubmit={handleSaveSecret} className="p-5 space-y-4">
              <div className="bg-slate-50 p-3.5 rounded-lg border border-slate-200 text-xs text-slate-600 space-y-1.5">
                <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-indigo-600 text-[16px]">lock</span>
                  Enkripsi Sekali Arah (One-Way Visibility)
                </div>
                <p className="leading-relaxed">
                  Kunci API akan dienkripsi dengan <strong>AES-256-GCM</strong>. Setelah disimpan, hanya <strong>4 karakter pertama</strong> yang akan terlihat sebagai verifikasi (<code className="font-mono bg-slate-200 px-1 py-0.5 rounded">xxxx****************</code>). Nilai asli kunci tidak dapat dibaca kembali oleh siapa pun.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {secretIsConfigured ? 'Masukkan API Key Baru' : 'Masukkan API Key'}
                </label>
                <div className="relative">
                  <input
                    type={showApiKeyText ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    placeholder="Contoh: sk-... atau AIza..."
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    className="w-full pl-3 pr-10 py-2.5 rounded-lg border border-slate-200 text-sm font-mono focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKeyText(!showApiKeyText)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1"
                    title={showApiKeyText ? 'Sembunyikan karakter' : 'Tampilkan karakter yang sedang diketik'}
                  >
                    <span className="material-symbols-outlined text-[18px]">
                      {showApiKeyText ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 mt-1 block">
                  Panjang minimal 4 karakter. Nilai tidak akan pernah disimpan di browser.
                </span>
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => { setShowSecretModal(false); setApiKeyInput(''); }}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={secretSubmitting || apiKeyInput.trim().length < 4}
                  className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 flex items-center gap-2"
                >
                  {secretSubmitting ? (
                    <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
                  ) : (
                    <span className="material-symbols-outlined text-[16px]">lock</span>
                  )}
                  Simpan & Enkripsi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Revoke API Key Confirmation Modal */}
      {showRevokeModal && revokeProviderCode && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-[440px] max-w-full shadow-2xl">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">warning</span>
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">Konfirmasi Cabut API Key</h3>
                  <p className="text-xs text-slate-500">{revokeProviderName} ({revokeProviderCode})</p>
                </div>
              </div>
              <button
                onClick={() => setShowRevokeModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-md"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              <p className="text-sm text-slate-700 leading-relaxed">
                Apakah Anda yakin ingin mencabut API key untuk provider <strong>{revokeProviderName}</strong>?
              </p>
              <div className="bg-amber-50 p-3 rounded-lg border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                <span className="material-symbols-outlined text-amber-600 text-[16px] mt-0.5">info</span>
                <span>
                  Ciphertext API key akan dihapus secara permanen dari database. Layanan AI provider ini tidak akan dapat digunakan hingga API key baru dikonfigurasi.
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 p-4 bg-slate-50 rounded-b-xl border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowRevokeModal(false)}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-200/50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleRevokeSecret}
                disabled={revokeSubmitting}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 flex items-center gap-2"
              >
                {revokeSubmitting ? (
                  <span className="material-symbols-outlined animate-spin text-[16px]">progress_activity</span>
                ) : (
                  <span className="material-symbols-outlined text-[16px]">delete_sweep</span>
                )}
                Cabut Kunci Sekarang
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
