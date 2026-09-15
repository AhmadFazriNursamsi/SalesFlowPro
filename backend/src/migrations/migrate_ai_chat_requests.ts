import { pool } from '../db';

export async function migrateAiChatRequests(): Promise<void> {
  console.log('[MIGRATION] Starting migrateAiChatRequests...');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_chat_requests (
      id VARCHAR(64) PRIMARY KEY,
      tenantId VARCHAR(64) NOT NULL,
      userId VARCHAR(64) NOT NULL,
      requestId VARCHAR(128) NOT NULL,
      conversationId VARCHAR(64) NULL,
      status ENUM('IN_PROGRESS', 'COMPLETED', 'FAILED', 'TIMEOUT') NOT NULL DEFAULT 'IN_PROGRESS',
      responsePayload LONGTEXT NULL,
      errorCode VARCHAR(64) NULL,
      errorMessage VARCHAR(500) NULL,
      expiresAt DATETIME NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tenant_user_request (tenantId, userId, requestId),
      KEY idx_created_at (createdAt),
      KEY idx_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `);

  console.log('[MIGRATION] Table `ai_chat_requests` checked/created successfully.');
}
