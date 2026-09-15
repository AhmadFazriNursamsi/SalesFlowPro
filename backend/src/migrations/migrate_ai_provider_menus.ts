import { pool } from '../db';

export interface MenuItemSeed {
  id: string;
  code: string;
  label: string;
  route: string | null;
  iconKey: string | null;
  parentId: string | null;
  menuScope: 'PLATFORM' | 'TENANT';
  menuType: 'GROUP' | 'ITEM' | 'SUBMENU';
  displayOrder: number;
  roles: string[];
}

export const AI_PROVIDER_MENUS: MenuItemSeed[] = [
  // 1. Super Admin: Platform I Provider Management
  {
    id: 'MENU-PLT-AI-PROVIDERS',
    code: 'PLATFORM_AI_PROVIDERS',
    label: 'AI Providers',
    route: '/admin/ai-providers',
    iconKey: 'smart_toy',
    parentId: 'MENU-PLT-TENANT-MGMT',
    menuScope: 'PLATFORM',
    menuType: 'ITEM',
    displayOrder: 24,
    roles: ['SUPER_ADMIN']
  },
  // 2. Tenant Admin: Tenant AI Assistant Settings
  {
    id: 'MENU-TNT-AI-PROVIDERS',
    code: 'TENANT_AI_PROVIDERS',
    label: 'AI Assistant Settings',
    route: '/settings/ai-providers',
    iconKey: 'smart_toy',
    parentId: 'MENU-TNT-SYSTEM',
    menuScope: 'TENANT',
    menuType: 'ITEM',
    displayOrder: 840,
   roles: ['TENANT_ADMIN', 'SUPER_ADMIN']
  }
];

export async function runAiProviderMenuMigration() {
  console.log('=== STARTING AI PROVIDER MENU MIGRATION ===');
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [beforeRows]: any = await conn.query('SELECT COUNT(*) as count FROM app_menus');
    const menuRowsBefore = beforeRows[0].count;

    let insertedCount = 0;
    let updatedCount = 0;

    for (const menu of AI_PROVIDER_MENUS) {
      const [existing]: any = await conn.query('SELECT id, code FROM app_menus WHERE code = ?', [menu.code]);

      if (existing.length === 0) {
        await conn.query(
          `INSERT INTO app_menus (id, code, label, route, iconKey, parentId, menuScope, menuType, displayOrder, isActive)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [menu.id, menu.code, menu.label, menu.route, menu.iconKey, menu.parentId, menu.menuScope, menu.menuType, menu.displayOrder]
        );
        insertedCount++;
      } else {
        await conn.query(
          `UPDATE app_menus
           SET label = ?, route = ?, iconKey = ?, parentId = ?, menuScope = ?, menuType = ?, displayOrder = ?, isActive = 1
           WHERE code = ?`,
          [menu.label, menu.route, menu.iconKey, menu.parentId, menu.menuScope, menu.menuType, menu.displayOrder, menu.code]
        );
        updatedCount++;
      }

      // Upsert role access permissions
      for (const roleCode of menu.roles) {
        const accessId = `MRA-${menu.id}-${roleCode}`;
        await conn.query(
          `INSERT INTO menu_role_access (id, menuId, roleCode, canView)
           VALUES (?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE canView = 1`,
          [accessId, menu.id, roleCode]
        );
      }
    }

    // Explicitly ensure non-admin roles (SUPERVISOR, SALES_MANAGER, SALES_REP) DO NOT have access to AI provider menus
    await conn.query(
      `DELETE FROM menu_role_access
       WHERE menuId IN ('MENU-PLT-AI-PROVIDERS', 'MENU-TNT-AI-PROVIDERS')
       AND 
       roleCode IN ('SUPERVISOR', 'SALES_MANAGER', 'SALES_REP')`
    );

    const [afterRows]: any = await conn.query('SELECT COUNT(*) as count FROM app_menus');
    const menuRowsAfter = afterRows[0].count;

    const [duplicates]: any = await conn.query(
      `SELECT code, COUNT(*) as c FROM app_menus GROUP BY code HAVING c > 1`
    );

    await conn.commit();

    console.log(`MENU_ROWS_BEFORE = ${menuRowsBefore}`);
    console.log(`MENU_ROWS_INSERTED = ${insertedCount}`);
    console.log(`MENU_ROWS_UPDATED = ${updatedCount}`);
    console.log(`MENU_ROWS_AFTER = ${menuRowsAfter}`);
    console.log(`DUPLICATE_MENU_CODES = ${duplicates.length}`);

    return {
      menuRowsBefore,
      menuRowsInserted: insertedCount,
      menuRowsUpdated: updatedCount,
      menuRowsAfter,
      duplicateCount: duplicates.length
    };
  } catch (err: any) {
    await conn.rollback();
    console.error('AI Provider Menu Migration Error:', err);
    throw err;
  } finally {
    conn.release();
  }
}

if (require.main === module) {
  runAiProviderMenuMigration()
    .then((result) => {
      console.log('Migration finished successfully:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Fatal Migration Error:', err);
      process.exit(1);
    });
}
