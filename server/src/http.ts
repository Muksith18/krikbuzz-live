/** Shared HTTP helpers: the one error shape, client IP, auth guards, rate limits. */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, type ZodType } from 'zod';
import type { PublicUser } from '@krikbuzz/shared';
import type { AppContext } from './context';

/** Every API error is `{ "error": "<message>", "code": "<CODE>" }`. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new HttpError(400, 'VALIDATION_ERROR', formatZod(r.error));
  return r.data;
}

export function formatZod(err: ZodError): string {
  return err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

export function errorBody(err: unknown): { status: number; body: { error: string; code: string }; headers: Record<string, string> } {
  if (err instanceof HttpError) return { status: err.status, body: { error: err.message, code: err.code }, headers: err.headers };
  if (err instanceof ZodError) return { status: 400, body: { error: formatZod(err), code: 'VALIDATION_ERROR' }, headers: {} };
  const e = err as { statusCode?: number; code?: string; message?: string };
  if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
    // Fastify's own client errors (malformed JSON, body too large, unsupported media type…)
    const code = e.statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : e.statusCode === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'BAD_REQUEST';
    return { status: e.statusCode, body: { error: e.message ?? 'Bad request', code }, headers: {} };
  }
  return { status: 500, body: { error: 'Internal server error', code: 'INTERNAL' }, headers: {} };
}

/**
 * The real client IP. Behind CloudFront every request comes from a CloudFront
 * address, so per-IP limits must use CloudFront-Viewer-Address ("ip:port").
 */
export function clientIp(req: FastifyRequest, originVerify: string | null = currentOriginVerify): string {
  // CloudFront-Viewer-Address is set by CloudFront itself. We only trust it when the
  // request also carries CloudFront's secret X-Origin-Verify header (constant-time
  // compare), i.e. it provably came through our distribution.
  const viewer = req.headers['cloudfront-viewer-address'];
  if (typeof viewer === 'string' && viewer.includes(':') && originVerify && safeEqual(req.headers['x-origin-verify'], originVerify)) {
    return viewer.slice(0, viewer.lastIndexOf(':'));
  }
  // Never trust a client-supplied X-Forwarded-For for rate limiting: use the socket peer.
  return req.socket.remoteAddress ?? req.ip;
}

/**
 * The client's network, for abuse-control keys: IPv4 as-is, IPv6 collapsed to its /64
 * (one subscriber usually owns a whole /64, so rotating addresses inside it won't help).
 */
export function clientNetwork(req: FastifyRequest): string {
  return networkOf(clientIp(req));
}

/** Expand an IPv6 address to 8 groups, then keep the /64. IPv4 (incl. IPv4-mapped) as-is. */
export function networkOf(raw: string): string {
  const ip = raw.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  if (!ip.includes(':')) return ip;
  const mapped = /^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1];
  const [headPart, tailPart] = ip.includes('::') ? ip.split('::') : [ip, null];
  const head = headPart ? headPart.split(':') : [];
  const tail = tailPart ? tailPart.split(':') : [];
  const missing = 8 - head.length - tail.length;
  const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail].map((g) => (Number.parseInt(g || '0', 16) || 0).toString(16));
  return `${groups.slice(0, 4).join(':')}::/64`;
}

let currentOriginVerify: string | null = null;
/** Called once at startup with config.originVerify. */
export function setOriginVerify(secret: string | null): void {
  currentOriginVerify = secret;
}

function safeEqual(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface AuthedUser extends PublicUser {
  isBot: boolean;
  isTest: boolean;
  mutedUntil: Date | null;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
  token_version: number;
  muted_until: Date | null;
  is_bot: boolean;
  is_test: boolean;
}

export function bearerToken(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

/** Resolve a token to the CURRENT user row (role is read from the DB, not trusted from the token). */
export async function userFromToken(ctx: AppContext, token: string | null): Promise<AuthedUser | null> {
  if (!token) return null;
  const claims = await ctx.tokens.verify(token);
  if (!claims) return null;
  const rows = await ctx.db.query<UserRow>(
    'SELECT id, email, name, role, token_version, muted_until, is_bot, is_test FROM users WHERE id = $1',
    [claims.sub],
  );
  const u = rows[0];
  if (!u || u.token_version !== claims.tv) return null; // revoked
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    isBot: u.is_bot,
    isTest: u.is_test,
    mutedUntil: u.muted_until ? new Date(u.muted_until) : null,
  };
}

export async function optionalUser(ctx: AppContext, req: FastifyRequest): Promise<AuthedUser | null> {
  return userFromToken(ctx, bearerToken(req));
}

export async function requireUser(ctx: AppContext, req: FastifyRequest): Promise<AuthedUser> {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'UNAUTHORIZED', 'Missing bearer token');
  const user = await userFromToken(ctx, token);
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired token');
  return user;
}

export async function requireAdmin(ctx: AppContext, req: FastifyRequest): Promise<AuthedUser> {
  const user = await requireUser(ctx, req);
  if (user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Admin role required');
  return user;
}

export function publicUser(u: PublicUser): PublicUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

/** Sliding-window rate limit; throws 429 with Retry-After. Returns the reserved member id. */
export async function rateLimit(ctx: AppContext, key: string, limit: number, windowMs: number, message = 'Too many requests'): Promise<string> {
  const member = randomUUID();
  const r = await ctx.bus.rateReserve(`rl:${key}`, member, limit, windowMs);
  if (!r.ok) {
    const secs = Math.max(1, Math.ceil(r.retryAfterMs / 1000));
    throw new HttpError(429, 'RATE_LIMITED', `${message}. Try again in ${secs}s.`, { 'Retry-After': String(secs) });
  }
  return member;
}

export function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  const { status, body, headers } = errorBody(err);
  for (const [k, v] of Object.entries(headers)) reply.header(k, v);
  return reply.code(status).send(body);
}
