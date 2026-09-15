import { pool } from '../db';

/**
 * Migration: AI Provider Master Data & Chatbot Tables
 * 
 * Note on MariaDB/MySQL DDL Semantics:
 * In MySQL and MariaDB, DDL statements (CREATE TABLE, ALTER TABLE) trigger an implicit commit.
 * DDL operations cannot be rolled back via BEGIN / ROLLBACK.
 * 
 * To ensure complete idempotency:
 * 1. We inspect `information_schema.TABLES` before creating tables.
 * 2. Generated column `scopeKey` (COALESCE(tenantId, '__PLATFORM__')) with UNIQUE(scopeKey, providerCode)
 *    strictly enforces that platform rows (tenantId IS NULL) and tenant rows cannot have duplicate providerCodes.
 * 3. Seed blueprint platform providers (GEMINI, OPENAI, ANTHROPIC) with zero credentials/API keys.
 * 4. Safe to execute repeatedly without duplicating rows or wiping existing data.
 */

export async function migrateAiProviderMasterData() {
  console.log('[MIGRATION] Starting migrateAiProviderMasterData...');
  const connection = await pool.getConnection();

  try {
    // 1. Check existing tables
    const [existingTables]: any = await connection.query(`
      SELECT TABLE_NAME 
      FROM information_schema.TABLES 
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (
        'ai_provider_configs',
        'ai_conversations',
        'ai_messages',
        'ai_action_previews',
        'ai_usage_logs'
      )
    `);

    const tableSet = new Set(existingTables.map((t: any) => t.TABLE_NAME.toLowerCase()));

    // 2. Table: ai_provider_configs
    if (!tableSet.has('ai_provider_configs')) {
      console.log('[MIGRATION] Creating table `ai_provider_configs`...');
      await connection.query(`
        CREATE TABLE ai_provider_configs (
          id VARCHAR(64) PRIMARY KEY,
          tenantId VARCHAR(64) NULL,
          scopeKey VARCHAR(64) GENERATED ALWAYS AS (COALESCE(tenantId, '__PLATFORM__')) STORED,
          providerCode VARCHAR(32) NOT NULL,
          displayName VARCHAR(100) NOT NULL,
          modelName VARCHAR(100) NOT NULL,
          endpoint VARCHAR(255) NULL,
          enabled BOOLEAN NOT NULL DEFAULT 1,
          isDefault BOOLEAN NOT NULL DEFAULT 0,
          sortOrder INT NOT NULL DEFAULT 0,
          capabilities LONGTEXT NULL,
          parameters LONGTEXT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY uq_scope_provider (scopeKey, providerCode),
          INDEX idx_ai_provider_lookup (tenantId, enabled, isDefault)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_provider_configs` created.');
    } else {
      console.log('[MIGRATION] Table `ai_provider_configs` already exists.');
    }

    // 3. Table: ai_conversations
    if (!tableSet.has('ai_conversations')) {
      console.log('[MIGRATION] Creating table `ai_conversations`...');
      await connection.query(`
        CREATE TABLE ai_conversations (
          id VARCHAR(64) PRIMARY KEY,
          tenantId VARCHAR(64) NOT NULL,
          userId VARCHAR(64) NOT NULL,
          title VARCHAR(255) NOT NULL DEFAULT 'Percakapan Baru',
          entityType VARCHAR(50) NULL,
          entityId VARCHAR(64) NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_ai_conv_tenant_user (tenantId, userId),
          INDEX idx_ai_conv_updated (updatedAt)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_conversations` created.');
    } else {
      console.log('[MIGRATION] Table `ai_conversations` already exists.');
    }

    // 4. Table: ai_action_previews
    if (!tableSet.has('ai_action_previews')) {
      console.log('[MIGRATION] Creating table `ai_action_previews`...');
      await connection.query(`
        CREATE TABLE ai_action_previews (
          id VARCHAR(64) PRIMARY KEY,
          conversationId VARCHAR(64) NOT NULL,
          tenantId VARCHAR(64) NOT NULL,
          userId VARCHAR(64) NOT NULL,
          actionType VARCHAR(50) NOT NULL,
          payload LONGTEXT NOT NULL,
          status ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED') NOT NULL DEFAULT 'PENDING',
          executedAt DATETIME NULL,
          resultRecordId VARCHAR(64) NULL,
          expiresAt DATETIME NOT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_ai_act_conv (conversationId),
          INDEX idx_ai_act_tenant_status (tenantId, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_action_previews` created.');
    } else {
      console.log('[MIGRATION] Table `ai_action_previews` already exists.');
    }

    // 5. Table: ai_messages
    if (!tableSet.has('ai_messages')) {
      console.log('[MIGRATION] Creating table `ai_messages`...');
      await connection.query(`
        CREATE TABLE ai_messages (
          id VARCHAR(64) PRIMARY KEY,
          conversationId VARCHAR(64) NOT NULL,
          tenantId VARCHAR(64) NOT NULL,
          sender ENUM('user', 'assistant', 'system') NOT NULL,
          content MEDIUMTEXT NOT NULL,
          actionPreviewId VARCHAR(64) NULL,
          tokensUsed INT NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_ai_msg_conv (conversationId),
          INDEX idx_ai_msg_tenant (tenantId)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_messages` created.');
    } else {
      console.log('[MIGRATION] Table `ai_messages` already exists.');
    }

    // 6. Table: ai_usage_logs
    if (!tableSet.has('ai_usage_logs')) {
      console.log('[MIGRATION] Creating table `ai_usage_logs`...');
      await connection.query(`
        CREATE TABLE ai_usage_logs (
          id VARCHAR(64) PRIMARY KEY,
          tenantId VARCHAR(64) NOT NULL,
          userId VARCHAR(64) NOT NULL,
          providerCode VARCHAR(32) NOT NULL,
          modelName VARCHAR(100) NOT NULL,
          promptTokens INT DEFAULT 0,
          completionTokens INT DEFAULT 0,
          totalTokens INT DEFAULT 0,
          latencyMs INT DEFAULT 0,
          status VARCHAR(20) NOT NULL,
          errorMessage VARCHAR(255) NULL,
          createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_ai_usage_tenant (tenantId, createdAt)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      console.log('[MIGRATION] Table `ai_usage_logs` created.');
    } else {
      console.log('[MIGRATION] Table `ai_usage_logs` already exists.');
    }

    // 7. Seed Platform Blueprint AI Providers (idempotent INSERT / ON DUPLICATE KEY UPDATE)
    const platformProviders = [
      {
        id: 'AIP-PLAT-GEMINI',
        providerCode: 'GEMINI',
        displayName: 'Google Gemini 3.6 Flash',
        modelName: 'gemini-3.6-flash',
        endpoint: 'https://generativelanguage.googleapis.com',
        enabled: 1,
        isDefault: 1,
        sortOrder: 1,
        capabilities: JSON.stringify({ toolCalling: true, streaming: true, contextWindow: 1000000 }),
        parameters: JSON.stringify({ temperature: 0.2, maxTokens: 2048, timeoutMs: 20000 })
      },
      {
        id: 'AIP-PLAT-OPENAI',
        providerCode: 'OPENAI',
        displayName: 'OpenAI GPT-4o-mini',
        modelName: 'gpt-4o-mini',
        endpoint: 'https://api.openai.com/v1',
        enabled: 1,
        isDefault: 0,
        sortOrder: 2,
        capabilities: JSON.stringify({ toolCalling: true, streaming: true, contextWindow: 128000 }),
        parameters: JSON.stringify({ temperature: 0.2, maxTokens: 2048, timeoutMs: 20000 })
      },
      {
        id: 'AIP-PLAT-ANTHROPIC',
        providerCode: 'ANTHROPIC',
        displayName: 'Anthropic Claude 3.5 Sonnet',
        modelName: 'claude-3-5-sonnet-20241022',
        endpoint: 'https://api.anthropic.com/v1',
        enabled: 1,
        isDefault: 0,
        sortOrder: 3,
        capabilities: JSON.stringify({ toolCalling: true, streaming: true, contextWindow: 200000 }),
        parameters: JSON.stringify({ temperature: 0.2, maxTokens: 2048, timeoutMs: 20000 })
      }
    ];

    for (const prov of platformProviders) {
      await connection.query(`
        INSERT INTO ai_provider_configs (
          id, tenantId, providerCode, displayName, modelName, endpoint,
          enabled, isDefault, sortOrder, capabilities, parameters, createdAt, updatedAt
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
        ON DUPLICATE KEY UPDATE
          displayName = VALUES(displayName),
          modelName = VALUES(modelName),
          endpoint = VALUES(endpoint),
          capabilities = VALUES(capabilities),
          parameters = VALUES(parameters)
      `, [
        prov.id,
        prov.providerCode,
        prov.displayName,
        prov.modelName,
        prov.endpoint,
        prov.enabled,
        prov.isDefault,
        prov.sortOrder,
        prov.capabilities,
        prov.parameters
      ]);
    }
    console.log('[MIGRATION] Seeded platform blueprint AI providers successfully.');

    return { success: true, message: 'migrateAiProviderMasterData executed successfully.' };
  } catch (err) {
    console.error('[MIGRATION] Failed to execute migrateAiProviderMasterData:', err);
    throw err;
  } finally {
    connection.release();
  }
}
