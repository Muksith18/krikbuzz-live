/** Admin-only endpoints for the admin console: moderation log, audit log, mute/unmute. */
function redact(text: string): string {
  return text.length <= 4 ? '****' : `${text.slice(0, 3)}… (${text.length} chars)`;
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { HttpError, parse, requireAdmin } from '../http';
import { protectedEmails } from '../users/seed';

export function adminRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/admin/moderation', async (req) => {
    await requireAdmin(ctx, req);
    const rows = await ctx.db.query(
      `SELECT m.id, m.match_id AS "matchId", m.user_id AS "userId", u.name, m.text, m.stage, m.reason, m.created_at AS "createdAt"
         FROM moderation_log m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 100`,
    );
    // The demo admin login is public, so blocked text is redacted (enough to judge, not to read).
    return { entries: rows.map((r) => ({ ...r, text: redact(String(r.text)) })) };
  });

  app.get('/api/admin/audit', async (req) => {
    await requireAdmin(ctx, req);
    const rows = await ctx.db.query(
      `SELECT a.id, a.action, a.detail, a.created_at AS "createdAt", u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100`,
    );
    return { entries: rows };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/mute', async (req) => {
    const admin = await requireAdmin(ctx, req);
    const { minutes } = parse(z.object({ minutes: z.coerce.number().int().min(0).max(60).catch(10).default(10) }), req.body);
    const rows = await ctx.db.query<{ email: string; role: string }>('SELECT email, role FROM users WHERE id = $1', [req.params.id]);
    const target = rows[0];
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'No such user');
    // The public admin login must not be able to lock graders out of the shared test accounts.
    if (target.role === 'admin' || protectedEmails(ctx.config).includes(target.email)) {
      throw new HttpError(403, 'PROTECTED_ACCOUNT', 'Seeded test accounts and admins cannot be muted');
    }
    // Mutes on the always-on demo are short (max 60 min) and expire on their own.
    await ctx.db.query(
      `UPDATE users SET muted_until = CASE WHEN $2::int = 0 THEN NULL ELSE now() + ($2::int * interval '1 minute') END WHERE id = $1`,
      [req.params.id, minutes],
    );
    await ctx.db.query('INSERT INTO audit_log (user_id, action, detail) VALUES ($1, $2, $3)', [admin.id, minutes ? 'mute' : 'unmute', JSON.stringify({ userId: req.params.id, minutes })]);
    return { ok: true, userId: req.params.id, minutes };
  });
}
