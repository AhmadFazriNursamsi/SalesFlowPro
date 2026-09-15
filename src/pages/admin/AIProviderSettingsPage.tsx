import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { aiProvidersApi, AIProviderConfig, TenantAIProviderOption } from '../../services/aiProvidersApi';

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

  // Tenant State
  const [tenantProviders, setTenantProviders] = useState<TenantAIProviderOption[]>([]);

  // Common State
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Form State (for Super Admin editing)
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
                    ? 'Konfigurasi provider AI, model, dan parameter sales assistant untuk seluruh platform.' 
                    : 'Pilih provider AI dan model default untuk assistant sales workspace Anda.'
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

      {/* Security Banner: Explicit Zero-Secret Architecture */}
      <div className="bg-slate-50 p-4.5 rounded-xl border border-slate-200 flex items-start gap-3.5">
        <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center flex-shrink-0 mt-0.5">
          <span className="material-symbols-outlined text-[20px]">shield_lock</span>
        </div>
        <div className="text-sm text-slate-700 flex-1">
          <div className="font-semibold text-slate-900 mb-0.5">
            Garansi Keamanan Kredensial (Secure by Design)
          </div>
          <p className="leading-relaxed">
            Sesuai rancangan keamanan, API Key provider AI (<code className="font-mono text-xs bg-slate-200 px-1.5 py-0.5 rounded">GEMINI_API_KEY</code>, <code className="font-mono text-xs bg-slate-200 px-1.5 py-0.5 rounded">OPENAI_API_KEY</code>, dan <code className="font-mono text-xs bg-slate-200 px-1.5 py-0.5 rounded">ANTHROPIC_API_KEY</code>) <strong>hanya disimpan pada environment server backend</strong>. Master Data hanya mengelola metadata provider, model, dan parameter runtime. Tidak ada API key yang disimpan di database atau ditransmisikan ke frontend.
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
                          Platform Default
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
                      <span className="font-mono font-medium text-slate-800">{prov.modelName}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Endpoint:</span>
                      <span className="text-xs font-mono text-slate-600 truncate max-w-[190px]" title={prov.endpoint || 'Default SDK'}>
                        {prov.endpoint || '(Default SDK)'}
                      </span>
                    </div>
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

                <div className="mt-4 flex items-center justify-end">
                  <button
                    onClick={() => openEditModal(prov)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium text-indigo-600 bg-indigo-50 hover:bg-indigo-100 transition"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit</span>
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
                    <div className="flex justify-between">
                      <span className="text-slate-500">Model Default:</span>
                      <span className="font-mono font-medium text-slate-800">{topt.modelName}</span>
                    </div>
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

                <div className="mt-4 pt-3 border-t border-slate-100">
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
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Model (Model Name)</label>
                  <input
                    type="text"
                    required
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                  />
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
    </div>
  );
};
