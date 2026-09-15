import { Router } from 'express';
import { pool } from '../db';
import { AIGatewayService } from '../services/ai/aiGateway.service';
import { AIExecutionContext, AIMessage, AIProviderError } from '../services/ai/types';
import { logAudit } from '../utils/audit';
import { RequestTracer } from '../utils/requestTracer';
import { ChatRateLimiter } from '../services/ai/chatRateLimiter';
import { migrateAiChatRequests } from '../migrations/migrate_ai_chat_requests';

export const chatRoutes = Router();

// Ensure idempotency table exists
migrateAiChatRequests().catch(err => {
  console.error('[Chat Routes] Error running migrateAiChatRequests:', err.message);
});

// ---------------------------------------------------------------------------
// 1. POST /api/chat/messages - Send message to AI Assistant
// ---------------------------------------------------------------------------
chatRoutes.post('/messages', async (req: any, res: any) => {
  const tracer = new RequestTracer('req');

  const rawRequestId = req.body?.requestId || req.headers['x-request-id'] || req.headers['x-idempotency-key'];
  const requestId = typeof rawRequestId === 'string' && rawRequestId.trim().length > 0
    ? rawRequestId.trim().substring(0, 128)
    : tracer.correlationId;

  res.setHeader('X-Request-Id', requestId);

  let clientClosed = false;
  req.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const userId = req.userId;
  const tenantId = req.userTenantId;
  const userRole = req.userRoleCode || req.userRole || 'SALES_REP';
  const userDataScope = req.userDataScope || 'OWN';

  if (!userId || !tenantId) {
    res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
    return res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      message: 'Unauthorized: Missing user or tenant context',
      error: 'Unauthorized: Missing user or tenant context',
      correlationId: tracer.correlationId
    });
  }

  const { message, conversationId, activeContext } = req.body || {};

  if (!message || typeof message !== 'string' || !message.trim()) {
    res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
    return res.status(400).json({
      success: false,
      code: 'INVALID_REQUEST',
      message: 'Pesan tidak boleh kosong',
      error: 'Pesan tidak boleh kosong',
      correlationId: tracer.correlationId
    });
  }

  if (message.length > 4000) {
    res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
    return res.status(400).json({
      success: false,
      code: 'INVALID_REQUEST',
      message: 'Pesan terlalu panjang (maksimal 4000 karakter).',
      error: 'Pesan terlalu panjang (maksimal 4000 karakter).',
      correlationId: tracer.correlationId
    });
  }

  const connection = await pool.getConnection();

  try {
    tracer.mark('idempotency_lookup');

    // 1. Idempotency check on ai_chat_requests (tenantId, userId, requestId)
    const [existingReqRows]: any = await connection.query(
      `SELECT id, status, responsePayload, errorCode, errorMessage, createdAt
       FROM ai_chat_requests
       WHERE tenantId = ? AND userId = ? AND requestId = ? FOR UPDATE`,
      [tenantId, userId, requestId]
    );

    if (existingReqRows.length > 0) {
      const existingReq = existingReqRows[0];

      // A. If COMPLETED: return cached replay response immediately (zero LLM token usage, zero rate limit penalty)
      if (existingReq.status === 'COMPLETED' && existingReq.responsePayload) {
        connection.release();
        tracer.mark('idempotent_replay', 'SUCCESS');
        res.setHeader('X-Idempotent-Replay', 'true');
        res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
        let cachedJson: any;
        try {
          cachedJson = JSON.parse(existingReq.responsePayload);
        } catch {
          cachedJson = { reply: existingReq.responsePayload };
        }
        return res.json({
          ...cachedJson,
          idempotentReplay: true,
          correlationId: tracer.correlationId,
          requestId
        });
      }

      // B. If IN_PROGRESS: check if still active or stale (> 60s)
      if (existingReq.status === 'IN_PROGRESS') {
        const ageMs = Date.now() - new Date(existingReq.createdAt).getTime();
        if (ageMs < 60000) {
          connection.release();
          tracer.mark('request_in_progress_conflict', 'FAILED');
          res.setHeader('Retry-After', '5');
          res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
          return res.status(409).json({
            success: false,
            code: 'REQUEST_IN_PROGRESS',
            message: 'Permintaan chat ini sedang diproses. Harap tunggu sebentar.',
            error: 'Permintaan chat ini sedang diproses. Harap tunggu sebentar.',
            retryAfterSeconds: 5,
            correlationId: tracer.correlationId,
            requestId
          });
        }
        // Stale IN_PROGRESS (> 60s): allow recovery by resetting to IN_PROGRESS
        await connection.query(
          `UPDATE ai_chat_requests SET status = 'IN_PROGRESS', updatedAt = NOW() WHERE id = ?`,
          [existingReq.id]
        );
      } else {
        // FAILED or TIMEOUT: user explicitly retrying, reset to IN_PROGRESS
        await connection.query(
          `UPDATE ai_chat_requests SET status = 'IN_PROGRESS', errorCode = NULL, errorMessage = NULL, updatedAt = NOW() WHERE id = ?`,
          [existingReq.id]
        );
      }
    } else {
      // Record new request row
      await connection.query(
        `INSERT INTO ai_chat_requests (id, tenantId, userId, requestId, status, createdAt, updatedAt)
         VALUES (UUID(), ?, ?, ?, 'IN_PROGRESS', NOW(), NOW())`,
        [tenantId, userId, requestId]
      );
    }

    tracer.mark('rate_limit_decision');

    // 2. Proxy-Aware Multi-Tier Rate Limiting (User, Tenant, IP)
    const rateCheck = ChatRateLimiter.check(tenantId, userId, req);
    res.setHeader('X-RateLimit-Limit', String(rateCheck.limit));
    res.setHeader('X-RateLimit-Remaining', String(rateCheck.remaining));
    res.setHeader('X-RateLimit-Reset', String(rateCheck.resetEpochSeconds));

    if (!rateCheck.allowed) {
      await connection.query(
        `UPDATE ai_chat_requests SET status = 'FAILED', errorCode = 'CHAT_RATE_LIMITED', errorMessage = ?, updatedAt = NOW()
         WHERE tenantId = ? AND userId = ? AND requestId = ?`,
        [rateCheck.message, tenantId, userId, requestId]
      );
      connection.release();

      tracer.mark('rate_limited', 'FAILED');
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
      return res.status(429).json({
        success: false,
        code: 'CHAT_RATE_LIMITED',
        message: rateCheck.message,
        error: rateCheck.message,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
        correlationId: tracer.correlationId,
        requestId
      });
    }

    let resolvedConvId = conversationId;

    // Resolve or create conversation
    if (resolvedConvId) {
      const [convRows]: any = await connection.query(
        'SELECT id, tenantId, userId FROM ai_conversations WHERE id = ?',
        [resolvedConvId]
      );
      if (convRows.length === 0) {
        resolvedConvId = null; // Create new if invalid
      } else if (convRows[0].tenantId !== tenantId || convRows[0].userId !== userId) {
        connection.release();
        res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
        return res.status(403).json({
          success: false,
          code: 'CROSS_TENANT_ACCESS_DENIED',
          message: 'Access denied: Conversation belongs to another user or tenant',
          error: 'Access denied: Conversation belongs to another user or tenant',
          correlationId: tracer.correlationId,
          requestId
        });
      }
    }

    if (!resolvedConvId) {
      resolvedConvId = `AIC-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const title = message.trim().substring(0, 40) + (message.length > 40 ? '...' : '');
      await connection.query(
        `INSERT INTO ai_conversations (id, tenantId, userId, title, entityType, entityId, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          resolvedConvId,
          tenantId,
          userId,
          title,
          activeContext?.entityType || null,
          activeContext?.entityId || null
        ]
      );
    } else {
      await connection.query(
        `UPDATE ai_conversations SET updatedAt = NOW() WHERE id = ?`,
        [resolvedConvId]
      );
    }

    // Save user message
    const userMsgId = `MSG-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    await connection.query(
      `INSERT INTO ai_messages (id, conversationId, tenantId, sender, content, createdAt)
       VALUES (?, ?, ?, 'user', ?, NOW())`,
      [userMsgId, resolvedConvId, tenantId, message.trim()]
    );

    // Fetch conversation history for sliding context window (last 10 messages)
    const [recentMsgs]: any = await connection.query(
      `SELECT sender, content, actionPreviewId
       FROM ai_messages
       WHERE conversationId = ?
       ORDER BY createdAt ASC LIMIT 10`,
      [resolvedConvId]
    );

    const history: AIMessage[] = recentMsgs.map((m: any) => ({
      role: m.sender === 'user' ? 'user' : 'assistant',
      content: m.content
    }));

    const execContext: AIExecutionContext = {
      userId,
      tenantId,
      userRole,
      userDataScope,
      isPlatformUser: req.isPlatformUser
    };

    if (clientClosed) {
      tracer.mark('client_aborted_early', 'SKIPPED');
      return;
    }

    // Execute via AI Gateway with latency tracer
    const gatewayResult = await AIGatewayService.processChat(execContext, history, activeContext, tracer);

    if (clientClosed) {
      tracer.mark('client_aborted_after_gateway', 'SKIPPED');
      return;
    }

    let actionPreviewRecord: any = null;

    // If an action preview was generated, insert it into ai_action_previews
    if (gatewayResult.actionPreview && gatewayResult.actionPreview.isActionPreview && gatewayResult.actionPreview.actionPayload) {
      const actPreviewId = `AAP-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      await connection.query(
        `INSERT INTO ai_action_previews (
          id, conversationId, tenantId, userId, actionType, payload, status, expiresAt, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', DATE_ADD(NOW(), INTERVAL 2 HOUR), NOW())`,
        [
          actPreviewId,
          resolvedConvId,
          tenantId,
          userId,
          gatewayResult.actionPreview.actionType,
          JSON.stringify(gatewayResult.actionPreview.actionPayload)
        ]
      );

      actionPreviewRecord = {
        id: actPreviewId,
        actionType: gatewayResult.actionPreview.actionType,
        payload: gatewayResult.actionPreview.actionPayload,
        status: 'PENDING'
      };
    }

    // Save assistant message
    const assistantMsgId = `MSG-${Date.now() + 1}-${Math.random().toString(36).substring(2, 7)}`;
    await connection.query(
      `INSERT INTO ai_messages (id, conversationId, tenantId, sender, content, actionPreviewId, tokensUsed, createdAt)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, NOW())`,
      [
        assistantMsgId,
        resolvedConvId,
        tenantId,
        gatewayResult.reply,
        actionPreviewRecord ? actionPreviewRecord.id : null,
        gatewayResult.tokensUsed.totalTokens
      ]
    );

    const successResponse = {
      success: true,
      conversationId: resolvedConvId,
      messageId: assistantMsgId,
      reply: gatewayResult.reply,
      actionPreview: actionPreviewRecord,
      providerCode: gatewayResult.providerCode,
      modelName: gatewayResult.modelName,
      tokensUsed: gatewayResult.tokensUsed,
      correlationId: tracer.correlationId,
      requestId
    };

    // Update idempotency record to COMPLETED
    await connection.query(
      `UPDATE ai_chat_requests 
       SET status = 'COMPLETED', conversationId = ?, responsePayload = ?, updatedAt = NOW()
       WHERE tenantId = ? AND userId = ? AND requestId = ?`,
      [resolvedConvId, JSON.stringify(successResponse), tenantId, userId, requestId]
    );

    tracer.mark('egress', 'SUCCESS');
    res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);

    res.json(successResponse);
  } catch (err: any) {
    tracer.mark('error_handler', 'FAILED', { code: err.code || 'CHAT_PROCESSING_FAILED' });
    tracer.logSummary('error');
    // Normalize upstream errors without explicit provider code
    if (!err.code) {
      const errMsg = String(err.message || '');
      const errStatus = err.status || err.statusCode;
      if (errStatus === 429 || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('Quota exceeded')) {
        const isQuota = errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('per day') || errMsg.toLowerCase().includes('credit');
        err.code = isQuota ? 'PROVIDER_QUOTA_EXCEEDED' : 'PROVIDER_RATE_LIMITED';
      }
    }

    let statusCode = 500;
    let errCode = err.code || 'CHAT_PROCESSING_FAILED';
    let userMessage = 'Gagal memproses pesan AI. Silakan coba sesaat lagi.';
    let retryAfterSeconds = 0;

    if (err instanceof AIProviderError || (err.code && String(err.code).startsWith('PROVIDER_')) || err.code === 'CRM_TOOL_TIMEOUT' || err.code === 'CHAT_RATE_LIMITED') {
      if (err.code === 'PROVIDER_TIMEOUT' || err.code === 'CRM_TOOL_TIMEOUT' || err.code === 'CHAT_REQUEST_TIMEOUT') {
        statusCode = 504;
        errCode = err.code === 'CRM_TOOL_TIMEOUT' ? 'CRM_TOOL_TIMEOUT' : 'PROVIDER_TIMEOUT';
        userMessage = 'Layanan AI tidak merespons dalam batas waktu. Silakan coba lagi.';
      } else if (err.code === 'PROVIDER_MODEL_NOT_FOUND') {
        statusCode = 404;
        userMessage = err.message || 'Model AI tidak ditemukan pada provider.';
      } else if (err.code === 'PROVIDER_INVALID_KEY') {
        statusCode = 401;
        userMessage = 'Kredensial atau API key provider AI tidak valid.';
      } else if (err.code === 'PROVIDER_RATE_LIMITED') {
        statusCode = 429;
        retryAfterSeconds = 30;
        userMessage = 'Batas frekuensi permintaan ke provider AI terlampaui. Silakan tunggu sebentar.';
      } else if (err.code === 'PROVIDER_QUOTA_EXCEEDED') {
        statusCode = 429;
        retryAfterSeconds = 3600;
        userMessage = 'Batas kuota layanan AI telah habis untuk periode ini. Hubungi administrator sistem.';
      } else if (err.code === 'CHAT_RATE_LIMITED') {
        statusCode = 429;
        retryAfterSeconds = err.retryAfterSeconds || 30;
        userMessage = err.message || 'Terlalu banyak permintaan chat. Silakan tunggu sebentar sebelum mencoba lagi.';
      } else if (err.code === 'PROVIDER_UNAVAILABLE') {
        statusCode = 503;
        userMessage = 'Layanan AI saat ini sedang tidak tersedia atau mengalami gangguan.';
      } else if (err.code === 'PROVIDER_NOT_CONFIGURED') {
        statusCode = 400;
        userMessage = 'Layanan AI belum dikonfigurasi oleh administrator sistem.';
      } else {
        statusCode = err.statusCode || 500;
        userMessage = err.message || userMessage;
      }
    }

    // Record failure in idempotency table
    const isTimeout = err.code === 'PROVIDER_TIMEOUT' || err.code === 'CRM_TOOL_TIMEOUT' || err.code === 'CHAT_REQUEST_TIMEOUT';
    const finalStatus = isTimeout ? 'TIMEOUT' : 'FAILED';
    await connection.query(
      `UPDATE ai_chat_requests 
       SET status = ?, errorCode = ?, errorMessage = ?, updatedAt = NOW()
       WHERE tenantId = ? AND userId = ? AND requestId = ?`,
      [finalStatus, errCode, userMessage.substring(0, 500), tenantId, userId, requestId]
    ).catch(() => {});

    if (statusCode === 429 && retryAfterSeconds > 0) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
    }

    res.setHeader('X-Response-Time', `${tracer.getTotalDurationMs()}ms`);
    return res.status(statusCode).json({
      success: false,
      code: errCode,
      message: userMessage,
      error: userMessage,
      retryAfterSeconds: retryAfterSeconds > 0 ? retryAfterSeconds : undefined,
      correlationId: tracer.correlationId,
      requestId
    });
  } finally {
    connection.release();
  }
});

