import { randomInt, randomUUID } from 'node:crypto';
import { checkBlocklist } from '../chat/blocklist';
import type { FastifyInstance } from 'fastify';
import { loginSchema, signupSchema } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../auth/passwords';
import { isUniqueViolation } from '../db';
import { HttpError, clientIp, parse, publicUser, rateLimit, requireUser } from '../http';

export function authRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/api/auth/signup', async (req, reply) => {
    await rateLimit(ctx, `signup:${clientIp(req)}`, 1000, 10 * 60_000, 'Too many signups from this address');
    const body = parse(signupSchema, req.body);
    // Display names are public (chat, leaderboard): strip invisible characters, moderate them,
    // and never default to the email's local part (that would leak PII).
    const cleaned = (body.name ?? '').replace(/[\p{C}]/gu, '').trim();
    if (cleaned && checkBlocklist(cleaned).blocked) {
      throw new HttpError(400, 'NAME_NOT_ALLOWED', 'Please choose a different display name');
    }
    const name = cleaned || `Fan-${randomInt(1000, 10000)}`;
    const id = randomUUID();
    try {
      // role is NOT read from the body: every signup is a fan. Admins are seeded.
      await ctx.db.query('INSERT INTO users (id, email, name, password_hash, role) VALUES ($1,$2,$3,$4,$5)', [
        id,
        body.email,
        name,
        await hashPassword(body.password),
        'fan',
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      throw err;
    }
    const user = { id, email: body.email, name, role: 'fan' as const };
    const token = await ctx.tokens.sign({ sub: id, role: 'fan', tv: 0 });
    return reply.code(201).send({ token, user });
  });

  app.post('/api/auth/login', async (req) => {
    const body = parse(loginSchema, req.body);
    const ip = clientIp(req);
    // Failed-attempt limits: per (email, ip) so nobody can lock out a shared test
    // account from elsewhere, plus a per-ip cap against credential stuffing.
    const pairKey = `login:${body.email}:${ip}`;
    const ipKey = `login-ip:${ip}`;
    const m1 = await rateLimit(ctx, pairKey, 10, 15 * 60_000, 'Too many failed logins');
    const m2 = await rateLimit(ctx, ipKey, 50, 15 * 60_000, 'Too many failed logins');

    const rows = await ctx.db.query<{ id: string; email: string; name: string; role: 'fan' | 'admin'; password_hash: string; token_version: number; is_bot: boolean }>(
      'SELECT id, email, name, role, password_hash, token_version, is_bot FROM users WHERE email = $1',
      [body.email],
    );
    const u = rows[0];
    // Always run one scrypt so response time doesn't reveal whether the email exists.
    const ok = await verifyPassword(body.password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok || u.is_bot) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');

    // Success: the attempt doesn't count against the failure limits.
    await ctx.bus.rateRelease(`rl:${pairKey}`, m1);
    await ctx.bus.rateRelease(`rl:${ipKey}`, m2);
    const token = await ctx.tokens.sign({ sub: u.id, role: u.role, tv: u.token_version });
    return { token, user: publicUser(u) };
  });

  app.get('/api/auth/me', async (req) => {
    const user = await requireUser(ctx, req);
    return { user: publicUser(user) };
  });
}
