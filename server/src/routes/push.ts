/**
 * Bonus: Web Push notifications for wickets.
 *  - Fans subscribe from the browser (VAPID). Anonymous fans may subscribe too.
 *  - Only real push-service endpoints are accepted (the server POSTs to the endpoint,
 *    so arbitrary URLs would be an SSRF hole).
 *  - The simulator leader sends at most one wicket push per 30 s; dead subscriptions
 *    (404/410) are deleted.
 */
import type { FastifyInstance } from 'fastify';
import webpush from 'web-push';
import { z } from 'zod';
import type { Ball } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { HttpError, clientNetwork, optionalUser, parse, rateLimit } from '../http';

const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^android\.googleapis\.com$/];

/**
 * Returns the normalised endpoint if it is a real browser push service URL, else null.
 * The RAW authority must already be a plain hostname (no %-escapes, backslashes, ports,
 * credentials), so the validator and the HTTP client can never disagree about the host.
 */
export function normaliseEndpoint(endpoint: string): string | null {
  if (!/^https:\/\/[a-z0-9.-]+\/[^\s\\]*$/i.test(endpoint)) return null;
  try {
    const u = new URL(endpoint);
    const ok = u.protocol === 'https:' && u.port === '' && !u.username && !u.password && PUSH_HOSTS.some((re) => re.test(u.hostname));
    return ok ? u.href : null;
  } catch {
    return null;
  }
}

export const isAllowedEndpoint = (endpoint: string) => normaliseEndpoint(endpoint) !== null;

const subSchema = z.object({
  matchId: z.string().trim().min(1).max(40).catch('demo').default('demo'),
  subscription: z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({
      // Uncompressed P-256 public key (65 bytes, 0x04 prefix) and a 16-byte auth secret.
      p256dh: z
        .string()
        .max(200)
        .refine((s) => {
          const b = Buffer.from(s, 'base64url');
          return b.length === 65 && b[0] === 4;
        }, 'invalid p256dh'),
      auth: z
        .string()
        .max(100)
        .refine((s) => Buffer.from(s, 'base64url').length === 16, 'invalid auth'),
    }),
  }),
});

export function pushConfigured(ctx: AppContext): boolean {
  return !!(ctx.config.vapidPublicKey && ctx.config.vapidPrivateKey);
}

export function pushRoutes(app: FastifyInstance, ctx: AppContext): void {
  if (pushConfigured(ctx)) webpush.setVapidDetails(ctx.config.vapidSubject, ctx.config.vapidPublicKey!, ctx.config.vapidPrivateKey!);

  app.get('/api/push/vapid', async () => ({ publicKey: ctx.config.vapidPublicKey, enabled: pushConfigured(ctx) }));

  app.post('/api/push/subscribe', async (req, reply) => {
    if (!pushConfigured(ctx)) throw new HttpError(503, 'PUSH_UNAVAILABLE', 'Push notifications are not configured');
    await rateLimit(ctx, `push:${clientNetwork(req)}`, 20, 60_000);
    const body = parse(subSchema, req.body);
    const endpoint = normaliseEndpoint(body.subscription.endpoint);
    if (!endpoint) throw new HttpError(400, 'INVALID_ENDPOINT', 'Not a browser push service endpoint');
    const user = await optionalUser(ctx, req);
    await ctx.db.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, match_id, p256dh, auth) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, match_id = EXCLUDED.match_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, created_at = now()`,
      [endpoint, user?.id ?? null, body.matchId, body.subscription.keys.p256dh, body.subscription.keys.auth],
    );
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/push/unsubscribe', async (req) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    await ctx.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    return { ok: true };
  });
}

/** Visible on /status so push delivery can be checked live. */
export const pushStats = { wickets: 0, throttled: 0, sent: 0, failed: 0, lastError: null as string | null, lastSentAt: null as string | null };

const fanOutRunning = new Set<string>();

/** Leader-only: push a wicket alert to subscribers of the match (max one per 30 s). */
export async function pushWicket(ctx: AppContext, ball: Ball): Promise<number> {
  if (!pushConfigured(ctx) || !ball.isWicket || !ball.wicket) return 0;
  const gate = await ctx.bus.rateReserve(`rl:push-wicket:${ball.matchId}`, String(ball.seq), 1, 30_000);
  pushStats.wickets += 1;
  if (!gate.ok) {
    pushStats.throttled += 1;
    return 0;
  }
  const payload = JSON.stringify({
    title: `Wicket! ${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets}`,
    body: `${ball.wicket.playerOut} is out (${ball.wicket.kind}), bowled by ${ball.bowler}. ${ball.score.overs} overs.`,
    url: `/match/${ball.matchId}`,
    tag: `wicket-${ball.matchId}`,
  });
  // Stream through ALL subscriptions page by page (keyset on endpoint): each page is sent
  // and discarded, so memory stays bounded and nobody is ever dropped by a cap.
  if (fanOutRunning.has(ball.matchId)) return 0; // one fan-out per match at a time
  fanOutRunning.add(ball.matchId);
  const deadline = Date.now() + 25_000; // finish before the next alert may start
  let sent = 0;
  try {
  for (let after = ''; Date.now() < deadline; ) {
    const page = await ctx.db.query<{ endpoint: string; p256dh: string; auth: string }>(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1 AND endpoint > $2 ORDER BY endpoint LIMIT 500',
      [ball.matchId, after],
    );
    if (!page.length) break;
    after = page[page.length - 1].endpoint;
    sent += await sendPage(ctx, page, payload);
    if (page.length < 500) break;
  }
  } finally {
    fanOutRunning.delete(ball.matchId);
  }
  pushStats.sent += sent;
  if (sent) pushStats.lastSentAt = new Date().toISOString();
  return sent;
}

/** Send one page of subscriptions, 25 at a time. Permanent failures delete the subscription. */
async function sendPage(ctx: AppContext, subs: Array<{ endpoint: string; p256dh: string; auth: string }>, payload: string): Promise<number> {
  let sent = 0;
  for (let i = 0; i < subs.length; i += 25) {
    await Promise.all(
      subs.slice(i, i + 25).map(async (s) => {
        try {
          // Re-validate stored rows before every send (defence in depth against old/bad rows).
          const endpoint = normaliseEndpoint(s.endpoint);
          if (!endpoint) return;
          await webpush.sendNotification({ endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60, urgency: 'high', timeout: 5000 });
          sent += 1;
        } catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          pushStats.failed += 1;
          pushStats.lastError = `push service HTTP ${code ?? 'network'} at ${new Date().toISOString()}`;
          // Only 'gone' (404/410) deletes a subscription. A 401/403 usually means OUR VAPID
          // config is wrong, and deleting on it would wipe every fan's subscription.
          if (code === 404 || code === 410) {
            await ctx.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [s.endpoint]);
          }
        }
      }),
    );
  }
  return sent;
}
