import { pool } from '../../db';
import { AIToolDefinition, AIExecutionContext } from './types';

export interface CRMToolResult {
  success: boolean;
  data?: any;
  error?: string;
  isActionPreview?: boolean;
  actionType?: string;
  actionPayload?: Record<string, any>;
}

export const CRM_TOOL_TIMEOUT_MS = 5000;

export const CRM_TOOL_DEFINITIONS: AIToolDefinition[] = [
  {
    name: 'getMyOverdueFollowUps',
    description: 'Ambil daftar follow-up yang sudah jatuh tempo (overdue) dan masih berstatus PENDING untuk pengguna saat ini.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Batas jumlah record yang diambil (maksimal 20)' }
      }
    }
  },
  {
    name: 'getTodayTasks',
    description: 'Ambil daftar tugas/task yang jatuh tempo hari ini atau belum selesai untuk pengguna saat ini.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Filter status tugas jika diinginkan' },
        limit: { type: 'number', description: 'Batas jumlah record yang diambil (maksimal 20)' }
      }
    }
  },
  {
    name: 'getCustomerSummary',
    description: 'Cari atau ambil ringkasan data pelanggan/customer berdasarkan nama atau customerId yang sah dalam tenant.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'ID unik customer (opsional)' },
        searchName: { type: 'string', description: 'Kata kunci nama pelanggan untuk dicari (opsional)' }
      }
    }
  },
  {
    name: 'getProjectSummary',
    description: 'Cari atau ambil ringkasan proyek penjualan/deal berdasarkan ID atau nama proyek.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'ID unik proyek (opsional)' },
        searchName: { type: 'string', description: 'Kata kunci nama proyek (opsional)' }
      }
    }
  },
  {
    name: 'getTeamWorkload',
    description: 'Ambil ringkasan beban kerja tim (jumlah task/follow-up aktif per anggota). Hanya dapat diakses oleh Supervisor, Manager, dan Admin.',
    parameters: {
      type: 'object',
      properties: {
        teamId: { type: 'string', description: 'ID tim tertentu jika ada (opsional)' }
      }
    }
  },
  {
    name: 'getPipelineSummary',
    description: 'Ambil ringkasan pipeline penjualan (jumlah deal dan estimasi nilai per tahapan/stage) dalam tenant.',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'createFollowUpPreview',
    description: 'Buat DRAFT usulan rencana follow-up (Action Preview) untuk dimintai konfirmasi kepada user sebelum disimpan ke database.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'ID pelanggan yang akan di-follow up' },
        title: { type: 'string', description: 'Judul atau topik follow-up' },
        followUpDate: { type: 'string', description: 'Tanggal follow-up (format YYYY-MM-DD atau YYYY-MM-DD HH:mm:ss)' },
        notes: { type: 'string', description: 'Catatan atau rencana pembicaraan' },
        priority: { type: 'string', description: 'Prioritas: LOW, MEDIUM, HIGH' }
      },
      required: ['customerId', 'title', 'followUpDate']
    }
  },
  {
    name: 'createTaskPreview',
    description: 'Buat DRAFT usulan pembuatan task/tugas baru (Action Preview) untuk dimintai konfirmasi kepada user sebelum disimpan ke database.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Judul tugas' },
        description: { type: 'string', description: 'Deskripsi tugas (opsional)' },
        dueDate: { type: 'string', description: 'Batas waktu tugas (YYYY-MM-DD)' },
        priority: { type: 'string', description: 'Prioritas: LOW, MEDIUM, HIGH' },
        customerId: { type: 'string', description: 'ID customer terkait (opsional)' }
      },
      required: ['title', 'dueDate']
    }
  },
  {
    name: 'createVisitPreview',
    description: 'Buat DRAFT usulan jadwal kunjungan/visit (Action Preview) untuk dimintai konfirmasi kepada user sebelum disimpan ke database.',
    parameters: {
      type: 'object',
      properties: {
        customerId: { type: 'string', description: 'ID pelanggan yang akan dikunjungi' },
        planDate: { type: 'string', description: 'Tanggal rencana kunjungan (YYYY-MM-DD)' },
        purpose: { type: 'string', description: 'Tujuan kunjungan' },
        notes: { type: 'string', description: 'Catatan persiapan (opsional)' }
      },
      required: ['customerId', 'planDate', 'purpose']
    }
  }
];

