import { pool } from '../db';

/**
 * Migration: AI Provider Secrets Table
 * 
 * Stores encrypted API keys (AES-256-GCM: iv:authTag:encrypted) and 4-character prefix for AI providers.
 * Plaintext API keys and encryption keys are NEVER stored here.
 * Scope is enforced via generated column `scopeKey` (COALESCE(tenantId, '__PLATFORM__'))
 * with UNIQUE KEY (scopeKey, providerCode) to prevent duplicate secrets per scope.
 */
export async function migrateAiProviderSecrets() {
  console.log('[MIGRATION] Starting migrateAiProviderSecrets...');
  const connection = await pool.getConnection();

  try {
    const [existingTables]: any = await connection.query(`
      SELECT TABLE_NAME 
      FROM information_schema.TABLES 
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_provider_secrets'
    `);

    if (existingTables.length === 0) {
      console.log('[MIGRATION] Creating table `ai_provider_secrets`...');
      await connection.query(`
        CREATE TABLE ai_provider_secrets (
          id VARCHAR(64) PRIMARY KEY,
          tenantId VARCHAR(64) NULL,
          scopeKey VARCHAR(64) GENERATED ALWAYS AS (COALESCE(tenantId, '__PLATFORM__')) STORED,
          providerCode VARCHAR(32) NOT NULL,
          encryptedApiKey TEXT NOT NULL,
          keyPrefix VARCHAR(10) NOT NULL,
          updatedBy VARCHAR(64) NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_secret_scope_provider (scopeKey, providerCode),
          INDEX idx_secret_tenant_provider (tenantId, providerCode)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_provider_secrets` created successfully.');
    } else {
      console.log('[MIGRATION] Table `ai_provider_secrets` already exists.');
    }

    return { success: true, message: 'migrateAiProviderSecrets executed successfully.' };
  } catch (err) {
    console.error('[MIGRATION] Failed to execute migrateAiProviderSecrets:', err);
    throw err;
  } finally {
    connection.release();
  }
}
