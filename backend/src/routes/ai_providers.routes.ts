import { Router } from 'express';
import { pool } from '../db';
import { logAudit } from '../utils/audit';
import { hasProviderApiKey, getProviderApiKey } from '../env';
import { encryptAiSecret, decryptAiSecret, generateMaskedApiKey } from '../utils/aiEncryption';
import { getProviderModels, validateModelSupport, getModelDefinition, getDefaultModel } from '../services/ai/modelCatalog';

export const aiProvidersRoutes = Router();

// Rate limiter for secret rotation and revocation (max 10 requests per minute per actor)
const secretRateLimits = new Map<string, { count: number; resetAt: number }>();
function checkSecretRateLimit(identifier: string): boolean {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxAttempts = 10;
  const entry = secretRateLimits.get(identifier);
  if (!entry || now > entry.resetAt) {
    secretRateLimits.set(identifier, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxAttempts) {
    return false;
  }
  entry.count++;
  return true;
}

// Recursively checks for forbidden secret keys (case-insensitive, underscore/dash agnostic)
export function hasForbiddenSecretFields(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    return obj.some(hasForbiddenSecretFields);
  }
  for (const [key, val] of Object.entries(obj)) {
    const normalizedKey = key.toLowerCase().replace(/[-_\s]/g, '');
    if (
      normalizedKey.includes('apikey') ||
      normalizedKey.includes('secret') ||
      normalizedKey.includes('token') ||
      normalizedKey.includes('credential') ||
      normalizedKey.includes('password') ||
      normalizedKey.includes('privatekey') ||
      normalizedKey === 'key' ||
      normalizedKey === 'auth'
    ) {
      return true;
    }
    if (typeof val === 'object' && val !== null) {
      if (hasForbiddenSecretFields(val)) return true;
    }
  }
  return false;
}

// Middleware: immediately reject any request payload containing secret fields,
// except dedicated /:providerCode/secret endpoint which strictly accepts { apiKey: string } only.
aiProvidersRoutes.use((req: any, res: any, next: any) => {
  const isSecretRoute = req.path.endsWith('/secret') || req.path.includes('/secret');
  if (isSecretRoute) {
    if (hasForbiddenSecretFields(req.query)) {
      return res.status(400).json({
        success: false,
        error: 'Query parameter mengandung field rahasia terlarang.',
        code: 'FORBIDDEN_SECRET_FIELD_IN_QUERY'
      });
    }
    if (['POST', 'PUT'].includes(req.method)) {
      if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({
          success: false,
          error: 'Body JSON wajib dikirimkan dengan format { apiKey: string }.',
          code: 'INVALID_PAYLOAD'
        });
      }
      // Check for forbidden secret fields other than apiKey / api_key
      for (const [key, val] of Object.entries(req.body)) {
        const normalizedKey = key.toLowerCase().replace(/[-_\s]/g, '');
        if (normalizedKey !== 'apikey') {
          if (
            normalizedKey.includes('secret') ||
            normalizedKey.includes('token') ||
            normalizedKey.includes('credential') ||
            normalizedKey.includes('password') ||
            normalizedKey.includes('privatekey') ||
            normalizedKey === 'key' ||
            normalizedKey === 'auth'
          ) {
            return res.status(400).json({
              success: false,
              error: `Field rahasia terlarang '${key}' tidak diizinkan. Hanya field 'apiKey' yang diperbolehkan.`,
              code: 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD'
            });
          }
        }
      }
    }
    return next();
  }

  if (hasForbiddenSecretFields(req.body) || hasForbiddenSecretFields(req.query)) {
    return res.status(400).json({
      success: false,
      error: 'Payload mengandung field rahasia terlarang. API key tidak boleh dikirim melalui API atau disimpan di database.',
      code: 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD'
    });
  }
  next();
});