const ALLOWED_TOOL_NAMES = new Set(CRM_TOOL_DEFINITIONS.map(t => t.name));

/**
 * Dynamically selects only relevant CRM tools based on intent and multi-turn context.
 * Excludes all tools for pure greetings to ensure sub-3s inference latency.
 */
export function getScopedCRMTools(
  message: string,
  history: Array<{ role: string; content?: string; toolCalls?: any[]; actionPayload?: any }> = [],
  userRole?: string,
  userDataScope?: string
): AIToolDefinition[] {
  const normalized = (message || '').trim().toLowerCase();
  if (!normalized) return [];

  const isSupervisorOrAdmin =
    userRole === 'SUPER_ADMIN' ||
    userRole === 'TENANT_ADMIN' ||
    userRole === 'SUPERVISOR' ||
    userDataScope === 'TEAM' ||
    userDataScope === 'ORGANIZATION';

  // Check recent multi-turn context
  const recentHistory = history.slice(-3);
  const hadRecentToolCall = recentHistory.some(h => (h.toolCalls && h.toolCalls.length > 0) || h.actionPayload);
  const contextMentionsAction = recentHistory.some(h => {
    const c = (h.content || '').toLowerCase();
    return c.includes('konfirmasi') || c.includes('preview') || c.includes('setuju') || c.includes('draft');
  });

  // Pure conversational greetings or courtesies
  const isPureGreeting =
    /^(halo|hai|hi|hello|hey|hei|assalamu'?alaikum|selamat (pagi|siang|sore|malam)|permisi|terima kasih|makasih|thanks|thank you|siapa kamu|siapa anda|kamu siapa|anda siapa|bantu saya|apa kabar|ping|tes|test)[.!?\s]*$/i.test(
      normalized
    );

  if (isPureGreeting && !hadRecentToolCall && !contextMentionsAction) {
    return [];
  }

  const selectedToolNames = new Set<string>();

  // Intent patterns
  const hasTaskIntent = /\b(tugas|task|pekerjaan|deadline|jatuh tempo|to do|todo|selesai|pending)\b/i.test(normalized);
  const hasFollowUpIntent = /\b(follow.?up|tindak lanjut|hubungi kembali|reminder|overdue)\b/i.test(normalized);
  const hasCustomerIntent = /\b(pelanggan|customer|klien|client|kontak|perusahaan|prospek)\b/i.test(normalized);
  const hasProjectIntent = /\b(proyek|project|deal|peluang|opportunity)\b/i.test(normalized);
  const hasPipelineIntent = /\b(pipeline|funnel|tahapan sales|omset|revenue)\b/i.test(normalized);
  const hasWorkloadIntent = /\b(workload|beban kerja|beban tim|kapasitas tim|anggota tim)\b/i.test(normalized);
  const hasVisitIntent = /\b(kunjungan|visit|meeting|bertemu|ketemu)\b/i.test(normalized);
  const hasCreateIntent = /\b(buat|tambah|jadwalkan|create|agendakan|usulkan|catat|susun)\b/i.test(normalized);

  if (hasFollowUpIntent) {
    selectedToolNames.add('getMyOverdueFollowUps');
    if (hasCreateIntent || contextMentionsAction) {
      selectedToolNames.add('createFollowUpPreview');
    }
  }

  if (hasTaskIntent) {
    selectedToolNames.add('getTodayTasks');
    if (hasCreateIntent || contextMentionsAction) {
      selectedToolNames.add('createTaskPreview');
    }
  }

  if (hasCustomerIntent) {
    selectedToolNames.add('getCustomerSummary');
    if (hasCreateIntent) {
      if (hasFollowUpIntent) selectedToolNames.add('createFollowUpPreview');
      if (hasVisitIntent) selectedToolNames.add('createVisitPreview');
    }
  }

  if (hasVisitIntent) {
    if (hasCreateIntent || contextMentionsAction) {
      selectedToolNames.add('createVisitPreview');
    }
    selectedToolNames.add('getCustomerSummary');
  }

  if (hasProjectIntent) {
    selectedToolNames.add('getProjectSummary');
    selectedToolNames.add('getPipelineSummary');
  }

  if (hasPipelineIntent) {
    selectedToolNames.add('getPipelineSummary');
    selectedToolNames.add('getProjectSummary');
  }

  if (hasWorkloadIntent) {
    if (isSupervisorOrAdmin) {
      selectedToolNames.add('getTeamWorkload');
    }
    selectedToolNames.add('getTodayTasks');
  }

  // Multi-turn continuation support
  if (hadRecentToolCall || contextMentionsAction) {
    recentHistory.forEach(h => {
      if (h.toolCalls) {
        h.toolCalls.forEach((tc: any) => {
          if (tc.name && ALLOWED_TOOL_NAMES.has(tc.name)) {
            selectedToolNames.add(tc.name);
          }
        });
      }
    });
  }

  // If no CRM intent is detected and no active multi-turn tool context, do NOT inject tools (keeps greetings & general chat fast)
  if (selectedToolNames.size === 0) {
    return [];
  }

  // Filter definitions and enforce permissions
  return CRM_TOOL_DEFINITIONS.filter(def => {
    if (!selectedToolNames.has(def.name)) return false;
    if (def.name === 'getTeamWorkload' && !isSupervisorOrAdmin) return false;
    return true;
  });
}

