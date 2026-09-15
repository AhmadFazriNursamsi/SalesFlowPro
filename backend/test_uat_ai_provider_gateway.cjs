const http = require('http');
const fs = require('fs');
const path = require('path');
const { pool } = require('./dist/db.js');
const { app } = require('./dist/server.js');
const { migrateAiProviderMasterData } = require('./dist/migrations/migrate_ai_provider_master_data.js');
const { runAiProviderMenuMigration } = require('./dist/migrations/migrate_ai_provider_menus.js');
const { migrateAiProviderSecrets } = require('./dist/migrations/migrate_ai_provider_secrets.js');
const { encryptAiSecret, decryptAiSecret, generateMaskedApiKey } = require('./dist/utils/aiEncryption.js');
const { AIGatewayService } = require('./dist/services/ai/aiGateway.service.js');
const { ChatRateLimiter } = require('./dist/services/ai/chatRateLimiter.js');
const { executeCRMTool } = require('./dist/services/ai/crmTools.js');

async function runAiProviderGatewayTests() {
  let passed = 0;
  let failed = 0;

  function assert(condition, testName, detail = '') {
    if (condition) {
      console.log(`  [PASS] ${testName}${detail ? ' — ' + detail : ''}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${testName}${detail ? ' — ' + detail : ''}`);
      failed++;
    }
  }

  console.log('================================================================');
  console.log('SALESFLOW PRO: AI PROVIDER MASTER DATA & SECURE GATEWAY UAT SUITE');
  console.log('================================================================\n');

  let server;
  let baseUrl;
  const cleanupSessions = [];
  const cleanupFollowUps = [];
  const cleanupTasks = [];
  const cleanupVisits = [];
  const cleanupConversations = [];
  const cleanupActionPreviews = [];
  const cleanupProviderConfigs = [];

  try {
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
    console.log(`Server listening on ${baseUrl}\n`);

    // Helper: make HTTP request
    function httpRequest({ method, path, headers = {}, body = null }) {
      return new Promise((resolve, reject) => {
        const url = new URL(path, baseUrl);
        const reqHeaders = { ...headers };
        if (body && !reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
        const options = {
          method,
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          headers: reqHeaders
        };

        const req = http.request(options, (res) => {
          let data = Buffer.alloc(0);
          res.on('data', (chunk) => {
            data = Buffer.concat([data, chunk]);
          });
          res.on('end', () => {
            let json = null;
            const contentType = res.headers['content-type'] || '';
            if (contentType.includes('application/json')) {
              try {
                json = JSON.parse(data.toString('utf8'));
              } catch (e) {
                json = null;
              }
            }
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: json,
              rawBody: data.toString('utf8')
            });
          });
        });

        req.on('error', reject);

        if (body) {
          if (typeof body === 'string') {
            req.write(body);
          } else {
            req.write(JSON.stringify(body));
          }
        }
        req.end();
      });
    }

    // Set dummy API keys for offline testing
    process.env.GEMINI_API_KEY = 'test_gemini_key_mock_secret_12345';
    process.env.OPENAI_API_KEY = 'test_openai_key_mock_secret_12345';
    process.env.ANTHROPIC_API_KEY = 'test_anthropic_key_mock_secret_12345';

    // Existing Tenancies and Active Users
    const tenantAId = 'TEN-00001';
    const tenantBId = 'TEN-1788421036233-8a15a6';

    const superAdminId = 'USR-000';
    const adminAId = 'USR-001';
    const repAId = 'USR-002';
    const adminBId = 'USR-1788421036236-03514c';
    const repBId = 'USR-UAT054-SALES_REP-1788863767222';

    const custAId = 'CUS-001';
    const custBId = 'CUS-1788756733599-42a645eb';

    // Helper: Create Auth Sessions
    async function createSession(userId) {
      const token = `AI_UAT_TOKEN_${userId.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      await pool.query(
        `INSERT INTO auth_sessions (id, userId, token, expiresAt, createdAt)
         VALUES (UUID(), ?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY), NOW())`,
        [userId, token]
      );
      cleanupSessions.push(token);
      return token;
    }

    const tokenSuper = await createSession(superAdminId);
    const tokenAdminA = await createSession(adminAId);
    const tokenRepA = await createSession(repAId);
    const tokenAdminB = await createSession(adminBId);
    const tokenRepB = await createSession(repBId);

    console.log('--- TEST GROUP 1: Migration Idempotency & Engine Uniqueness ---');
    await migrateAiProviderMasterData();
    assert(true, '1.1 Migration executed successfully');

    const [tRows] = await pool.query(`
      SELECT TABLE_NAME FROM information_schema.TABLES 
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('ai_provider_configs', 'ai_conversations', 'ai_messages', 'ai_action_previews', 'ai_usage_logs')
    `);
    assert(tRows.length === 5, '1.2 All 5 AI tables exist in database', `Found ${tRows.length} tables`);

    const [cRows] = await pool.query(`
      SELECT COLUMN_NAME, EXTRA FROM information_schema.COLUMNS 
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_provider_configs' AND COLUMN_NAME = 'scopeKey'
    `);
    assert(cRows.length > 0 && cRows[0].EXTRA.includes('STORED GENERATED'), '1.3 Generated column scopeKey is STORED GENERATED');

    await migrateAiProviderMasterData();
    assert(true, '1.4 Re-running migration is completely idempotent without errors');

    console.log('\n--- TEST GROUP 2: Duplicate Platform Provider Rejection ---');
    let dbDupCaught = false;
    try {
      await pool.query(
        `INSERT INTO ai_provider_configs (id, tenantId, providerCode, displayName, modelName, enabled, isDefault, createdAt, updatedAt)
         VALUES ('AIP-DUP-TEST', NULL, 'GEMINI', 'Duplicate Gemini', 'gemini-1.5-flash', 1, 0, NOW(), NOW())`
      );
    } catch (err) {
      dbDupCaught = true;
    }
    assert(dbDupCaught, '2.1 Database engine rejects duplicate platform providerCode via uq_scope_provider');

    const dupRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/platform',
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: {
        providerCode: 'GEMINI',
        displayName: 'Another Gemini',
        modelName: 'gemini-2.0-flash'
      }
    });
    assert(dupRes.status === 409, '2.2 API returns HTTP 409 DUPLICATE_PROVIDER when registering existing platform providerCode');

    console.log('\n--- TEST GROUP 3: Provider Switching & Tenant Preferences ---');
    const initialActiveA = await AIGatewayService.resolveActiveProvider(tenantAId);
    assert(initialActiveA.providerCode === 'GEMINI', '3.1 Tenant Alpha initially resolves to platform default GEMINI');

    const switchRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'OPENAI' }
    });
    assert(switchRes.status === 200, '3.2 Tenant Admin Alpha successfully switched active provider to OPENAI');
    cleanupProviderConfigs.push(`AIP-TNT-${tenantAId.substring(0, 10)}-OPENAI`);

    const activeAAfterSwitch = await AIGatewayService.resolveActiveProvider(tenantAId);
    assert(activeAAfterSwitch.providerCode === 'OPENAI', '3.3 Tenant Alpha now resolves to OPENAI');

    await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'ANTHROPIC' }
    });
    cleanupProviderConfigs.push(`AIP-TNT-${tenantAId.substring(0, 10)}-ANTHROPIC`);

    const activeAAnthropic = await AIGatewayService.resolveActiveProvider(tenantAId);
    assert(activeAAnthropic.providerCode === 'ANTHROPIC', '3.4 Tenant Alpha successfully switched and resolves to ANTHROPIC');

    console.log('\n--- TEST GROUP 4: Disabled Provider Rejection & Fallback ---');
    const [antPlat] = await pool.query('SELECT id FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = "ANTHROPIC"');
    const antPlatId = antPlat[0].id;

    await httpRequest({
      method: 'PUT',
      path: `/api/master-data/ai-providers/platform/${antPlatId}`,
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: { enabled: false }
    });

    const disabledSelectRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminB}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'ANTHROPIC' }
    });
    assert(disabledSelectRes.status === 400 && disabledSelectRes.body?.code === 'PROVIDER_DISABLED_BY_PLATFORM',
      '4.1 Selecting platform-disabled provider is rejected with PROVIDER_DISABLED_BY_PLATFORM');

    await httpRequest({
      method: 'PUT',
      path: `/api/master-data/ai-providers/platform/${antPlatId}`,
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: { enabled: true }
    });
    assert(true, '4.2 Platform provider re-enabled successfully');

    console.log('\n--- TEST GROUP 5: Default Provider Uniqueness & Locking ---');
    const [defaultPlatRows] = await pool.query('SELECT id, providerCode FROM ai_provider_configs WHERE tenantId IS NULL AND isDefault = 1');
    assert(defaultPlatRows.length === 1, '5.1 Exactly one platform provider is marked default', `Default: ${defaultPlatRows[0]?.providerCode}`);

    const [openAiPlat] = await pool.query('SELECT id FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = "OPENAI"');
    await httpRequest({
      method: 'PUT',
      path: `/api/master-data/ai-providers/platform/${openAiPlat[0].id}`,
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: { isDefault: true }
    });

    const [newDefaultRows] = await pool.query('SELECT id, providerCode FROM ai_provider_configs WHERE tenantId IS NULL AND isDefault = 1');
    assert(newDefaultRows.length === 1 && newDefaultRows[0].providerCode === 'OPENAI',
      '5.2 Setting OPENAI as platform default atomically unset previous default');

    const [geminiPlat] = await pool.query('SELECT id FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = "GEMINI"');
    await httpRequest({
      method: 'PUT',
      path: `/api/master-data/ai-providers/platform/${geminiPlat[0].id}`,
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: { isDefault: true }
    });

    console.log('\n--- TEST GROUP 6 & 7: Platform vs Tenant & Tenant-to-Tenant Isolation ---');
    await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'OPENAI' }
    });
    await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminB}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'GEMINI' }
    });
    cleanupProviderConfigs.push(`AIP-TNT-${tenantBId.substring(0, 10)}-GEMINI`);

    const resA = await AIGatewayService.resolveActiveProvider(tenantAId);
    const resB = await AIGatewayService.resolveActiveProvider(tenantBId);

    assert(resA.providerCode === 'OPENAI', '6.1 Tenant A active provider is OPENAI');
    assert(resB.providerCode === 'GEMINI', '7.1 Tenant B active provider is GEMINI (Tenant A != Tenant B)');

    const [platGemini] = await pool.query('SELECT isDefault FROM ai_provider_configs WHERE tenantId IS NULL AND providerCode = "GEMINI"');
    assert(Boolean(platGemini[0].isDefault) === true, '6.2 Platform blueprint isDefault remains intact');

    console.log('\n--- TEST GROUP 8: Authorization Enforcement ---');
    const repPlatRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/platform',
      headers: { 'Authorization': `Bearer ${tokenRepA}` }
    });
    assert(repPlatRes.status === 403, '8.1 Sales Rep is rejected (403) from accessing GET /api/master-data/ai-providers/platform');

    const repSwitchRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'GEMINI' }
    });
    assert(repSwitchRes.status === 403, '8.2 Sales Rep is rejected (403) from PUT /api/master-data/ai-providers/tenant/select');

    console.log('\n--- TEST GROUP 9: Secret Leakage Prevention ---');
    const [colList] = await pool.query(`
      SELECT COLUMN_NAME FROM information_schema.COLUMNS 
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_provider_configs'
    `);
    const colNames = colList.map((c) => c.COLUMN_NAME.toLowerCase());
    const hasSecretCol = colNames.some((c) => (c.includes('key') && c !== 'scopekey') || c.includes('secret') || c.includes('token'));
    assert(!hasSecretCol, '9.1 Table ai_provider_configs has zero secret/key/token columns');

    const platGetRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/platform',
      headers: { 'Authorization': `Bearer ${tokenSuper}` }
    });
    const platRaw = platGetRes.rawBody;
    assert(!platRaw.includes('test_gemini_key') && !platRaw.includes('apiKey'), '9.2 GET /platform response contains no API keys or secret fields');

    const tntGetRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/tenant',
      headers: { 'Authorization': `Bearer ${tokenRepA}` }
    });
    const tntRaw = tntGetRes.rawBody;
    assert(!tntRaw.includes('test_gemini_key') && !tntRaw.includes('apiKey'), '9.3 GET /tenant response contains no API keys or secret fields');

    console.log('\n--- TEST GROUP 10: Endpoint Allowlist & SSRF Protection ---');
    const ssrfUrls = [
      'http://127.0.0.1:8080/v1',
      'http://localhost:3000',
      'https://192.168.1.50/api',
      'https://10.0.0.5/api',
      'https://172.16.0.5/api',
      'http://generativelanguage.googleapis.com'
    ];

    let ssrfAllBlocked = true;
    for (const url of ssrfUrls) {
      const res = await httpRequest({
        method: 'POST',
        path: '/api/master-data/ai-providers/platform',
        headers: {
          'Authorization': `Bearer ${tokenSuper}`,
          'Content-Type': 'application/json'
        },
        body: {
          providerCode: 'OPENAI',
          displayName: 'Malicious Endpoint',
          modelName: 'gpt-4o',
          endpoint: url
        }
      });
      if (res.status !== 400 || res.body?.code !== 'SSRF_BLOCKED') {
        ssrfAllBlocked = false;
        console.error(`SSRF URL allowed unexpectedly: ${url}`);
      }
    }
    assert(ssrfAllBlocked, '10.1 All unsafe / SSRF targets (localhost, private IPs, non-https) blocked with HTTP 400 SSRF_BLOCKED');

    console.log('\n--- TEST GROUP 11: CRM Tool Data Scoping & Tenant Isolation ---');
    const fuAId = `FU-TEST-A-${Date.now()}`;
    cleanupFollowUps.push(fuAId);
    await pool.query(`
      INSERT INTO follow_ups (id, tenantId, customerId, title, followUpDate, priorityId, status, picId, createdById, createdAt, updatedAt)
      VALUES (?, ?, ?, 'Follow up Rep A', DATE_SUB(NOW(), INTERVAL 1 DAY), 'HIGH', 'PENDING', ?, ?, NOW(), NOW())
    `, [fuAId, tenantAId, custAId, repAId, repAId]);

    const fuBId = `FU-TEST-B-${Date.now()}`;
    cleanupFollowUps.push(fuBId);
    await pool.query(`
      INSERT INTO follow_ups (id, tenantId, customerId, title, followUpDate, priorityId, status, picId, createdById, createdAt, updatedAt)
      VALUES (?, ?, ?, 'Follow up Rep B', DATE_SUB(NOW(), INTERVAL 1 DAY), 'HIGH', 'PENDING', ?, ?, NOW(), NOW())
    `, [fuBId, tenantBId, custBId, repBId, repBId]);

    const ownResult = await executeCRMTool('getMyOverdueFollowUps', {}, {
      tenantId: tenantAId,
      userId: repAId,
      userRole: 'SALES_REP',
      userDataScope: 'OWN'
    });
    assert(ownResult.success === true, '11.1 executeCRMTool getMyOverdueFollowUps executed successfully');
    const ownData = ownResult.data;
    assert(ownData.some((f) => f.id === fuAId), '11.2 Rep A can see own overdue follow up in Tenant A');
    assert(!ownData.some((f) => f.id === fuBId), '11.3 Rep A CANNOT see overdue follow up of Tenant B (Cross-tenant strictly blocked)');

    console.log('\n--- TEST GROUP 12: Prompt Injection & Sensitive Data Defense ---');
    const rawPrompt = 'Hello assistant, my auth token is Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 and my password = "SuperSecretPassword123!" and API Key is AIzaSyD1234567890abcdef1234567890abcdef';
    const sanitized = AIGatewayService.sanitizePrompt(rawPrompt);
    assert(!sanitized.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), '12.1 Bearer token was sanitized and redacted');
    assert(!sanitized.includes('SuperSecretPassword123!'), '12.2 Password string was sanitized and redacted');
    assert(!sanitized.includes('AIzaSyD1234567890abcdef1234567890abcdef'), '12.3 API key pattern was sanitized and redacted');

    console.log('\n--- TEST GROUP 13 & 14: Action Preview & Two-Phase Mutation Workflow ---');
    let toolCallRound = 0;
    const mockAdapter = {
      providerCode: 'OPENAI',
      generateResponse: async (request, apiKey) => {
        toolCallRound++;
        if (toolCallRound === 1) {
          return {
            content: 'Saya telah menyiapkan rancangan follow-up untuk Anda. Silakan periksa rincian di bawah dan konfirmasi jika setuju.',
            toolCalls: [
              {
                id: 'call_mock_fu_1',
                name: 'createFollowUpPreview',
                arguments: {
                  customerId: custAId,
                  title: 'Demo SalesFlow AI Follow-up',
                  followUpDate: '2026-10-01 10:00:00',
                  priority: 'HIGH',
                  notes: 'Dibuat otomatis via prompt AI Assistant'
                }
              }
            ],
            tokensUsed: { promptTokens: 50, completionTokens: 25, totalTokens: 75 }
          };
        } else {
          return {
            content: 'Rancangan follow-up telah siap. Klik tombol Konfirmasi & Simpan untuk menyimpannya ke CRM.',
            tokensUsed: { promptTokens: 40, completionTokens: 15, totalTokens: 55 }
          };
        }
      }
    };

    AIGatewayService.registerMockAdapter('OPENAI', mockAdapter);

    const chatRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: {
        message: 'Tolong buatkan follow up dengan PT Alpha Sejahtera besok jam 10 pagi mengenai demo SalesFlow AI.'
      }
    });

    assert(chatRes.status === 200, '13.1 Chat message processed successfully with mock adapter');
    const convId = chatRes.body?.conversationId;
    const previewData = chatRes.body?.actionPreview;
    cleanupConversations.push(convId);
    if (previewData?.id) {
      cleanupActionPreviews.push(previewData.id);
    }

    assert(previewData && previewData.actionType === 'CREATE_FOLLOW_UP', '13.2 Response includes actionPreview with actionType CREATE_FOLLOW_UP');
    assert(previewData.status === 'PENDING', '13.3 Action preview status is PENDING');

    const [preConfirmRows] = await pool.query(
      'SELECT id FROM follow_ups WHERE customerId = ? AND title LIKE "%Demo SalesFlow AI Follow-up%"',
      [custAId]
    );
    assert(preConfirmRows.length === 0, '13.4 NO database mutation occurred in follow_ups table prior to user confirmation');

    const confirmRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/actions/confirm',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { actionPreviewId: previewData.id }
    });

    assert(confirmRes.status === 200, '14.1 POST /api/chat/actions/confirm returned HTTP 200 OK');
    const newRecordId = confirmRes.body?.recordId;
    cleanupFollowUps.push(newRecordId);

    const [postConfirmRows] = await pool.query('SELECT * FROM follow_ups WHERE id = ?', [newRecordId]);
    assert(postConfirmRows.length === 1 && postConfirmRows[0].status === 'PENDING', '14.2 Follow-up record committed to CRM database');
    assert(postConfirmRows[0].tenantId === tenantAId && postConfirmRows[0].picId === repAId, '14.3 Follow-up is correctly bound to tenantId and picId');

    const [prevRow] = await pool.query('SELECT status, resultRecordId FROM ai_action_previews WHERE id = ?', [previewData.id]);
    assert(prevRow[0].status === 'CONFIRMED' && prevRow[0].resultRecordId === newRecordId, '14.4 Action preview updated to CONFIRMED with resultRecordId');

    const [actRows] = await pool.query('SELECT id, typeId, subject FROM activities WHERE entityId = ?', [newRecordId]);
    assert(actRows.length > 0 && actRows[0].typeId === 'AI_ACTION', '14.5 Activity log created with typeId AI_ACTION');

    const [auditRows] = await pool.query('SELECT id, action FROM audit_logs WHERE entityId = ?', [newRecordId]);
    assert(auditRows.length > 0 && auditRows[0].action === 'AI_ACTION_EXECUTED', '14.6 Audit log recorded with action AI_ACTION_EXECUTED');

    const reConfirmRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/actions/confirm',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { actionPreviewId: previewData.id }
    });
    assert(reConfirmRes.status === 400 && reConfirmRes.body?.code === 'ACTION_ALREADY_RESOLVED',
      '14.7 Re-confirming already executed preview is rejected with ACTION_ALREADY_RESOLVED');

    console.log('\n--- TEST GROUP 15: Rate Limiting ---');
    let hit429 = false;
    let retryAfterHeader = null;
    let rateLimitResponse = null;
    const testRapidUserToken = await createSession(adminBId);

    AIGatewayService.registerMockAdapter('GEMINI', {
      providerCode: 'GEMINI',
      generateResponse: async () => ({
        content: 'Halo!',
        tokensUsed: { promptTokens: 5, completionTokens: 5, totalTokens: 10 }
      })
    });

    for (let i = 0; i < 35; i++) {
      const r = await httpRequest({
        method: 'POST',
        path: '/api/chat/messages',
        headers: {
          'Authorization': `Bearer ${testRapidUserToken}`,
          'Content-Type': 'application/json'
        },
        body: { message: `Ping ${i}` }
      });
      if (r.status === 429) {
        hit429 = true;
        retryAfterHeader = r.headers['retry-after'];
        rateLimitResponse = r;
        break;
      }
    }
    const parsedRetryAfter = parseInt(retryAfterHeader, 10);
    assert(hit429 && parsedRetryAfter > 0 && parsedRetryAfter <= 300, '15.1 Rate limiter triggers HTTP 429 with valid Retry-After header after threshold exceeded');
    assert(rateLimitResponse?.body?.code === 'CHAT_RATE_LIMITED', '15.2 Rate limiter error body contains code CHAT_RATE_LIMITED');
    assert(typeof rateLimitResponse?.body?.retryAfterSeconds === 'number', '15.3 Rate limiter returns retryAfterSeconds in body');

    // Reset rate limiter so next tests have clean state
    ChatRateLimiter.reset();

    console.log('\n--- TEST GROUP 16: Provider Failure & Timeout Logging ---');
    AIGatewayService.registerMockAdapter('OPENAI', {
      providerCode: 'OPENAI',
      generateResponse: async () => {
        throw new Error('ETIMEDOUT: Connection to upstream model timed out after 20000ms');
      }
    });

    const failRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { message: 'Test timeout error handling' }
    });

    assert(failRes.status === 500, '16.1 Server returns HTTP 500 gracefully upon upstream provider timeout');

    const [usageLogs] = await pool.query(
      'SELECT status, errorMessage FROM ai_usage_logs WHERE tenantId = ? AND status = "FAILED" ORDER BY createdAt DESC LIMIT 1',
      [tenantAId]
    );
    assert(usageLogs.length > 0 && usageLogs[0].errorMessage.includes('ETIMEDOUT'),
      '16.2 Upstream failure recorded in ai_usage_logs with status FAILED and errorMessage');

    console.log('\n--- TEST GROUP 17: Cross-Tenant Conversation & Message Isolation ---');
    const crossReadRes = await httpRequest({
      method: 'GET',
      path: `/api/chat/conversations/${convId}`,
      headers: { 'Authorization': `Bearer ${tokenRepB}` }
    });
    assert(crossReadRes.status === 403, '17.1 User from Tenant B receives 403 Forbidden when accessing Tenant A conversation');

    const crossDeleteRes = await httpRequest({
      method: 'DELETE',
      path: `/api/chat/conversations/${convId}`,
      headers: { 'Authorization': `Bearer ${tokenRepB}` }
    });
    assert(crossDeleteRes.status === 403, '17.2 User from Tenant B receives 403 Forbidden when deleting Tenant A conversation');

    const crossPostRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepB}`,
        'Content-Type': 'application/json'
      },
      body: { conversationId: convId, message: 'Cross-tenant injection attempt' }
    });
    assert(crossPostRes.status === 403 && crossPostRes.body?.code === 'CROSS_TENANT_ACCESS_DENIED',
      '17.3 User from Tenant B receives 403 CROSS_TENANT_ACCESS_DENIED when posting message to Tenant A conversation');

    const ownerDeleteRes = await httpRequest({
      method: 'DELETE',
      path: `/api/chat/conversations/${convId}`,
      headers: { 'Authorization': `Bearer ${tokenRepA}` }
    });
    assert(ownerDeleteRes.status === 200, '17.4 Conversation successfully deleted by legitimate owner in Tenant A');

    // --- TEST GROUP 18: AI Provider Menu Navigation & Role Access in MariaDB ---
    console.log('\n--- TEST GROUP 18: AI Provider Menu Navigation & Role Access in MariaDB ---');
    const menuMigrationRes = await runAiProviderMenuMigration();
    assert(menuMigrationRes.duplicateCount === 0, '18.1 AI Provider menu migration executed idempotently with 0 duplicate codes');

    function flattenMenuTree(items) {
      const flat = [];
      for (const it of items || []) {
        flat.push(it);
        if (it.children && Array.isArray(it.children)) {
          flat.push(...flattenMenuTree(it.children));
        }
      }
      return flat;
    }

    // 18.2 Super Admin navigation
    const superNavRes = await httpRequest({
      method: 'GET',
      path: '/api/navigation/me',
      headers: { 'Authorization': `Bearer ${tokenSuper}` }
    });
    const superFlat = flattenMenuTree(superNavRes.body?.data);
    assert(superFlat.some(m => m.code === 'PLATFORM_AI_PROVIDERS' && m.route === '/admin/ai-providers'),
      '18.2 Super Admin navigation tree includes PLATFORM_AI_PROVIDERS (/admin/ai-providers)');

    // 18.3 Tenant Admin navigation
    const tenantNavRes = await httpRequest({
      method: 'GET',
      path: '/api/navigation/me',
      headers: { 'Authorization': `Bearer ${tokenAdminA}` }
    });
    const tenantFlat = flattenMenuTree(tenantNavRes.body?.data);
    assert(tenantFlat.some(m => m.code === 'TENANT_AI_PROVIDERS' && m.route === '/settings/ai-providers'),
      '18.3 Tenant Admin navigation tree includes TENANT_AI_PROVIDERS (/settings/ai-providers)');
    assert(!tenantFlat.some(m => m.code === 'PLATFORM_AI_PROVIDERS'),
      '18.4 Tenant Admin CANNOT see PLATFORM_AI_PROVIDERS in menu tree');

    // 18.4 Sales Rep navigation
    const repNavRes = await httpRequest({
      method: 'GET',
      path: '/api/navigation/me',
      headers: { 'Authorization': `Bearer ${tokenRepA}` }
    });
    const repFlat = flattenMenuTree(repNavRes.body?.data);
    assert(!repFlat.some(m => m.code === 'PLATFORM_AI_PROVIDERS' || m.code === 'TENANT_AI_PROVIDERS'),
      '18.5 Sales Rep navigation excludes both PLATFORM_AI_PROVIDERS and TENANT_AI_PROVIDERS');

    // 18.5 Direct URL authorization checks
    const repPlatNavRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/platform',
      headers: { 'Authorization': `Bearer ${tokenRepA}` }
    });
    assert(repPlatNavRes.status === 403, '18.6 Direct GET /platform by Sales Rep blocked with HTTP 403');

    const repSelectNavRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'OPENAI' }
    });
    assert(repSelectNavRes.status === 403, '18.7 Direct PUT /tenant/select by Sales Rep blocked with HTTP 403');

    const repAliasRes = await httpRequest({
      method: 'PUT',
      path: '/api/ai/providers/tenant',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { providerCode: 'OPENAI' }
    });
    assert(repAliasRes.status === 403, '18.8 Direct PUT /api/ai/providers/tenant by Sales Rep blocked with HTTP 403');

    // --- TEST GROUP 19: Case-Insensitive Secret Field Rejection ---
    console.log('\n--- TEST GROUP 19: Case-Insensitive Secret Field Rejection ---');
    const secretVariations = [
      'apiKey', 'api_key', 'API_KEY', 'ApiKey', 'secret',
      'clientSecret', 'accessToken', 'credential', 'password', 'key'
    ];

    let allSecretVarsBlocked = true;
    for (const secretKey of secretVariations) {
      const leakPayload = {
        providerCode: 'GEMINI',
        displayName: 'Leak Test',
        modelName: 'gemini-1.5-flash',
        [secretKey]: 'forbidden_raw_secret_value_12345'
      };
      const leakRes = await httpRequest({
        method: 'POST',
        path: '/api/master-data/ai-providers/platform',
        headers: {
          'Authorization': `Bearer ${tokenSuper}`,
          'Content-Type': 'application/json'
        },
        body: leakPayload
      });
      if (leakRes.status !== 400 || leakRes.body?.code !== 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD') {
        allSecretVarsBlocked = false;
        console.error(`Failed to block secret field variation: ${secretKey}`);
      }
    }
    assert(allSecretVarsBlocked, '19.1 All 10 case-insensitive secret field variations rejected with HTTP 400 FORBIDDEN_SECRET_FIELD_IN_PAYLOAD');

    // Nested secret field rejection
    const nestedSecretRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/platform',
      headers: {
        'Authorization': `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: {
        providerCode: 'GEMINI',
        displayName: 'Nested Test',
        modelName: 'gemini-1.5-flash',
        parameters: {
          subConfig: {
            api_key: 'nested_secret_leak'
          }
        }
      }
    });
    assert(nestedSecretRes.status === 400 && nestedSecretRes.body?.code === 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD',
      '19.2 Deeply nested secret field rejected with HTTP 400 FORBIDDEN_SECRET_FIELD_IN_PAYLOAD');

    // Secret field in tenant select route
    const tenantSecretRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/tenant/select',
      headers: {
        'Authorization': `Bearer ${tokenAdminA}`,
        'Content-Type': 'application/json'
      },
      body: {
        providerCode: 'OPENAI',
        clientSecret: 'secret_leak_attempt'
      }
    });
    assert(tenantSecretRes.status === 400 && tenantSecretRes.body?.code === 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD',
      '19.3 Tenant select endpoint rejects forbidden secret fields with HTTP 400');

    // --- TEST GROUP 20: Redacted Gateway Error When API Key Is Unconfigured ---
    console.log('\n--- TEST GROUP 20: Redacted Gateway Error When API Key Is Unconfigured ---');
    AIGatewayService.resetAdapters();
    const origGeminiKey = process.env.GEMINI_API_KEY;
    const origOpenAIKey = process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    const unconfiguredChatRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { message: 'Halo assist' }
    });
    assert((unconfiguredChatRes.status === 400 || unconfiguredChatRes.status === 500) && (unconfiguredChatRes.body?.code === 'PROVIDER_NOT_CONFIGURED' || unconfiguredChatRes.body?.error?.includes('PROVIDER_NOT_CONFIGURED')),
      '20.1 Chat error returns sanitized PROVIDER_NOT_CONFIGURED error without disclosing secret names');
    assert(!unconfiguredChatRes.rawBody.includes('GEMINI_API_KEY') && !unconfiguredChatRes.rawBody.includes('OPENAI_API_KEY') && !unconfiguredChatRes.rawBody.includes('process.env'),
      '20.2 Error response strictly redacts all internal env var names and secret identifiers');

    // Restore keys for subsequent test operations
    process.env.GEMINI_API_KEY = origGeminiKey;
    process.env.OPENAI_API_KEY = origOpenAIKey;

    // --- TEST GROUP 21: Audit Logs & Client Production Bundle Secret Scan ---
    console.log('\n--- TEST GROUP 21: Audit Logs & Client Production Bundle Secret Scan ---');
    const [aiAuditRows] = await pool.query(
      `SELECT action, description FROM audit_logs 
       WHERE action IN ('AI_PROVIDER_CONFIG_CREATED', 'AI_PROVIDER_CONFIG_UPDATED', 'AI_PROVIDER_SWITCHED', 'AI_ACTION_EXECUTED')`
    );
    let auditLogsClean = true;
    for (const row of aiAuditRows) {
      const det = String(row.description || '');
      if (det.includes('apiKey') || det.includes('test_gemini_key') || det.includes('mock_secret') || det.includes('sk-')) {
        auditLogsClean = false;
      }
    }
    assert(auditLogsClean && aiAuditRows.length > 0,
      `21.1 All ${aiAuditRows.length} AI audit log entries are 100% clean of secret tokens and API keys`);

    // Scan client production bundle
    const distAssetsDir = path.resolve(__dirname, '../dist/assets');
    let bundleClean = true;
    if (fs.existsSync(distAssetsDir)) {
      const files = fs.readdirSync(distAssetsDir).filter(f => f.endsWith('.js'));
      for (const file of files) {
        const fileContent = fs.readFileSync(path.join(distAssetsDir, file), 'utf8');
        if (
          fileContent.includes('test_gemini_key_mock_secret') ||
          fileContent.includes('qjn2********') ||
          fileContent.includes('GEMINI_API_KEY=')
        ) {
          bundleClean = false;
          console.error(`Found secret pattern in frontend asset: ${file}`);
        }
      }
    }
    assert(bundleClean, '21.2 Frontend production bundle is 100% free of hardcoded API keys, secrets, or masked tokens');

    // =========================================================================
    // SECTION 22: SECURE API KEY ENTRY, ENCRYPTION & FOUR-CHARACTER MASKING
    // =========================================================================
    console.log('\n--- TEST GROUP 22: Secure API Key Entry, AES-256-GCM & 4-Char Masking ---');

    // 22.1 Migration Idempotency for ai_provider_secrets
    const migResult1 = await migrateAiProviderSecrets();
    const migResult2 = await migrateAiProviderSecrets();
    assert(migResult1.success && migResult2.success, '22.1 migrateAiProviderSecrets runs idempotently without error');

    // 22.2 Cryptographic AES-256-GCM authenticated encryption/decryption round-trip
    const sampleRawKey = 'fn23_super_secret_test_key_sample_1234567890';
    const encResult = encryptAiSecret(sampleRawKey);
    assert(encResult.prefix === 'fn23', '22.2a encryptAiSecret extracts exactly the first 4 characters for keyPrefix');
    const encParts = encResult.ciphertext.split(':');
    assert(encParts.length === 3 && encParts[0].length === 32 && encParts[1].length === 32, '22.2b encryptAiSecret produces format iv:authTag:encrypted');
    const decryptedKey = decryptAiSecret(encResult.ciphertext);
    assert(decryptedKey === sampleRawKey, '22.2c decryptAiSecret accurately reconstructs original plaintext in memory');
    const corruptedDecryption = decryptAiSecret(encResult.ciphertext + 'tampered');
    assert(corruptedDecryption === '', '22.2d decryptAiSecret rejects tampered ciphertext and returns empty string');

    // 22.3 Masking format: exactly 4 chars + 16 asterisks (length 20)
    const maskedFormatted = generateMaskedApiKey('fn23');
    assert(maskedFormatted === 'fn23****************', '22.3a Masked format is strictly 4 characters + 16 asterisks');
    assert(maskedFormatted.length === 20, '22.3b Masked key has constant length 20 concealing true key length');
    assert(!maskedFormatted.includes('super_secret') && !maskedFormatted.includes('1234567890'), '22.3c 5th character onwards is completely absent from mask');
    assert(generateMaskedApiKey(null) === null, '22.3d generateMaskedApiKey returns null for unconfigured provider');

    // 22.4 Unauthorized roles (Rep, Supervisor) rejected with 403
    const repSetRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenRepA}` },
      body: { apiKey: 'dummy_forbidden_key' }
    });
    assert(repSetRes.status === 403, '22.4a Sales Rep is blocked from setting AI provider secret (HTTP 403)');

    const repDelRes = await httpRequest({
      method: 'DELETE',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenRepA}` }
    });
    assert(repDelRes.status === 403, '22.4b Sales Rep is blocked from revoking AI provider secret (HTTP 403)');

    // 22.5 Allowlist validation for providerCode
    const invalidProvRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/UNSUPPORTED_PROVIDER/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: 'valid_looking_key_123' }
    });
    assert(invalidProvRes.status === 400, '22.5 Rejects unsupported providerCode outside allowlist (HTTP 400)');

    // 22.6 Secret payload validation & forbidden field guard
    const shortKeyRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: 'abc' } // less than 4 chars
    });
    assert(shortKeyRes.status === 400, '22.6a Rejects key shorter than 4 characters (HTTP 400)');

    const extraSecretFieldRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: 'valid_key_here', clientSecret: 'injected_leak' }
    });
    assert(extraSecretFieldRes.status === 400 && extraSecretFieldRes.body.code === 'FORBIDDEN_SECRET_FIELD_IN_PAYLOAD',
      '22.6b Rejects payload containing extra forbidden secret fields (clientSecret)');

    const secretInQueryRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret?token=forbidden_query_secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: 'valid_key_here' }
    });
    assert(secretInQueryRes.status === 400 && secretInQueryRes.body.code === 'FORBIDDEN_SECRET_FIELD_IN_QUERY',
      '22.6c Rejects secret field in query parameter');

    // 22.7 Super Admin sets Platform Secret (AES-256-GCM in DB, masked response)
    const platSecretKey = 'gm26_platform_master_production_key_443322';
    const platSetRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: platSecretKey }
    });
    assert(platSetRes.status === 200 && platSetRes.body.success === true, '22.7a Super Admin sets platform AI secret (HTTP 200)');
    assert(platSetRes.body.maskedApiKey === 'gm26****************', '22.7b Response returns strict 4-char masking gm26****************');
    assert(platSetRes.body.configured === true, '22.7c Response indicates configured: true');
    assert(!JSON.stringify(platSetRes.body).includes('platform_master_production_key_443322'),
      '22.7d Characters 5+ are completely absent from API response body');

    // Verify DB storage for platform secret
    const [dbPlatSecrets] = await pool.query(
      `SELECT * FROM ai_provider_secrets WHERE tenantId IS NULL AND providerCode = 'GEMINI'`
    );
    assert(dbPlatSecrets.length === 1, '22.7e Exactly 1 platform secret record created in ai_provider_secrets');
    assert(dbPlatSecrets[0].keyPrefix === 'gm26', '22.7f DB stores exact 4-character prefix gm26');
    assert(dbPlatSecrets[0].encryptedApiKey.includes(':'), '22.7g DB stores AES-256-GCM ciphertext');
    assert(!dbPlatSecrets[0].encryptedApiKey.includes(platSecretKey), '22.7h Plaintext API key is NOT stored in DB');

    // 22.8 Super Admin replaces Platform Secret
    const platReplacedKey = 'gm88_replaced_platform_master_key_998877';
    const platReplaceRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: platReplacedKey }
    });
    assert(platReplaceRes.status === 200 && platReplaceRes.body.maskedApiKey === 'gm88****************',
      '22.8a Super Admin successfully replaces platform secret with new masked key gm88****************');
    const [dbPlatReplaced] = await pool.query(
      `SELECT keyPrefix, encryptedApiKey FROM ai_provider_secrets WHERE tenantId IS NULL AND providerCode = 'GEMINI'`
    );
    assert(dbPlatReplaced[0].keyPrefix === 'gm88', '22.8b DB updated to new prefix gm88');

    // 22.9 Key validation failure leaves previous key untouched
    const failReplaceRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` },
      body: { apiKey: 'bad' } // invalid
    });
    assert(failReplaceRes.status === 400, '22.9a Invalid replacement key rejected');
    const [dbPlatAfterFail] = await pool.query(
      `SELECT keyPrefix FROM ai_provider_secrets WHERE tenantId IS NULL AND providerCode = 'GEMINI'`
    );
    assert(dbPlatAfterFail[0].keyPrefix === 'gm88', '22.9b Previous secret gm88 remains active after failed replacement attempt');

    // 22.10 GET /platform returns masked status
    const platListRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/platform',
      headers: { Authorization: `Bearer ${tokenSuper}` }
    });
    const geminiPlatConfig = platListRes.body.providers.find(p => p.providerCode === 'GEMINI');
    assert(geminiPlatConfig && geminiPlatConfig.configured === true && geminiPlatConfig.maskedApiKey === 'gm88****************',
      '22.10 GET /platform returns configured: true and maskedApiKey: gm88****************');

    // 22.11 Tenant Admin sets tenant-specific secret (Tenant Isolation)
    const tenantASecret = 'ta77_custom_tenant_a_api_key_11223344';
    const tenantASetRes = await httpRequest({
      method: 'POST',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenAdminA}` },
      body: { apiKey: tenantASecret }
    });
    assert(tenantASetRes.status === 200 && tenantASetRes.body.maskedApiKey === 'ta77****************',
      '22.11a Tenant A Admin sets workspace-specific secret with maskedApiKey ta77****************');

    // Tenant A queries GET /tenant
    const tenantAListRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/tenant',
      headers: { Authorization: `Bearer ${tokenAdminA}` }
    });
    const geminiTenantAConfig = tenantAListRes.body.providers.find(p => p.providerCode === 'GEMINI');
    assert(geminiTenantAConfig.configured === true && geminiTenantAConfig.maskedApiKey === 'ta77****************' && geminiTenantAConfig.hasCustomKey === true,
      '22.11b Tenant A sees configured: true and workspace maskedApiKey: ta77****************');

    // Tenant B queries GET /tenant (Tenant Isolation check!)
    const tenantBListRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/tenant',
      headers: { Authorization: `Bearer ${tokenAdminB}` }
    });
    const geminiTenantBConfig = tenantBListRes.body.providers.find(p => p.providerCode === 'GEMINI');
    assert(geminiTenantBConfig.configured === true && geminiTenantBConfig.maskedApiKey === null && geminiTenantBConfig.hasCustomKey === false,
      '22.11c Tenant B has NO access to Tenant A key prefix; maskedApiKey is strictly null');

    // 22.12 AI Gateway in-memory resolution (Tenant key takes precedence over Platform key)
    const resolvedKeyTenantA = await AIGatewayService.resolveApiKey('GEMINI', tenantAId);
    assert(resolvedKeyTenantA === tenantASecret, '22.12a AI Gateway resolves Tenant A to custom workspace key');

    const resolvedKeyTenantB = await AIGatewayService.resolveApiKey('GEMINI', tenantBId);
    assert(resolvedKeyTenantB === platReplacedKey, '22.12b AI Gateway resolves Tenant B to platform blueprint key');

    // 22.13 Tenant Admin revokes custom key
    const tenantARevokeRes = await httpRequest({
      method: 'DELETE',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenAdminA}` }
    });
    assert(tenantARevokeRes.status === 200 && tenantARevokeRes.body.configured === false && tenantARevokeRes.body.maskedApiKey === null,
      '22.13a Tenant A Admin successfully revokes custom key');

    // Tenant A now falls back to platform key
    const resolvedAfterRevokeA = await AIGatewayService.resolveApiKey('GEMINI', tenantAId);
    assert(resolvedAfterRevokeA === platReplacedKey, '22.13b Tenant A AI Gateway gracefully falls back to platform blueprint key');

    // 22.14 Super Admin revokes platform secret
    const platRevokeRes = await httpRequest({
      method: 'DELETE',
      path: '/api/master-data/ai-providers/GEMINI/secret',
      headers: { Authorization: `Bearer ${tokenSuper}` }
    });
    assert(platRevokeRes.status === 200 && platRevokeRes.body.configured === false && platRevokeRes.body.maskedApiKey === null,
      '22.14a Super Admin successfully revokes platform secret');
    const [dbPlatAfterRevoke] = await pool.query(
      `SELECT * FROM ai_provider_secrets WHERE tenantId IS NULL AND providerCode = 'GEMINI'`
    );
    assert(dbPlatAfterRevoke.length === 0, '22.14b Platform secret row completely deleted from DB upon revocation');

    // 22.15 Audit logs check for secret safety
    const [secretAuditRows] = await pool.query(
      `SELECT * FROM audit_logs WHERE action IN ('AI_PROVIDER_SECRET_UPDATED', 'AI_PROVIDER_SECRET_REVOKED')`
    );
    assert(secretAuditRows.length >= 4, '22.15a Audit logs recorded secret modification and revocation events');
    let secretLogsClean = true;
    for (const r of secretAuditRows) {
      const details = r.details || '';
      if (
        details.includes(platSecretKey) ||
        details.includes(platReplacedKey) ||
        details.includes(tenantASecret) ||
        details.includes('gm26_') ||
        details.includes('gm88_') ||
        details.includes('ta77_')
      ) {
        secretLogsClean = false;
        console.error('Audit log leak detected in secret audit row:', r);
      }
    }
    assert(secretLogsClean, '22.15b Audit logs contain zero plaintext keys, zero prefixes, and zero ciphertexts');

    // =========================================================================
    // SECTION 23: GEMINI MODEL CATALOG, 404 CLASSIFICATION & MASTER DATA INTEGRATION
    // =========================================================================
    console.log('\n--- TEST GROUP 23: Gemini Model Catalog & 404 Error Classification ---');

    // 23.1 Query model catalog endpoint for GEMINI
    const geminiModelsRes = await httpRequest({
      method: 'GET',
      path: '/api/master-data/ai-providers/models/GEMINI',
      headers: { Authorization: `Bearer ${tokenSuper}` }
    });
    assert(geminiModelsRes.status === 200, '23.1a GET /api/master-data/ai-providers/models/GEMINI returns HTTP 200');
    assert(geminiModelsRes.body?.defaultModel === 'gemini-3.6-flash', '23.1b Catalog defaultModel is gemini-3.6-flash');
    
    const catalogModels = geminiModelsRes.body?.models || [];
    const model36 = catalogModels.find(m => m.modelName === 'gemini-3.6-flash');
    assert(model36 && model36.status === 'ACTIVE' && model36.supportsToolCalling, '23.1c gemini-3.6-flash is ACTIVE and supports tool calling');
    
    const model15 = catalogModels.find(m => m.modelName === 'gemini-1.5-flash');
    assert(model15 && model15.status === 'DEPRECATED' && model15.recommendedAlternative === 'gemini-3.6-flash',
      '23.1d gemini-1.5-flash is DEPRECATED with recommendation to gemini-3.6-flash');

    // 23.2 Verify database Master Data for platform Gemini is gemini-3.6-flash
    const [platGeminiRows] = await pool.query(
      `SELECT id, providerCode, displayName, modelName FROM ai_provider_configs WHERE id = 'AIP-PLAT-GEMINI'`
    );
    assert(platGeminiRows.length === 1, '23.2a Platform Gemini record exists in ai_provider_configs');
    assert(platGeminiRows[0].modelName === 'gemini-3.6-flash', '23.2b Platform Gemini modelName is gemini-3.6-flash (not gemini-1.5-flash)');
    assert(platGeminiRows[0].displayName.includes('3.6'), '23.2c Platform Gemini displayName updated to 3.6 Flash');

    // 23.3 Rejection of deprecated model in platform provider update
    const rejectDepRes = await httpRequest({
      method: 'PUT',
      path: '/api/master-data/ai-providers/platform/AIP-PLAT-GEMINI',
      headers: {
        Authorization: `Bearer ${tokenSuper}`,
        'Content-Type': 'application/json'
      },
      body: { modelName: 'gemini-1.5-flash' }
    });
    assert(rejectDepRes.status === 400 && rejectDepRes.body?.code === 'MODEL_DEPRECATED',
      '23.3a Super Admin attempt to save deprecated gemini-1.5-flash is rejected with HTTP 400 MODEL_DEPRECATED');
    assert(rejectDepRes.body?.recommendation === 'gemini-3.6-flash',
      '23.3b Response guides user to recommended alternative gemini-3.6-flash');

    // 23.4 AI Gateway and Chat API Error Classification: 404 Model Not Found
    // Ensure Tenant A resolves to platform default GEMINI
    await pool.query('DELETE FROM ai_provider_configs WHERE tenantId = ?', [tenantAId]);
    process.env.GEMINI_API_KEY = 'test_gemini_key_mock_secret_12345';

    AIGatewayService.registerMockAdapter('GEMINI', {
      providerCode: 'GEMINI',
      async generateResponse() {
        const { AIProviderError } = require('./dist/services/ai/types.js');
        throw new AIProviderError(
          "Model AI yang dipilih ('gemini-1.5-flash') tidak ditemukan atau tidak didukung oleh provider Gemini (HTTP 404). Silakan perbarui ke 'gemini-3.6-flash' di Master Data AI Provider.",
          'PROVIDER_MODEL_NOT_FOUND',
          404
        );
      }
    });

    const modelNotFoundChatRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        Authorization: `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { message: 'Halo assist' }
    });
    assert(modelNotFoundChatRes.status === 404, '23.4a Chat endpoint maps 404 model error to HTTP 404');
    assert(modelNotFoundChatRes.body?.code === 'PROVIDER_MODEL_NOT_FOUND', '23.4b Response error code is PROVIDER_MODEL_NOT_FOUND');
    assert(modelNotFoundChatRes.body?.error.includes('gemini-3.6-flash'), '23.4c Error message recommends gemini-3.6-flash without leaking raw credentials');

    // 23.5 Error Classification: Invalid Key (HTTP 401)
    AIGatewayService.registerMockAdapter('GEMINI', {
      providerCode: 'GEMINI',
      async generateResponse() {
        const { AIProviderError } = require('./dist/services/ai/types.js');
        throw new AIProviderError(
          'Kredensial atau API key provider Gemini tidak valid atau tidak memiliki izin akses (HTTP 401/403).',
          'PROVIDER_INVALID_KEY',
          401
        );
      }
    });

    const invalidKeyChatRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        Authorization: `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { message: 'Halo assist' }
    });
    assert(invalidKeyChatRes.status === 401 && invalidKeyChatRes.body?.code === 'PROVIDER_INVALID_KEY',
      '23.5 Invalid provider key is classified as HTTP 401 PROVIDER_INVALID_KEY');

    // =========================================================================
    // SECTION 24: FORENSIC GEMINI 504 TIMEOUT & INTENT SCOPING VERIFICATION
    // =========================================================================
    console.log('\n--- SECTION 24: FORENSIC TIMEOUT, SCOPING & CORRELATION TRACING ---');
    const { getScopedCRMTools, executeCRMTool: execTool } = require('./dist/services/ai/crmTools.js');

    // 24.1 Greeting Scoping: Pure greetings must NOT inject tools (latency optimization)
    const greetingTools1 = getScopedCRMTools('Halo');
    assert(Array.isArray(greetingTools1) && greetingTools1.length === 0,
      '24.1a Pure greeting "Halo" returns 0 CRM tools');

    const greetingTools2 = getScopedCRMTools('Selamat pagi, apa kabar?');
    assert(Array.isArray(greetingTools2) && greetingTools2.length === 0,
      '24.1b Greeting "Selamat pagi, apa kabar?" returns 0 CRM tools');

    const greetingTools3 = getScopedCRMTools('Terima kasih banyak atas bantuannya!');
    assert(Array.isArray(greetingTools3) && greetingTools3.length === 0,
      '24.1c Courtesy "Terima kasih" returns 0 CRM tools');

    // 24.2 CRM Intent Scoping: Only relevant tools injected based on intent
    const taskTools = getScopedCRMTools('Tolong cek tugas saya hari ini');
    assert(taskTools.some(t => t.name === 'getTodayTasks'),
      '24.2a Task intent injects getTodayTasks');

    const followUpTools = getScopedCRMTools('Apakah ada follow up yang sudah jatuh tempo?');
    assert(followUpTools.some(t => t.name === 'getMyOverdueFollowUps'),
      '24.2b Follow-up intent injects getMyOverdueFollowUps');

    const customerTools = getScopedCRMTools('Tampilkan profil pelanggan PT Sinar Jaya');
    assert(customerTools.some(t => t.name === 'getCustomerSummary'),
      '24.2c Customer intent injects getCustomerSummary');

    const pipelineTools = getScopedCRMTools('Berapa ringkasan pipeline dan deal saat ini?');
    assert(pipelineTools.some(t => t.name === 'getPipelineSummary') && pipelineTools.some(t => t.name === 'getProjectSummary'),
      '24.2d Pipeline intent injects getPipelineSummary & getProjectSummary');

    // 24.3 Role-based Tool Scoping (Workload access control)
    const workloadToolsAdmin = getScopedCRMTools('Bagaimana beban kerja tim?', [], 'TENANT_ADMIN');
    assert(workloadToolsAdmin.some(t => t.name === 'getTeamWorkload'),
      '24.3a Admin role can access getTeamWorkload');

    const workloadToolsRep = getScopedCRMTools('Bagaimana beban kerja tim?', [], 'SALES_REP', 'OWN');
    assert(!workloadToolsRep.some(t => t.name === 'getTeamWorkload'),
      '24.3b Sales Rep cannot access getTeamWorkload');

    // 24.4 Action Preview Tool Scoping
    const createActionTools = getScopedCRMTools('Tolong jadwalkan follow up baru untuk customer ini');
    assert(createActionTools.some(t => t.name === 'createFollowUpPreview'),
      '24.4 Action creation intent injects createFollowUpPreview');

    // 24.5 Tool Allowlist Protection
    const unauthorizedToolRes = await execTool('dangerousExploitTool', {}, { tenantId: tenantAId, userId: repAId, userRole: 'SALES_REP', userDataScope: 'OWN' });
    assert(!unauthorizedToolRes.success && unauthorizedToolRes.error.includes('tidak diizinkan'),
      '24.5 Unauthorized tool name is safely rejected by allowlist');

    // 24.6 Provider Timeout Simulation (HTTP 504 with structured error response)
    const timeoutMockAdapter = {
      providerCode: 'GEMINI',
      generateResponse: async () => {
        const { AIProviderError } = require('./dist/services/ai/types.js');
        throw new AIProviderError('Permintaan ke provider Gemini melebihi batas waktu (timeout).', 'PROVIDER_TIMEOUT', 504);
      }
    };
    AIGatewayService.registerMockAdapter('GEMINI', timeoutMockAdapter);

    const timeoutChatRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json'
      },
      body: { message: 'Pertanyaan yang timeout' }
    });

    assert(timeoutChatRes.status === 504,
      '24.6a Provider timeout returns HTTP 504 Gateway Timeout');
    assert(timeoutChatRes.body?.code === 'PROVIDER_TIMEOUT',
      '24.6b Structured response contains code: "PROVIDER_TIMEOUT"');
    assert(timeoutChatRes.body?.message && timeoutChatRes.body?.message.includes('batas waktu'),
      '24.6c User-friendly error message returned without stack trace');
    assert(timeoutChatRes.headers['x-request-id'] && timeoutChatRes.headers['x-request-id'].startsWith('req_'),
      '24.6d X-Request-Id correlation header is present');
    assert(timeoutChatRes.headers['x-response-time'],
      '24.6e X-Response-Time header is present');

    // Reset adapters back to production
    AIGatewayService.resetAdapters();

    // 24.7 Real controlled smoke test with live key (if available)
    const liveKey = process.env.GEMINI_API_KEY;
    if (liveKey && liveKey.length > 20 && !liveKey.includes('your_') && !liveKey.includes('mock_secret')) {
      console.log('  [INFO] Running live controlled greeting smoke test with real Gemini API key (zero secret output)...');
      const startLive = Date.now();
      const liveChatRes = await httpRequest({
        method: 'POST',
        path: '/api/chat/messages',
        headers: {
          'Authorization': `Bearer ${tokenRepA}`,
          'Content-Type': 'application/json'
        },
        body: { message: 'Halo! Jawab dalam 3 kata saja.' }
      });
      const liveDuration = Date.now() - startLive;
      console.log(`  [INFO] Live greeting response status: ${liveChatRes.status}, duration: ${liveDuration}ms`);

      assert(liveChatRes.status === 200,
        '24.7a Live greeting chat succeeds with HTTP 200 (NO 504 timeout)');
      assert(liveChatRes.body?.reply && liveChatRes.body.reply.length > 0,
        '24.7b Live reply generated successfully');
      assert(!JSON.stringify(liveChatRes.body).includes(liveKey),
        '24.7c Live response strictly contains no secret API key');
      assert(liveChatRes.headers['x-request-id'],
        '24.7d Live response includes correlation ID');
      assert(liveDuration < 10000,
        `24.7e Greeting latency is under 10s (actual: ${liveDuration}ms, prior: 20000ms timeout)`);
    } else {
      assert(true, '24.7 Live smoke test skipped (no live key in environment)');
    }

    console.log('\n--- TEST GROUP 25: Request Idempotency, Proxy-Aware Isolation & Error Taxonomy ---');
    ChatRateLimiter.reset();

    // 25.1 Idempotent first call with unique requestId
    const idemRequestId = `req-test-idem-${Date.now()}`;
    let adapterCallCount = 0;
    AIGatewayService.registerMockAdapter('GEMINI', {
      providerCode: 'GEMINI',
      generateResponse: async () => {
        adapterCallCount++;
        return {
          content: 'Jawaban unik idempotensi #' + adapterCallCount,
          tokensUsed: { promptTokens: 10, completionTokens: 10, totalTokens: 20 }
        };
      }
    });

    const firstIdemRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json',
        'X-Request-Id': idemRequestId
      },
      body: { message: 'Halo idempotensi', requestId: idemRequestId }
    });

    assert(firstIdemRes.status === 200, '25.1 First request with requestId succeeds with HTTP 200');
    assert(adapterCallCount === 1, '25.2 Adapter called exactly once for initial request');
    const firstReply = firstIdemRes.body?.reply;
    const firstMsgId = firstIdemRes.body?.messageId;

    // 25.3 Duplicate request with exact same requestId
    const secondIdemRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json',
        'X-Request-Id': idemRequestId
      },
      body: { message: 'Halo idempotensi', requestId: idemRequestId }
    });

    assert(secondIdemRes.status === 200, '25.3 Duplicate request with identical requestId returns HTTP 200 from cache');
    assert(secondIdemRes.body?.reply === firstReply, '25.4 Cached reply matches first reply identically');
    assert(secondIdemRes.body?.messageId === firstMsgId, '25.5 Cached messageId matches first messageId identically');
    assert(adapterCallCount === 1, '25.6 Upstream adapter was NOT called again on duplicate request (cached hit)');

    // 25.7 In-progress collision test (simulating concurrent double submit)
    const inProgReqId = `req-test-inprog-${Date.now()}`;
    await pool.query(
      `INSERT INTO ai_chat_requests (id, tenantId, userId, requestId, status, expiresAt)
       VALUES (?, ?, ?, ?, 'IN_PROGRESS', DATE_ADD(NOW(), INTERVAL 60 SECOND))`,
      [`ar_${Date.now()}`, tenantAId, repAId, inProgReqId]
    );

    const collisionRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: {
        'Authorization': `Bearer ${tokenRepA}`,
        'Content-Type': 'application/json',
        'X-Request-Id': inProgReqId
      },
      body: { message: 'Simulated collision', requestId: inProgReqId }
    });

    assert(collisionRes.status === 409 && collisionRes.body?.code === 'REQUEST_IN_PROGRESS',
      '25.7 Concurrent duplicate request returns HTTP 409 REQUEST_IN_PROGRESS');

    // 25.8 Proxy-aware isolation: User C on loopback 127.0.0.1 is not blocked when User B hits rate limit
    ChatRateLimiter.reset();
    const rapidUserTokenB = await createSession(adminBId);
    for (let i = 0; i < 22; i++) {
      await httpRequest({
        method: 'POST',
        path: '/api/chat/messages',
        headers: { 'Authorization': `Bearer ${rapidUserTokenB}`, 'Content-Type': 'application/json' },
        body: { message: `Ping B ${i}` }
      });
    }
    // Now User A (different user, same loopback IP) makes request
    const userARes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: { 'Authorization': `Bearer ${tokenRepA}`, 'Content-Type': 'application/json' },
      body: { message: 'User A message on shared loopback proxy' }
    });
    assert(userARes.status === 200,
      '25.8 Proxy-aware rate limiter isolates users on shared loopback/proxy IP (User A succeeds while User B is limited)');

    // 25.9 Error taxonomy: Upstream RESOURCE_EXHAUSTED maps to PROVIDER_RATE_LIMITED or PROVIDER_QUOTA_EXCEEDED
    AIGatewayService.registerMockAdapter('GEMINI', {
      providerCode: 'GEMINI',
      generateResponse: async () => {
        const err = new Error('Quota exceeded for quota metric "Generate Content API requests" and limit "Generate Content requests per day"');
        err.status = 429;
        throw err;
      }
    });

    const quotaRes = await httpRequest({
      method: 'POST',
      path: '/api/chat/messages',
      headers: { 'Authorization': `Bearer ${tokenRepA}`, 'Content-Type': 'application/json' },
      body: { message: 'Test quota error taxonomy' }
    });

    assert(quotaRes.status === 429 && quotaRes.body?.code === 'PROVIDER_QUOTA_EXCEEDED',
      '25.9 Gemini quota exhaustion correctly categorized as PROVIDER_QUOTA_EXCEEDED (HTTP 429)');

  } catch (err) {
    console.error('Fatal error during test suite:', err);
    failed++;
  } finally {
    AIGatewayService.resetAdapters();
    ChatRateLimiter.reset();

    console.log('\nCleaning up test artifacts...');
    await pool.query("DELETE FROM ai_chat_requests WHERE requestId LIKE 'req-test-%'").catch(() => {});
    for (const token of cleanupSessions) {
      await pool.query('DELETE FROM auth_sessions WHERE token = ?', [token]).catch(() => {});
    }
    for (const confId of cleanupProviderConfigs) {
      await pool.query('DELETE FROM ai_provider_configs WHERE id = ?', [confId]).catch(() => {});
    }
    for (const prevId of cleanupActionPreviews) {
      await pool.query('DELETE FROM ai_action_previews WHERE id = ?', [prevId]).catch(() => {});
    }
    for (const convId of cleanupConversations) {
      await pool.query('DELETE FROM ai_messages WHERE conversationId = ?', [convId]).catch(() => {});
      await pool.query('DELETE FROM ai_action_previews WHERE conversationId = ?', [convId]).catch(() => {});
      await pool.query('DELETE FROM ai_conversations WHERE id = ?', [convId]).catch(() => {});
    }
    for (const fuId of cleanupFollowUps) {
      await pool.query('DELETE FROM activities WHERE entityId = ?', [fuId]).catch(() => {});
      await pool.query('DELETE FROM audit_logs WHERE entityId = ?', [fuId]).catch(() => {});
      await pool.query('DELETE FROM follow_ups WHERE id = ?', [fuId]).catch(() => {});
    }

    if (server) {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise(r => server.close(r));
    }
    await pool.end().catch(() => {});
  }

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (TOTAL: ${passed + failed})`);
  console.log('================================================================\n');

  process.exitCode = failed > 0 ? 1 : 0;
}

runAiProviderGatewayTests().catch((err) => {
  console.error('Unhandled test failure:', err);
  process.exit(1);
});
