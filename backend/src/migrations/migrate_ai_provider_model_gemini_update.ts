import { pool } from '../db';

/**
 * Migration: Update deprecated Gemini model references to gemini-3.6-flash
 * 
 * Idempotently updates ai_provider_configs where providerCode is GEMINI
 * and modelName points to deprecated versions (e.g. gemini-1.5-flash, gemini-2.5-flash).
 */
export async function migrateAiProviderModelGeminiUpdate() {
  console.log('[MIGRATION] Starting migrateAiProviderModelGeminiUpdate...');
  const connection = await pool.getConnection();

  try {
    // 1. Update Platform Default Gemini config
    const [platResult]: any = await connection.query(`
      UPDATE ai_provider_configs
      SET displayName = 'Google Gemini 3.6 Flash',
          modelName = 'gemini-3.6-flash',
          updatedAt = NOW()
      WHERE providerCode = 'GEMINI'
        AND tenantId IS NULL
        AND (modelName LIKE 'gemini-1.5%' OR modelName LIKE 'gemini-2.5%' OR modelName = 'gemini-1.5-flash')
    `);

    console.log(`[MIGRATION] Platform Gemini configs updated: ${platResult.affectedRows}`);

    // 2. Update Tenant overrides using deprecated Gemini models
    const [tenantResult]: any = await connection.query(`
      UPDATE ai_provider_configs
      SET displayName = 'Google Gemini 3.6 Flash',
          modelName = 'gemini-3.6-flash',
          updatedAt = NOW()
      WHERE providerCode = 'GEMINI'
        AND tenantId IS NOT NULL
        AND (modelName LIKE 'gemini-1.5%' OR modelName LIKE 'gemini-2.5%' OR modelName = 'gemini-1.5-flash')
    `);

    console.log(`[MIGRATION] Tenant Gemini configs updated: ${tenantResult.affectedRows}`);

    // 3. Verify current active Gemini configuration
    const [rows]: any = await connection.query(`
      SELECT id, tenantId, providerCode, displayName, modelName, enabled, isDefault
      FROM ai_provider_configs
      WHERE providerCode = 'GEMINI'
    `);

    console.log(`[MIGRATION] Active Gemini configs:`, rows);

    return {
      success: true,
      message: 'migrateAiProviderModelGeminiUpdate completed successfully.',
      affectedPlatform: platResult.affectedRows,
      affectedTenants: tenantResult.affectedRows
    };
  } catch (err: any) {
    console.error('[MIGRATION ERROR] migrateAiProviderModelGeminiUpdate failed:', err.message);
    throw err;
  } finally {
    connection.release();
  }
}

// Allow direct execution from CLI
if (require.main === module) {
  migrateAiProviderModelGeminiUpdate()
    .then((res) => {
      console.log('Migration result:', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}