// Helper: validate endpoint to prevent SSRF
function validateSafeEndpoint(endpoint?: string | null): boolean {
  if (!endpoint) return true;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.match(/^172\.(1[6-9]|2[0-9]|3[0-1])\./) ||
      host.startsWith('169.254.') ||
      host === '0.0.0.0'
    ) {
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// SUPER ADMIN: Platform Provider Management (tenantId IS NULL)
// ---------------------------------------------------------------------------

// 0. GET /api/master-data/ai-providers/models/:providerCode - List supported & catalog models
aiProvidersRoutes.get('/models/:providerCode', (req: any, res: any) => {
  const { providerCode } = req.params;
  const models = getProviderModels(providerCode);
  res.json({
    success: true,
    providerCode: String(providerCode).toUpperCase(),
    defaultModel: getDefaultModel(providerCode),
    models
  });
});

// 1. GET /api/master-data/ai-providers/platform
aiProvidersRoutes.get('/platform', async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  if (actorRole !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Access denied. Super Admin required.' });
  }

  try {
    const [rows]: any = await pool.query(
      `SELECT id, providerCode, displayName, modelName, endpoint, enabled, isDefault, sortOrder, capabilities, parameters, createdAt, updatedAt
       FROM ai_provider_configs
       WHERE tenantId IS NULL
       ORDER BY sortOrder ASC, id ASC`
    );

    // Query platform secrets
    const [secretRows]: any = await pool.query(
      `SELECT providerCode, keyPrefix FROM ai_provider_secrets WHERE tenantId IS NULL`
    );
    const secretMap = new Map<string, string>();
    for (const s of secretRows) {
      secretMap.set(s.providerCode, s.keyPrefix);
    }

    const formatted = rows.map((r: any) => {
      const dbPrefix = secretMap.get(r.providerCode);
      let isConfigured = false;
      let maskedKey: string | null = null;

      if (dbPrefix) {
        isConfigured = true;
        maskedKey = generateMaskedApiKey(dbPrefix);
      } else if (hasProviderApiKey(r.providerCode)) {
        const envKey = getProviderApiKey(r.providerCode);
        if (envKey && envKey.trim().length >= 4) {
          isConfigured = true;
          maskedKey = generateMaskedApiKey(envKey.trim().slice(0, 4));
        }
      }

      const modelDef = getModelDefinition(r.providerCode, r.modelName);
      const isDeprecated = modelDef ? modelDef.status === 'DEPRECATED' : (r.providerCode === 'GEMINI' && (r.modelName.includes('1.5') || r.modelName.includes('2.5')));
      const deprecationNotice = modelDef?.deprecationNotice || (isDeprecated ? `Model '${r.modelName}' tidak lagi didukung oleh provider.` : null);
      const recommendedModel = modelDef?.recommendedAlternative || (isDeprecated ? getDefaultModel(r.providerCode) : null);

      return {
        ...r,
        enabled: Boolean(r.enabled),
        isDefault: Boolean(r.isDefault),
        configured: isConfigured,
        maskedApiKey: maskedKey,
        isDeprecated,
        deprecationNotice,
        recommendedModel,
        capabilities: typeof r.capabilities === 'string' ? JSON.parse(r.capabilities) : (r.capabilities || {}),
        parameters: typeof r.parameters === 'string' ? JSON.parse(r.parameters) : (r.parameters || {})
      };
    });

    res.json({ success: true, providers: formatted });
  } catch (err: any) {
    console.error('Error fetching platform AI providers:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 2. POST /api/master-data/ai-providers/platform
aiProvidersRoutes.post('/platform', async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  if (actorRole !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Access denied. Super Admin required.' });
  }

  const { providerCode, displayName, modelName, endpoint, enabled, isDefault, sortOrder, capabilities, parameters } = req.body || {};

  if (!providerCode || !displayName || !modelName) {
    return res.status(400).json({ error: 'providerCode, displayName, and modelName are required.' });
  }

  const normalizedCode = String(providerCode).toUpperCase().trim();
  if (!['GEMINI', 'OPENAI', 'ANTHROPIC'].includes(normalizedCode)) {
    return res.status(400).json({ error: 'Unsupported providerCode. Allowed: GEMINI, OPENAI, ANTHROPIC.' });
  }

  // Model validation against catalog
  const modelValidation = validateModelSupport(normalizedCode, String(modelName).trim());
  if (!modelValidation.isValid) {
    return res.status(400).json({
      error: modelValidation.error || `Model '${modelName}' tidak didukung atau telah dihentikan oleh provider.`,
      code: modelValidation.isDeprecated ? 'MODEL_DEPRECATED' : 'INVALID_MODEL',
      recommendation: modelValidation.recommendation
    });
  }

  // SSRF check
  if (endpoint && !validateSafeEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid or unsafe endpoint URL. Must be valid public HTTPS URL.', code: 'SSRF_BLOCKED' });
  }

  // Parameter validation
  if (parameters) {
    const temp = Number(parameters.temperature);
    if (!isNaN(temp) && (temp < 0 || temp > 2.0)) {
      return res.status(400).json({ error: 'Parameter temperature must be between 0.0 and 2.0' });
    }
    const maxTokens = Number(parameters.maxTokens);
    if (!isNaN(maxTokens) && (maxTokens < 100 || maxTokens > 8192)) {
      return res.status(400).json({ error: 'Parameter maxTokens must be between 100 and 8192' });
    }
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // Check duplicate platform provider
    const [dup]: any = await connection.query(
      `SELECT id FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = ? FOR UPDATE`,
      [normalizedCode]
    );
    if (dup.length > 0) {
      await connection.rollback();
      return res.status(409).json({ error: `Provider ${normalizedCode} already exists in platform master data.`, code: 'DUPLICATE_PROVIDER' });
    }

    const providerId = `AIP-PLAT-${normalizedCode}-${Date.now()}`;
    const makeDefault = Boolean(isDefault);

    if (makeDefault) {
      await connection.query(`UPDATE ai_provider_configs SET isDefault = 0 WHERE tenantId IS NULL`);
    }

    await connection.query(
      `INSERT INTO ai_provider_configs (
        id, tenantId, providerCode, displayName, modelName, endpoint,
        enabled, isDefault, sortOrder, capabilities, parameters, createdAt, updatedAt
      ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        providerId,
        normalizedCode,
        String(displayName).trim(),
        String(modelName).trim(),
        endpoint ? String(endpoint).trim() : null,
        enabled !== undefined ? (enabled ? 1 : 0) : 1,
        makeDefault ? 1 : 0,
        Number(sortOrder) || 0,
        capabilities ? JSON.stringify(capabilities) : null,
        parameters ? JSON.stringify(parameters) : null
      ]
    );

    await connection.commit();

    await logAudit(
      null,
      req.userId,
      'AI_PROVIDER_CONFIG_CREATED',
      'AIProvider',
      providerId,
      `Super Admin registered platform provider ${normalizedCode} (${displayName})`,
      req.ip,
      req.get('User-Agent'),
      'SYSTEM'
    );

    res.status(201).json({ success: true, message: 'Platform provider created successfully', id: providerId });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error creating platform AI provider:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    connection.release();
  }
});

// 3. PUT /api/master-data/ai-providers/platform/:id
aiProvidersRoutes.put('/platform/:id', async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  if (actorRole !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Access denied. Super Admin required.' });
  }

  const { id } = req.params;
  const { displayName, modelName, endpoint, enabled, isDefault, sortOrder, capabilities, parameters } = req.body || {};

  // SSRF check
  if (endpoint && !validateSafeEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid or unsafe endpoint URL. Must be valid public HTTPS URL.', code: 'SSRF_BLOCKED' });
  }

  // Parameter validation
  if (parameters) {
    const temp = Number(parameters.temperature);
    if (!isNaN(temp) && (temp < 0 || temp > 2.0)) {
      return res.status(400).json({ error: 'Parameter temperature must be between 0.0 and 2.0' });
    }
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [existing]: any = await connection.query(
      `SELECT * FROM ai_provider_configs WHERE id = ? AND tenantId IS NULL FOR UPDATE`,
      [id]
    );
    if (existing.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Platform provider not found' });
    }

    const row = existing[0];
    const newModelName = modelName !== undefined ? String(modelName).trim() : row.modelName;

    // Validate model if changed
    if (modelName !== undefined) {
      const modelValidation = validateModelSupport(row.providerCode, newModelName);
      if (!modelValidation.isValid) {
        await connection.rollback();
        return res.status(400).json({
          error: modelValidation.error || `Model '${newModelName}' tidak didukung atau telah dihentikan oleh provider.`,
          code: modelValidation.isDeprecated ? 'MODEL_DEPRECATED' : 'INVALID_MODEL',
          recommendation: modelValidation.recommendation
        });
      }
    }

    const newDefault = isDefault !== undefined ? (isDefault ? 1 : 0) : row.isDefault;

    if (newDefault === 1) {
      // Unset other defaults
      await connection.query(`UPDATE ai_provider_configs SET isDefault = 0 WHERE tenantId IS NULL AND id != ?`, [id]);
    }

    await connection.query(
      `UPDATE ai_provider_configs SET
        displayName = ?,
        modelName = ?,
        endpoint = ?,
        enabled = ?,
        isDefault = ?,
        sortOrder = ?,
        capabilities = ?,
        parameters = ?,
        updatedAt = NOW()
       WHERE id = ? AND tenantId IS NULL`,
      [
        displayName ? String(displayName).trim() : row.displayName,
        modelName ? String(modelName).trim() : row.modelName,
        endpoint !== undefined ? (endpoint ? String(endpoint).trim() : null) : row.endpoint,
        enabled !== undefined ? (enabled ? 1 : 0) : row.enabled,
        newDefault,
        sortOrder !== undefined ? Number(sortOrder) : row.sortOrder,
        capabilities !== undefined ? JSON.stringify(capabilities) : row.capabilities,
        parameters !== undefined ? JSON.stringify(parameters) : row.parameters,
        id
      ]
    );

    await connection.commit();

    await logAudit(
      null,
      req.userId,
      'AI_PROVIDER_CONFIG_UPDATED',
      'AIProvider',
      id,
      `Super Admin updated platform provider ${row.providerCode}`,
      req.ip,
      req.get('User-Agent'),
      'SYSTEM'
    );

    res.json({ success: true, message: 'Platform provider updated successfully' });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error updating platform AI provider:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    connection.release();
  }
});

// ---------------------------------------------------------------------------
// TENANT ADMIN & USER: Tenant-level Provider Query & Selection
// ---------------------------------------------------------------------------

// 4. GET /api/master-data/ai-providers/tenant
aiProvidersRoutes.get('/tenant', async (req: any, res: any) => {
  const tenantId = req.userTenantId;
  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant context required' });
  }

  try {
    // 1. Get enabled platform providers
    const [platRows]: any = await pool.query(
      `SELECT id as platformId, providerCode, displayName, modelName, isDefault as platformDefault, sortOrder, capabilities, parameters
       FROM ai_provider_configs
       WHERE tenantId IS NULL AND enabled = 1
       ORDER BY sortOrder ASC, id ASC`
    );

    // 2. Get active tenant preference if any
    const [tenantRows]: any = await pool.query(
      `SELECT id as tenantConfigId, providerCode, isDefault as tenantDefault, enabled as tenantEnabled
       FROM ai_provider_configs
       WHERE tenantId = ?`,
      [tenantId]
    );

    const tenantConfigMap = new Map<string, any>();
    for (const tr of tenantRows) {
      tenantConfigMap.set(tr.providerCode, tr);
    }

    // 3. Get tenant-specific secret keys
    const [tSecrets]: any = await pool.query(
      `SELECT providerCode, keyPrefix FROM ai_provider_secrets WHERE tenantId = ?`,
      [tenantId]
    );
    const tenantSecretMap = new Map<string, string>();
    for (const ts of tSecrets) {
      tenantSecretMap.set(ts.providerCode, ts.keyPrefix);
    }

    // 4. Get platform-level secret keys
    const [pSecrets]: any = await pool.query(
      `SELECT providerCode, keyPrefix FROM ai_provider_secrets WHERE tenantId IS NULL`
    );
    const platformSecretMap = new Map<string, string>();
    for (const ps of pSecrets) {
      platformSecretMap.set(ps.providerCode, ps.keyPrefix);
    }

    const available = platRows.map((pr: any) => {
      const tc = tenantConfigMap.get(pr.providerCode);
      const isSelected = tc ? Boolean(tc.tenantDefault && tc.tenantEnabled) : Boolean(pr.platformDefault);
      const tPrefix = tenantSecretMap.get(pr.providerCode);

      let isConfigured = false;
      let maskedKey: string | null = null;

      if (tPrefix) {
        // Tenant has their own custom key
        isConfigured = true;
        maskedKey = generateMaskedApiKey(tPrefix);
      } else if (platformSecretMap.has(pr.providerCode) || hasProviderApiKey(pr.providerCode)) {
        // Platform blueprint key is active and ready for this tenant to use
        isConfigured = true;
        maskedKey = null; // Strictly do not expose platform key prefix across tenants
      }

      const modelDef = getModelDefinition(pr.providerCode, pr.modelName);
      const isDeprecated = modelDef ? modelDef.status === 'DEPRECATED' : (pr.providerCode === 'GEMINI' && (pr.modelName.includes('1.5') || pr.modelName.includes('2.5')));
      const deprecationNotice = modelDef?.deprecationNotice || (isDeprecated ? `Model '${pr.modelName}' tidak lagi didukung oleh provider.` : null);
      const recommendedModel = modelDef?.recommendedAlternative || (isDeprecated ? getDefaultModel(pr.providerCode) : null);

      return {
        providerCode: pr.providerCode,
        displayName: pr.displayName,
        modelName: pr.modelName,
        isDefault: isSelected,
        configured: isConfigured,
        maskedApiKey: maskedKey,
        hasCustomKey: Boolean(tPrefix),
        isDeprecated,
        deprecationNotice,
        recommendedModel,
        capabilities: typeof pr.capabilities === 'string' ? JSON.parse(pr.capabilities) : (pr.capabilities || {})
      };
    });

    res.json({ success: true, tenantId, providers: available });
  } catch (err: any) {
    console.error('Error fetching tenant AI providers:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 5. PUT /api/master-data/ai-providers/tenant/select & PUT /api/master-data/ai-providers/tenant
const handleSelectTenantProvider = async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  const tenantId = req.userTenantId;

  if (!tenantId) {
    return res.status(400).json({ error: 'Tenant context required' });
  }

  // Only Tenant Admin or Super Admin can change tenant AI provider preference
  if (actorRole !== 'TENANT_ADMIN' && actorRole !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Access denied. Tenant Admin required.' });
  }

  const { providerCode } = req.body || {};
  if (!providerCode) {
    return res.status(400).json({ error: 'providerCode is required' });
  }

  const normalizedCode = String(providerCode).toUpperCase().trim();

  // Verify that this provider is active and permitted by the platform!
  const [platCheck]: any = await pool.query(
    `SELECT * FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = ? AND enabled = 1`,
    [normalizedCode]
  );
  if (platCheck.length === 0) {
    return res.status(400).json({
      error: `Provider ${normalizedCode} tidak diizinkan atau dinonaktifkan oleh platform policy.`,
      code: 'PROVIDER_DISABLED_BY_PLATFORM'
    });
  }

  const platBlueprint = platCheck[0];
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // Reset existing tenant overrides
    await connection.query(
      `UPDATE ai_provider_configs SET isDefault = 0, enabled = 0 WHERE tenantId = ?`,
      [tenantId]
    );

    // Upsert tenant override row
    const tenantConfigId = `AIP-TNT-${tenantId.substring(0, 10)}-${normalizedCode}`;
    await connection.query(
      `INSERT INTO ai_provider_configs (
        id, tenantId, providerCode, displayName, modelName, endpoint,
        enabled, isDefault, sortOrder, capabilities, parameters, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, NOW(), NOW())
      ON DUPLICATE KEY UPDATE
        enabled = 1,
        isDefault = 1,
        displayName = VALUES(displayName),
        modelName = VALUES(modelName),
        updatedAt = NOW()`,
      [
        tenantConfigId,
        tenantId,
        normalizedCode,
        platBlueprint.displayName,
        platBlueprint.modelName,
        platBlueprint.endpoint,
        platBlueprint.sortOrder,
        platBlueprint.capabilities,
        platBlueprint.parameters
      ]
    );

    await connection.commit();

    await logAudit(
      tenantId,
      req.userId,
      'AI_PROVIDER_SWITCHED',
      'AIProvider',
      tenantConfigId,
      `Tenant Admin switched active AI provider to ${normalizedCode}`,
      req.ip,
      req.get('User-Agent'),
      'TENANT'
    );

    res.json({
      success: true,
      message: `Active AI provider switched to ${normalizedCode} for tenant ${tenantId}`,
      activeProvider: normalizedCode
    });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error selecting tenant AI provider:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    connection.release();
  }
};

aiProvidersRoutes.put('/tenant/select', handleSelectTenantProvider);
aiProvidersRoutes.put('/tenant', handleSelectTenantProvider);

// ---------------------------------------------------------------------------
// 6. SECRET MANAGEMENT: Set, Replace, and Revoke API Keys (AES-256-GCM)
// ---------------------------------------------------------------------------

const handleSetOrReplaceSecret = async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  const isSuperAdmin = actorRole === 'SUPER_ADMIN';
  const isTenantAdmin = actorRole === 'TENANT_ADMIN';

  if (!isSuperAdmin && !isTenantAdmin) {
    return res.status(403).json({ error: 'Access denied. Super Admin or Tenant Admin required.' });
  }

  const { providerCode } = req.params;
  const normalizedCode = String(providerCode || '').toUpperCase().trim();
  if (!['GEMINI', 'OPENAI', 'ANTHROPIC'].includes(normalizedCode)) {
    return res.status(400).json({ error: 'Unsupported providerCode. Allowed: GEMINI, OPENAI, ANTHROPIC.' });
  }

  const targetTenantId = isSuperAdmin ? null : req.userTenantId;
  const scopeKey = targetTenantId || '__PLATFORM__';
  const scopeLabel = isSuperAdmin ? 'Platform Blueprint' : `Tenant ${targetTenantId}`;

  if (!isSuperAdmin && !targetTenantId) {
    return res.status(400).json({ error: 'Tenant context required' });
  }

  // Tolak provider disabled
  const [provCheck]: any = await pool.query(
    `SELECT enabled FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = ?`,
    [normalizedCode]
  );
  if (provCheck.length === 0 || !provCheck[0].enabled) {
    return res.status(400).json({
      error: `Provider ${normalizedCode} sedang dinonaktifkan oleh kebijakan platform.`,
      code: 'PROVIDER_DISABLED'
    });
  }

  // Rate limit check
  const rateLimitKey = `${req.userId || req.ip}:${normalizedCode}:secret`;
  if (!checkSecretRateLimit(rateLimitKey)) {
    return res.status(429).json({
      error: 'Terlalu banyak permintaan perubahan API key. Silakan tunggu 1 menit.',
      code: 'RATE_LIMIT_EXCEEDED'
    });
  }

  const rawKey = req.body?.apiKey || req.body?.api_key;
  if (!rawKey || typeof rawKey !== 'string' || rawKey.trim().length < 4) {
    return res.status(400).json({
      error: 'API key wajib berupa string minimal 4 karakter.',
      code: 'INVALID_API_KEY'
    });
  }

  const cleanKey = rawKey.trim();

  // Encrypt with AES-256-GCM
  let encryptedPayload: { ciphertext: string; prefix: string };
  try {
    encryptedPayload = encryptAiSecret(cleanKey);
  } catch (err: any) {
    return res.status(500).json({ error: 'Gagal mengenkripsi API key.' });
  }

  const secretId = `AIP-SEC-${scopeKey.substring(0, 12)}-${normalizedCode}-${Date.now()}`;
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    await connection.query(
      `INSERT INTO ai_provider_secrets (
        id, tenantId, providerCode, encryptedApiKey, keyPrefix, updatedBy, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
      ON DUPLICATE KEY UPDATE
        encryptedApiKey = VALUES(encryptedApiKey),
        keyPrefix = VALUES(keyPrefix),
        updatedBy = VALUES(updatedBy),
        updatedAt = NOW()`,
      [
        secretId,
        targetTenantId,
        normalizedCode,
        encryptedPayload.ciphertext,
        encryptedPayload.prefix,
        req.userId || null
      ]
    );

    await connection.commit();

    await logAudit(
      targetTenantId,
      req.userId,
      'AI_PROVIDER_SECRET_UPDATED',
      'AIProviderSecret',
      normalizedCode,
      `${actorRole} configured/replaced API key for ${normalizedCode} (${scopeLabel})`,
      req.ip,
      req.get('User-Agent'),
      targetTenantId ? 'TENANT' : 'SYSTEM'
    );

    return res.json({
      success: true,
      message: `API key untuk ${normalizedCode} berhasil disimpan.`,
      providerCode: normalizedCode,
      configured: true,
      maskedApiKey: generateMaskedApiKey(encryptedPayload.prefix)
    });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error saving AI provider secret:', err.message);
    return res.status(500).json({ error: 'Gagal menyimpan secret provider AI.' });
  } finally {
    connection.release();
  }
};

const handleRevokeSecret = async (req: any, res: any) => {
  const actorRole = req.userRoleCode || req.userRole;
  const isSuperAdmin = actorRole === 'SUPER_ADMIN';
  const isTenantAdmin = actorRole === 'TENANT_ADMIN';

  if (!isSuperAdmin && !isTenantAdmin) {
    return res.status(403).json({ error: 'Access denied. Super Admin or Tenant Admin required.' });
  }

  const { providerCode } = req.params;
  const normalizedCode = String(providerCode || '').toUpperCase().trim();
  if (!['GEMINI', 'OPENAI', 'ANTHROPIC'].includes(normalizedCode)) {
    return res.status(400).json({ error: 'Unsupported providerCode. Allowed: GEMINI, OPENAI, ANTHROPIC.' });
  }

  const targetTenantId = isSuperAdmin ? null : req.userTenantId;
  const scopeKey = targetTenantId || '__PLATFORM__';
  const scopeLabel = isSuperAdmin ? 'Platform Blueprint' : `Tenant ${targetTenantId}`;

  if (!isSuperAdmin && !targetTenantId) {
    return res.status(400).json({ error: 'Tenant context required' });
  }

  // Rate limit
  const rateLimitKey = `${req.userId || req.ip}:${normalizedCode}:revoke`;
  if (!checkSecretRateLimit(rateLimitKey)) {
    return res.status(429).json({
      error: 'Terlalu banyak permintaan pencabutan API key. Silakan tunggu 1 menit.',
      code: 'RATE_LIMIT_EXCEEDED'
    });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.query(
      `DELETE FROM ai_provider_secrets WHERE scopeKey = ? AND providerCode = ?`,
      [scopeKey, normalizedCode]
    );

    await connection.commit();

    await logAudit(
      targetTenantId,
      req.userId,
      'AI_PROVIDER_SECRET_REVOKED',
      'AIProviderSecret',
      normalizedCode,
      `${actorRole} revoked API key for ${normalizedCode} (${scopeLabel})`,
      req.ip,
      req.get('User-Agent'),
      targetTenantId ? 'TENANT' : 'SYSTEM'
    );

    return res.json({
      success: true,
      message: `API key untuk ${normalizedCode} berhasil dicabut.`,
      providerCode: normalizedCode,
      configured: false,
      maskedApiKey: null
    });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error revoking AI provider secret:', err.message);
    return res.status(500).json({ error: 'Gagal mencabut secret provider AI.' });
  } finally {
    connection.release();
  }
};

aiProvidersRoutes.post('/:providerCode/secret', handleSetOrReplaceSecret);
aiProvidersRoutes.put('/:providerCode/secret', handleSetOrReplaceSecret);
aiProvidersRoutes.delete('/:providerCode/secret', handleRevokeSecret);