/**
 * Execute CRM tool with strict 5-second per-tool timeout and allowlist validation
 */
export async function executeCRMTool(
  toolName: string,
  args: Record<string, any>,
  context: AIExecutionContext
): Promise<CRMToolResult> {
  // Allowlist validation
  if (!ALLOWED_TOOL_NAMES.has(toolName)) {
    return {
      success: false,
      error: `Tool '${toolName}' tidak diizinkan atau tidak terdaftar.`
    };
  }

  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<CRMToolResult>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`CRM_TOOL_TIMEOUT: Eksekusi tool '${toolName}' melebihi batas waktu ${CRM_TOOL_TIMEOUT_MS}ms.`);
      (err as any).code = 'CRM_TOOL_TIMEOUT';
      reject(err);
    }, CRM_TOOL_TIMEOUT_MS);
  });

  try {
    const result = await Promise.race([
      executeToolInternal(toolName, args, context),
      timeoutPromise
    ]);
    return result;
  } catch (err: any) {
    if (err?.code === 'CRM_TOOL_TIMEOUT' || err?.message?.includes('CRM_TOOL_TIMEOUT')) {
      return {
        success: false,
        error: `CRM_TOOL_TIMEOUT: Eksekusi data CRM '${toolName}' melebihi batas waktu ${CRM_TOOL_TIMEOUT_MS}ms.`
      };
    }
    return {
      success: false,
      error: err?.message || 'Gagal mengeksekusi tool CRM.'
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function executeToolInternal(
  toolName: string,
  args: Record<string, any>,
  context: AIExecutionContext
): Promise<CRMToolResult> {
  const { tenantId, userId, userRole, userDataScope } = context;

  // Build ownership filter based on data scope
  const isAllScope = userRole === 'SUPER_ADMIN' || userRole === 'TENANT_ADMIN' || userDataScope === 'ORGANIZATION';
  const isTeamScope = userRole === 'SUPERVISOR' || userDataScope === 'TEAM';

  switch (toolName) {
    case 'getMyOverdueFollowUps': {
      const limit = Math.min(Math.max(Number(args?.limit) || 5, 1), 20);
      let query = `
        SELECT f.id, f.title, f.followUpDate, f.priorityId as priority, f.status, c.name as customerName
        FROM follow_ups f
        LEFT JOIN customers c ON c.id = f.customerId AND c.tenantId = f.tenantId
        WHERE f.tenantId = ? AND f.status = 'PENDING' AND f.followUpDate < CURDATE()
      `;
      const params: any[] = [tenantId];

      if (!isAllScope) {
        if (isTeamScope) {
          query += ` AND f.picId IN (
            SELECT tu.userId FROM tenant_users tu
            JOIN team_members tm ON tm.tenantUserId = tu.id
            WHERE tm.teamId IN (
              SELECT tm2.teamId FROM team_members tm2
              JOIN tenant_users tu2 ON tu2.id = tm2.tenantUserId
              WHERE tu2.userId = ? AND tu2.tenantId = ? AND tu2.status = 'ACTIVE'
            ) AND tu.tenantId = ? AND tu.status = 'ACTIVE'
          )`;
          params.push(userId, tenantId, tenantId);
        } else {
          // OWN scope
          query += ` AND (f.picId = ? OR f.createdById = ?)`;
          params.push(userId, userId);
        }
      }

      query += ` ORDER BY f.followUpDate ASC LIMIT ?`;
      params.push(limit);

      const [rows]: any = await pool.query(query, params);
      return { success: true, data: rows };
    }

    case 'getTodayTasks': {
      const limit = Math.min(Math.max(Number(args?.limit) || 10, 1), 20);
      let query = `
        SELECT t.id, t.title, t.dueDate, t.priorityId as priority, t.statusId as status, c.name as customerName
        FROM tasks t
        LEFT JOIN customers c ON c.id = t.customerId AND c.tenantId = t.tenantId
        WHERE t.tenantId = ? AND DATE(t.dueDate) = CURDATE()
      `;
      const params: any[] = [tenantId];

      if (!isAllScope) {
        if (isTeamScope) {
          query += ` AND (t.picId IN (
            SELECT tu.userId FROM tenant_users tu
            JOIN team_members tm ON tm.tenantUserId = tu.id
            WHERE tm.teamId IN (
              SELECT tm2.teamId FROM team_members tm2
              JOIN tenant_users tu2 ON tu2.id = tm2.tenantUserId
              WHERE tu2.userId = ? AND tu2.tenantId = ? AND tu2.status = 'ACTIVE'
            ) AND tu.tenantId = ? AND tu.status = 'ACTIVE'
          ) OR t.picId = ?)`;
          params.push(userId, tenantId, tenantId, userId);
        } else {
          query += ` AND (t.picId = ?)`;
          params.push(userId);
        }
      }

      query += ` ORDER BY t.dueDate ASC, t.id ASC LIMIT ?`;
      params.push(limit);

      const [rows]: any = await pool.query(query, params);
      return { success: true, data: rows };
    }

    case 'getCustomerSummary': {
      const { customerId, searchName } = args || {};
      let query = `SELECT id, name, email, phone, statusId as status, industry FROM customers WHERE tenantId = ?`;
      const params: any[] = [tenantId];

      if (customerId) {
        query += ` AND id = ?`;
        params.push(customerId);
      } else if (searchName) {
        query += ` AND name LIKE ?`;
        params.push(`%${searchName.trim()}%`);
      }

      query += ` LIMIT 5`;
      const [rows]: any = await pool.query(query, params);
      return { success: true, data: rows };
    }

    case 'getProjectSummary': {
      const { projectId, searchName } = args || {};
      let query = `
        SELECT p.id, p.title as name, p.value as estimatedValue, p.stageId as stage, c.name as customerName
        FROM projects p
        LEFT JOIN customers c ON c.id = p.customerId AND c.tenantId = p.tenantId
        WHERE p.tenantId = ?
      `;
      const params: any[] = [tenantId];

      if (projectId) {
        query += ` AND p.id = ?`;
        params.push(projectId);
      } else if (searchName) {
        query += ` AND p.title LIKE ?`;
        params.push(`%${searchName.trim()}%`);
      }

      query += ` LIMIT 5`;
      const [rows]: any = await pool.query(query, params);
      return { success: true, data: rows };
    }

    case 'getTeamWorkload': {
      if (!isAllScope && !isTeamScope) {
        return { success: false, error: 'Akses ditolak: Hanya Supervisor atau Admin yang dapat melihat beban kerja tim.' };
      }

      const [teamRows]: any = await pool.query(
        `SELECT tm.teamId, t.name as teamName, u.id as memberUserId, u.name as memberName, tm.role as teamRole
         FROM team_members tm
         JOIN teams t ON t.id = tm.teamId AND t.tenantId = ?
         JOIN tenant_users tu ON tu.id = tm.tenantUserId AND tu.tenantId = ?
         JOIN users u ON u.id = tu.userId
         WHERE t.tenantId = ?
         ORDER BY t.name ASC, tm.role DESC, u.name ASC LIMIT 30`,
        [tenantId, tenantId, tenantId]
      );

      return { success: true, data: teamRows };
    }

    case 'getPipelineSummary': {
      const [stages]: any = await pool.query(
        `SELECT stageId as stage, COUNT(*) as dealCount, COALESCE(SUM(value), 0) as totalValue
         FROM projects
         WHERE tenantId = ?
         GROUP BY stageId
         ORDER BY dealCount DESC LIMIT 10`,
        [tenantId]
      );
      return { success: true, data: stages };
    }

    // --- ACTION PREVIEW TOOLS (DO NOT WRITE TO DB - RETURN PREVIEWS ONLY) ---
    case 'createFollowUpPreview': {
      const { customerId, title, followUpDate, notes, priority } = args || {};
      if (!customerId || !title || !followUpDate) {
        return { success: false, error: 'customerId, title, dan followUpDate wajib diisi.' };
      }

      // Verify customer exists in caller tenant
      const [cRows]: any = await pool.query(
        'SELECT id, name FROM customers WHERE id = ? AND tenantId = ?',
        [customerId, tenantId]
      );
      if (cRows.length === 0) {
        return { success: false, error: `Customer dengan ID ${customerId} tidak ditemukan dalam tenant Anda.` };
      }

      return {
        success: true,
        isActionPreview: true,
        actionType: 'CREATE_FOLLOW_UP',
        actionPayload: {
          customerId,
          customerName: cRows[0].name,
          title: String(title).trim(),
          followUpDate: String(followUpDate).trim(),
          notes: notes ? String(notes).trim() : null,
          priority: priority ? String(priority).toUpperCase() : 'MEDIUM'
        }
      };
    }

    case 'createTaskPreview': {
      const { title, description, dueDate, priority, customerId } = args || {};
      if (!title || !dueDate) {
        return { success: false, error: 'title dan dueDate wajib diisi.' };
      }

      let customerName = null;
      if (customerId) {
        const [cRows]: any = await pool.query(
          'SELECT name FROM customers WHERE id = ? AND tenantId = ?',
          [customerId, tenantId]
        );
        if (cRows.length > 0) customerName = cRows[0].name;
      }

      return {
        success: true,
        isActionPreview: true,
        actionType: 'CREATE_TASK',
        actionPayload: {
          title: String(title).trim(),
          description: description ? String(description).trim() : null,
          dueDate: String(dueDate).trim(),
          priority: priority ? String(priority).toUpperCase() : 'MEDIUM',
          customerId: customerId || null,
          customerName
        }
      };
    }

    case 'createVisitPreview': {
      const { customerId, planDate, purpose, notes } = args || {};
      if (!customerId || !planDate || !purpose) {
        return { success: false, error: 'customerId, planDate, dan purpose wajib diisi.' };
      }

      const [cRows]: any = await pool.query(
        'SELECT id, name FROM customers WHERE id = ? AND tenantId = ?',
        [customerId, tenantId]
      );
      if (cRows.length === 0) {
        return { success: false, error: `Customer dengan ID ${customerId} tidak ditemukan dalam tenant Anda.` };
      }

      return {
        success: true,
        isActionPreview: true,
        actionType: 'CREATE_VISIT',
        actionPayload: {
          customerId,
          customerName: cRows[0].name,
          planDate: String(planDate).trim(),
          purpose: String(purpose).trim(),
          notes: notes ? String(notes).trim() : null
        }
      };
    }

    default:
      return { success: false, error: `Tool '${toolName}' tidak dikenal atau tidak diizinkan.` };
  }
}
