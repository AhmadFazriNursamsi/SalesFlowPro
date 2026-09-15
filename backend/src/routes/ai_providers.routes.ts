import { Router } from 'express';
import { pool } from '../db';
import { logAudit } from '../utils/audit';

export const aiProvidersRoutes = Router();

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

// Middleware: immediately reject any request payload containing secret fields
aiProvidersRoutes.use((req: any, res: any, next: any) => {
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

    const formatted = rows.map((r: any) => ({
      ...r,
      enabled: Boolean(r.enabled),
      isDefault: Boolean(r.isDefault),
      capabilities: typeof r.capabilities === 'string' ? JSON.parse(r.capabilities) : (r.capabilities || {}),
      parameters: typeof r.parameters === 'string' ? JSON.parse(r.parameters) : (r.parameters || {})
    }));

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

    const available = platRows.map((pr: any) => {
      const tc = tenantConfigMap.get(pr.providerCode);
      const isSelected = tc ? Boolean(tc.tenantDefault && tc.tenantEnabled) : Boolean(pr.platformDefault);
      return {
        providerCode: pr.providerCode,
        displayName: pr.displayName,
        modelName: pr.modelName,
        isDefault: isSelected,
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