// ---------------------------------------------------------------------------
// 2. GET /api/chat/conversations - List conversations
// ---------------------------------------------------------------------------
chatRoutes.get('/conversations', async (req: any, res: any) => {
  const userId = req.userId;
  const tenantId = req.userTenantId;

  try {
    const [rows]: any = await pool.query(
      `SELECT c.id, c.title, c.entityType, c.entityId, c.createdAt, c.updatedAt,
              (SELECT content FROM ai_messages WHERE conversationId = c.id ORDER BY createdAt DESC LIMIT 1) as lastMessage
       FROM ai_conversations c
       WHERE c.tenantId = ? AND c.userId = ?
       ORDER BY c.updatedAt DESC LIMIT 30`,
      [tenantId, userId]
    );

    res.json({ success: true, conversations: rows });
  } catch (err: any) {
    console.error('Error listing conversations:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ---------------------------------------------------------------------------
// 3. GET /api/chat/conversations/:id - Get conversation detail & messages
// ---------------------------------------------------------------------------
chatRoutes.get('/conversations/:id', async (req: any, res: any) => {
  const { id } = req.params;
  const userId = req.userId;
  const tenantId = req.userTenantId;

  try {
    const [convRows]: any = await pool.query(
      `SELECT * FROM ai_conversations WHERE id = ?`,
      [id]
    );

    if (convRows.length === 0) {
      return res.status(404).json({ error: 'Percakapan tidak ditemukan', code: 'CONVERSATION_NOT_FOUND' });
    }

    const conv = convRows[0];
    if (conv.tenantId !== tenantId || (conv.userId !== userId && req.userRole !== 'SUPER_ADMIN')) {
      return res.status(403).json({ error: 'Akses ditolak: Percakapan milik akun atau tenant lain.', code: 'CROSS_TENANT_ACCESS_DENIED' });
    }

    const [messages]: any = await pool.query(
      `SELECT m.id, m.sender, m.content, m.actionPreviewId, m.tokensUsed, m.createdAt,
              p.actionType, p.payload as actionPayload, p.status as actionStatus, p.resultRecordId
       FROM ai_messages m
       LEFT JOIN ai_action_previews p ON p.id = m.actionPreviewId
       WHERE m.conversationId = ?
       ORDER BY m.createdAt ASC`,
      [id]
    );

    const formattedMessages = messages.map((m: any) => ({
      id: m.id,
      sender: m.sender,
      content: m.content,
      createdAt: m.createdAt,
      actionPreview: m.actionPreviewId ? {
        id: m.actionPreviewId,
        actionType: m.actionType,
        payload: typeof m.actionPayload === 'string' ? JSON.parse(m.actionPayload) : m.actionPayload,
        status: m.actionStatus,
        resultRecordId: m.resultRecordId
      } : null
    }));

    res.json({
      success: true,
      conversation: {
        id: conv.id,
        title: conv.title,
        entityType: conv.entityType,
        entityId: conv.entityId,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messages: formattedMessages
      }
    });
  } catch (err: any) {
    console.error('Error fetching conversation detail:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ---------------------------------------------------------------------------
// 4. DELETE /api/chat/conversations/:id - Delete conversation
// ---------------------------------------------------------------------------
chatRoutes.delete('/conversations/:id', async (req: any, res: any) => {
  const { id } = req.params;
  const userId = req.userId;
  const tenantId = req.userTenantId;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [convRows]: any = await connection.query(
      'SELECT tenantId, userId FROM ai_conversations WHERE id = ? FOR UPDATE',
      [id]
    );

    if (convRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Percakapan tidak ditemukan' });
    }

    if (convRows[0].tenantId !== tenantId || (convRows[0].userId !== userId && req.userRole !== 'SUPER_ADMIN')) {
      await connection.rollback();
      return res.status(403).json({ error: 'Akses ditolak' });
    }

    await connection.query('DELETE FROM ai_messages WHERE conversationId = ?', [id]);
    await connection.query('DELETE FROM ai_action_previews WHERE conversationId = ?', [id]);
    await connection.query('DELETE FROM ai_conversations WHERE id = ?', [id]);

    await connection.commit();
    res.json({ success: true, message: 'Percakapan berhasil dihapus' });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error deleting conversation:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    connection.release();
  }
});

// ---------------------------------------------------------------------------
// 5. POST /api/chat/actions/confirm - Two-phase mutation confirmation execution
// ---------------------------------------------------------------------------
chatRoutes.post('/actions/confirm', async (req: any, res: any) => {
  const userId = req.userId;
  const tenantId = req.userTenantId;
  const { actionPreviewId } = req.body || {};

  if (!actionPreviewId) {
    return res.status(400).json({ error: 'actionPreviewId is required' });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [previewRows]: any = await connection.query(
      'SELECT * FROM ai_action_previews WHERE id = ? FOR UPDATE',
      [actionPreviewId]
    );

    if (previewRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Action Preview tidak ditemukan', code: 'ACTION_NOT_FOUND' });
    }

    const preview = previewRows[0];

    // Ownership & Tenant validation
    if (preview.tenantId !== tenantId || preview.userId !== userId) {
      await connection.rollback();
      return res.status(403).json({ error: 'Akses ditolak: Action Preview milik akun atau tenant lain.', code: 'FORBIDDEN' });
    }

    // Status check
    if (preview.status !== 'PENDING') {
      await connection.rollback();
      return res.status(400).json({
        error: `Action Preview tidak dapat dieksekusi karena berstatus ${preview.status}`,
        code: 'ACTION_ALREADY_RESOLVED'
      });
    }

    // Check expiry
    if (new Date(preview.expiresAt) < new Date()) {
      await connection.query('UPDATE ai_action_previews SET status = "EXPIRED" WHERE id = ?', [actionPreviewId]);
      await connection.commit();
      return res.status(400).json({ error: 'Action Preview telah kedaluwarsa.', code: 'ACTION_EXPIRED' });
    }

    const payload = typeof preview.payload === 'string' ? JSON.parse(preview.payload) : preview.payload;
    let newRecordId: string = '';

    // Execute authorized CRM mutation transaction
    if (preview.actionType === 'CREATE_FOLLOW_UP') {
      const { customerId, title, followUpDate, notes, priority } = payload;
      
      // Verify customer exists in tenant
      const [cCheck]: any = await connection.query(
        'SELECT id, name FROM customers WHERE id = ? AND tenantId = ?',
        [customerId, tenantId]
      );
      if (cCheck.length === 0) {
        await connection.rollback();
        return res.status(400).json({ error: 'Customer tidak valid atau tidak ditemukan dalam tenant Anda.' });
      }

      newRecordId = `FU-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      await connection.query(
        `INSERT INTO follow_ups (
          id, tenantId, customerId, title, followUpDate, priorityId, notes, status, picId, createdById, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, NOW(), NOW())`,
        [
          newRecordId,
          tenantId,
          customerId,
          title || 'Follow-up via AI Assistant',
          followUpDate,
          priority || 'MEDIUM',
          notes || null,
          userId,
          userId
        ]
      );

      // Create activity record
      await connection.query(
        `INSERT INTO activities (
          id, tenantId, customerId, userId, typeId, subject, description, occurredAt, entityType, entityId
        ) VALUES (?, ?, ?, ?, 'AI_ACTION', ?, ?, NOW(), 'FOLLOW_UP', ?)`,
        [
          `ACT-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          customerId,
          userId,
          `Follow-up dijadwalkan via AI Assistant: ${title}`,
          notes || 'Dibuat dan dikonfirmasi melalui AI Assistant',
          newRecordId
        ]
      );

      await logAudit(
        tenantId,
        userId,
        'AI_ACTION_EXECUTED',
        'FollowUp',
        newRecordId,
        `User confirmed AI action: Create Follow-up for customer ${customerId}`,
        req.ip,
        req.get('User-Agent'),
        'USER'
      );
    } else if (preview.actionType === 'CREATE_TASK') {
      const { title, description, dueDate, priority, customerId } = payload;
      newRecordId = `TSK-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

      await connection.query(
        `INSERT INTO tasks (
          id, tenantId, title, description, dueDate, priorityId, statusId, customerId, picId, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, 'TODO', ?, ?, NOW(), NOW())`,
        [
          newRecordId,
          tenantId,
          title || 'Task via AI Assistant',
          description || null,
          dueDate,
          priority || 'MEDIUM',
          customerId || null,
          userId
        ]
      );

      await connection.query(
        `INSERT INTO activities (
          id, tenantId, customerId, userId, typeId, subject, description, occurredAt, entityType, entityId
        ) VALUES (?, ?, ?, ?, 'AI_ACTION', ?, ?, NOW(), 'TASK', ?)`,
        [
          `ACT-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          customerId || null,
          userId,
          `Tugas dibuat via AI Assistant: ${title}`,
          description || 'Dibuat dan dikonfirmasi melalui AI Assistant',
          newRecordId
        ]
      );

      await logAudit(
        tenantId,
        userId,
        'AI_ACTION_EXECUTED',
        'Task',
        newRecordId,
        `User confirmed AI action: Create Task (${title})`,
        req.ip,
        req.get('User-Agent'),
        'USER'
      );
    } else if (preview.actionType === 'CREATE_VISIT') {
      const { customerId, planDate, purpose, notes } = payload;
      newRecordId = `VST-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

      await connection.query(
        `INSERT INTO visits (
          id, tenantId, customerId, title, visitDate, statusId, notes, picId, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, 'PLANNED', ?, ?, NOW(), NOW())`,
        [
          newRecordId,
          tenantId,
          customerId,
          purpose || 'Meeting via AI Assistant',
          planDate,
          notes || null,
          userId
        ]
      );

      await connection.query(
        `INSERT INTO activities (
          id, tenantId, customerId, userId, typeId, subject, description, occurredAt, entityType, entityId
        ) VALUES (?, ?, ?, ?, 'AI_ACTION', ?, ?, NOW(), 'VISIT', ?)`,
        [
          `ACT-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          customerId,
          userId,
          `Jadwal visit dibuat via AI Assistant untuk customer ${customerId}`,
          notes || 'Dibuat dan dikonfirmasi melalui AI Assistant',
          newRecordId
        ]
      );

      await logAudit(
        tenantId,
        userId,
        'AI_ACTION_EXECUTED',
        'Visit',
        newRecordId,
        `User confirmed AI action: Create Visit for customer ${customerId}`,
        req.ip,
        req.get('User-Agent'),
        'USER'
      );
    } else {
      await connection.rollback();
      return res.status(400).json({ error: `Tipe aksi '${preview.actionType}' tidak didukung.` });
    }

    // Mark Action Preview as CONFIRMED
    await connection.query(
      `UPDATE ai_action_previews 
       SET status = 'CONFIRMED', executedAt = NOW(), resultRecordId = ?
       WHERE id = ?`,
      [newRecordId, actionPreviewId]
    );

    await connection.commit();

    res.json({
      success: true,
      message: 'Aksi berhasil dikonfirmasi dan disimpan ke CRM!',
      actionPreviewId,
      actionType: preview.actionType,
      recordId: newRecordId
    });
  } catch (err: any) {
    await connection.rollback();
    console.error('Error confirming AI action:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    connection.release();
  }
});

// ---------------------------------------------------------------------------
// 6. POST /api/chat/actions/:id/cancel - Cancel Action Preview
// ---------------------------------------------------------------------------
chatRoutes.post('/actions/:id/cancel', async (req: any, res: any) => {
  const { id } = req.params;
  const userId = req.userId;
  const tenantId = req.userTenantId;

  try {
    const [rows]: any = await pool.query(
      `SELECT * FROM ai_action_previews WHERE id = ?`,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Action preview tidak ditemukan' });
    }

    if (rows[0].tenantId !== tenantId || rows[0].userId !== userId) {
      return res.status(403).json({ error: 'Akses ditolak' });
    }

    await pool.query(
      `UPDATE ai_action_previews SET status = 'CANCELLED' WHERE id = ?`,
      [id]
    );

    res.json({ success: true, message: 'Usulan aksi berhasil dibatalkan.' });
  } catch (err: any) {
    console.error('Error cancelling action preview:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
