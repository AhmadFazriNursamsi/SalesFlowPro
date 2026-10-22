import { Router } from 'express';
import { pool } from '../db';
import { validateTargetTenant } from '../utils/scope';
import bcrypt from 'bcryptjs';
import { getAssignableRolesForTenant } from './roles.routes';

export const tenantUsersRoutes = Router();

const isRoleAssignable = async (pool: any, actorRoleId: string, actorTenantId: string | null, targetTenantId: string, roleId: string) => {
  const assignableRoleIds = await getAssignableRolesForTenant(pool, actorRoleId, actorTenantId, targetTenantId);
  return assignableRoleIds.includes(roleId);
};

tenantUsersRoutes.post('/', async (req: any, res: any) => {
  const actorRole = (req as any).userRole;
  const actorTenant = (req as any).userTenantId;
  const isPlatformUser = (req as any).isPlatformUser;
  const { email, password, name, roleId, teamId } = req.body;
  
  if ((!actorTenant && !isPlatformUser) || !actorRole) return res.status(401).json({ error: 'Unauthorized' });
  if (!email || !email.trim()) return res.status(400).json({ error: 'Email is required' });
  if (!password || password.trim().length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (!roleId || !roleId.trim()) return res.status(400).json({ error: 'Role is required' });

  try {
    const targetTenant = await validateTargetTenant(req, res, pool, actorTenant);
    if (targetTenant === false) return;

    const roleAssignable = await isRoleAssignable(pool, actorRole, actorTenant, targetTenant, roleId);
    if (!roleAssignable) {
      return res.status(403).json({ error: 'Role assignment not permitted for this organization.', code: 'ROLE_NOT_ASSIGNABLE' });
    }

    const connection = await pool.getConnection();
    await connection.beginTransaction();
    try {
    const trimmedEmail = email.trim().toLowerCase();
    const [existingUserRows]: any = await connection.query('SELECT * FROM users WHERE email = ? FOR UPDATE', [trimmedEmail]);
    
    let userId: string;

    if (existingUserRows.length > 0) {
      const existingUser = existingUserRows[0];
      userId = existingUser.id;

      if (existingUser.status === 'SUSPENDED') {
        await connection.rollback();
        return res.status(403).json({ error: 'User identity is suspended and cannot be added to an organization.', code: 'USER_SUSPENDED' });
      }

      const [existingMembershipRows]: any = await connection.query(
        'SELECT id FROM tenant_users WHERE tenantId = ? AND userId = ?',
        [targetTenant, userId]
      );

      if (existingMembershipRows.length > 0) {
        await connection.rollback();
        return res.status(409).json({ error: 'User is already a member of this tenant.', code: 'USER_ALREADY_MEMBER' });
      }
    } else {
      userId = `USR-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const passwordHash = await bcrypt.hash(password, 10);
      
      await connection.query(
        'INSERT INTO users (id, email, passwordHash, name, status, createdAt) VALUES (?, ?, ?, ?, ?, NOW())',
        [userId, trimmedEmail, passwordHash, name, 'ACTIVE']
      );
    }

    const tenantUserId = `TU-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    await connection.query(
      'INSERT INTO tenant_users (id, tenantId, userId, isPrimary, status, joinedAt) VALUES (?, ?, ?, ?, ?, NOW())',
      [tenantUserId, targetTenant, userId, existingUserRows.length === 0, 'ACTIVE']
    );

    const tenantUserRoleId = `TUR-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    await connection.query(
      'INSERT INTO tenant_user_roles (id, tenantUserId, roleId) VALUES (?, ?, ?)',
      [tenantUserRoleId, tenantUserId, roleId]
    );

    let resolvedTeamName = undefined;
    if (teamId) {
      const [teamRows]: any = await connection.query('SELECT id, name FROM teams WHERE id = ? AND tenantId = ?', [teamId, targetTenant]);
      if (teamRows.length === 0) {
        await connection.rollback();
        return res.status(400).json({ error: 'Invalid team selected.' });
      }
      resolvedTeamName = teamRows[0].name;
      
      const teamMemberId = `TM-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      await connection.query(
        'INSERT INTO team_members (id, teamId, tenantUserId, role, joinedAt) VALUES (?, ?, ?, ?, NOW())',
        [teamMemberId, teamId, tenantUserId, 'MEMBER']
      );
    }

    const [roleRows]: any = await connection.query('SELECT name FROM roles WHERE id = ?', [roleId]);
    const roleName = roleRows[0]?.name || '';

    await connection.commit();

    res.status(201).json({
      success: true,
      user: {
        id: userId,
        email: trimmedEmail,
        name,
        tenantId: targetTenant,
        tenantUserId,
        role: roleId,
        roleName,
        teamId: teamId || undefined,
        teamName: resolvedTeamName,
        status: 'ACTIVE'
      }
    });
    } catch (err: any) {
      await connection.rollback();
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'User is already a member of this tenant.', code: 'USER_ALREADY_MEMBER' });
      }
      console.error('Database transaction error in POST /api/tenant/users:', err.message);
      res.status(500).json({ error: 'Failed to create tenant user', code: 'INTERNAL_SERVER_ERROR' });
    } finally {
      connection.release();
    }
  } catch (err: any) {
    console.error('Error in POST /api/tenant/users:', err.message);
    res.status(500).json({ error: 'Failed to process user creation request', code: 'INTERNAL_SERVER_ERROR' });
  }
});
