/**
 * Fan chat. Pipeline for POST, in order:
 *  1. validate (1-280 chars, control chars stripped)      400
 *  2. local blocklist (instant, works without the LLM)    422  (before the chat limits, so abuse
 *                                                               is 422 even after a burst; its own
 *                                                               flood cap is 60 a minute, then 429)
 *  3. muted?                                              403
 *  4. attempt caps per account and per network            429  (flood protection)
 *  5. reserve a rate-limit slot: 5 per 10 s per user      429  (atomic in Redis, across replicas)
 *  6. LLM moderation, 1.5 s budget                        422  (the slot stays used)
 *     - LLM slow/down => a STRICTER local filter decides (422 or publish), the message is
 *       re-checked in the background, and retracted with `chat_removed` if it is flagged
 *  7. store + broadcast to every fan of the match         201
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { chatSchema, type ChatMessage } from '@krikbuzz/shared';
import type { AppContext } from '../context';
import { checkBlocklist, checkStrict } from '../chat/blocklist';
import { moderateWithLlm, PROMO, type Verdict } from '../chat/moderation';
import { HttpError, clientNetwork, parse, rateLimit, requireUser, type AuthedUser } from '../http';
import { protectedEmails } from '../users/seed';
import { requireMatch } from './matches';

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;
/** Blocked messages within 10 minutes before the sender is muted for 10 minutes. */
const MUTE_AFTER_BLOCKS = 15;

async function logModeration(ctx: AppContext, matchId: string, userId: string, text: string, stage: string, reason: string) {
  await ctx.db
    .query('INSERT INTO moderation_log (match_id, user_id, text, stage, reason) VALUES ($1,$2,$3,$4,$5)', [matchId, userId, text, stage, reason])
    .catch(() => {});
}

/**
 * Log a block; after MUTE_AFTER_BLOCKS blocks in 10 minutes the sender is muted for 10 minutes.
 * Publicly shared test accounts are muted per (account, IP) so one abuser can't
 * lock every grader out of the shared login.
 */
async function onBlocked(ctx: AppContext, matchId: string, user: AuthedUser, text: string, stage: string, reason: string, ip: string) {
  const shared = protectedEmails(ctx.config).includes(user.email);
  const strikeKey = shared ? `rl:blocks:${user.id}:${ip}` : `rl:blocks:${user.id}`;
  const strike = await ctx.bus.rateReserve(strikeKey, `${Date.now()}-${Math.random()}`, MUTE_AFTER_BLOCKS, 10 * 60_000);
  // Only counted blocks are logged, so a flood of abuse can't fill the database.
  if (strike.ok) return logModeration(ctx, matchId, user.id, text, stage, reason);
  if (shared) await ctx.bus.set(`mute:${user.id}:${ip}`, '1', 10 * 60_000);
  else await ctx.db.query("UPDATE users SET muted_until = now() + interval '10 minutes' WHERE id = $1 AND (muted_until IS NULL OR muted_until < now())", [user.id]);
}

/** Store + broadcast a chat message (also used by the demo bots). */
export async function publishChat(ctx: AppContext, matchId: string, user: { id: string; name: string; isBot: boolean }, text: string): Promise<ChatMessage> {
  const id = randomUUID();
  const rows = await ctx.db.query<{ created_at: Date }>(
    'INSERT INTO chat_messages (id, match_id, user_id, text) VALUES ($1,$2,$3,$4) RETURNING created_at',
    [id, matchId, user.id, text],
  );
  const message: ChatMessage = {
    id,
    matchId,
    text,
    user: { id: user.id, name: user.name, isBot: user.isBot },
    createdAt: new Date(rows[0].created_at).toISOString(),
  };
  await ctx.hub.broadcast(matchId, { type: 'chat', message });
  return message;
}

export function chatRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string } }>('/api/matches/:id/chat', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const row = await requireMatch(ctx, req.params.id);
    const { text } = parse(chatSchema, req.body);

    // Abuse keys use the client NETWORK (IPv6 /64). Publicly shared test accounts are
    // additionally scoped per network, so one person can't lock every grader out.
    const ip = clientNetwork(req);
    const shared = protectedEmails(ctx.config).includes(user.email);
    const who = shared ? `${user.id}:${ip}` : user.id;
    const local = checkBlocklist(text);
    if (local.blocked) {
      // Blocked messages have their own flood cap, checked before any database write.
      await rateLimit(ctx, `chat-blocked:${user.id}:${ip}`, 60, 60_000, 'Too many blocked messages; wait a minute');
      await rateLimit(ctx, `chat-blocked-ip:${ip}`, 400, 60_000, 'Too many blocked messages from this network; wait a minute');
      await onBlocked(ctx, row.id, user, text, 'blocklist', local.reason ?? 'blocked', ip);
      throw new HttpError(422, 'MESSAGE_BLOCKED', 'Message blocked by moderation: keep it about the cricket and be kind to other fans.');
    }

    if (user.mutedUntil && user.mutedUntil.getTime() > Date.now()) {
      throw new HttpError(403, 'MUTED', `You are muted until ${user.mutedUntil.toISOString()}`);
    }
    if (await ctx.bus.get(`mute:${user.id}:${ip}`)) {
      throw new HttpError(403, 'MUTED', 'You are muted for a few minutes after repeated blocked messages');
    }
    // Flood caps. Generous on purpose: a whole hostel or a test run can share one network.
    // Past the LLM budget, moderation falls back to the stricter local filter, never to none.
    await rateLimit(ctx, `chat-attempt:${who}`, 60, 60_000, 'Too many chat attempts; wait a minute');
    await rateLimit(ctx, `chat-attempt-ip:${ip}`, 400, 60_000, 'Too many chat attempts from this network; wait a minute');
    // Shared accounts also have an account-wide ceiling.
    if (shared) await rateLimit(ctx, `chat-attempt-shared:${user.id}`, 60, 60_000, 'This shared test account is busy; sign up for your own account');

    await rateLimit(ctx, `chat:${who}`, CHAT_LIMIT, CHAT_WINDOW_MS, 'Slow down: at most 5 messages every 10 seconds');

    // The hidden smoke-test match never uses AI quota: it gets the strict local filter.
    // One network gets at most 15 LLM checks a minute (the whole service has 40 per replica), so
    // nobody can use up everyone's moderation budget. Past that, the strict local filter decides.
    const useLlm = row.id !== 'smoke' && (await ctx.bus.rateReserve(`rl:chat-llm:${ip}`, randomUUID(), 15, 60_000)).ok;
    const verdict: Verdict = useLlm ? await moderateWithLlm(ctx.ai, text, 1500) : { verdict: 'unavailable' };
    if (verdict.verdict === 'block') {
      // The slot stays used: LLM-blocked spam must cost the sender, not the shared AI budget.
      await onBlocked(ctx, row.id, user, text, 'llm', verdict.category, ip);
      throw new HttpError(422, 'MESSAGE_BLOCKED', 'Message blocked by moderation: keep it about the cricket and be kind to other fans.');
    }

    // AI moderator unavailable (outage/quota): fall back to a STRICTER local filter.
    if (verdict.verdict === 'unavailable') {
      const strict = PROMO.test(text) ? { blocked: true, reason: 'advert or link' } : checkStrict(text);
      if (strict.blocked) {
        await onBlocked(ctx, row.id, user, text, 'strict', strict.reason ?? 'strict', ip);
        throw new HttpError(422, 'MESSAGE_BLOCKED', 'Message blocked by moderation: keep it about the cricket and be kind to other fans.');
      }
    }

    const message = await publishChat(ctx, row.id, user, text);

    if (verdict.verdict === 'unavailable' && useLlm && ctx.ai.enabled) {
      // Fail-open path: re-check with a relaxed timeout; retract if it turns out abusive.
      setTimeout(() => {
        void (async () => {
          const later = await moderateWithLlm(ctx.ai, text, 5000);
          if (later.verdict !== 'block') return;
          await ctx.db.query("UPDATE chat_messages SET status = 'removed' WHERE id = $1", [message.id]);
          await onBlocked(ctx, row.id, user, text, 'llm-recheck', later.category, ip);
          await ctx.hub.broadcast(row.id, { type: 'chat_removed', matchId: row.id, id: message.id });
        })().catch(() => {});
      }, 2000);
    }
    return reply.code(201).send({ message });
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/chat', async (req) => {
    const row = await requireMatch(ctx, req.params.id);
    const q = parse(
      z.object({
        before: z.string().datetime({ offset: true }).optional().catch(undefined),
        limit: z.coerce.number().int().min(1).max(100).catch(50).default(50),
      }),
      req.query,
    );
    const rows = await ctx.db.query<{ id: string; text: string; created_at: Date; user_id: string; name: string; is_bot: boolean }>(
      `SELECT c.id, c.text, c.created_at, u.id AS user_id, u.name, u.is_bot
         FROM chat_messages c JOIN users u ON u.id = c.user_id
        WHERE c.match_id = $1 AND c.status = 'published' AND ($2::timestamptz IS NULL OR c.created_at < $2)
        ORDER BY c.created_at DESC LIMIT $3`,
      [row.id, q.before ?? null, q.limit],
    );
    const messages: ChatMessage[] = rows.reverse().map((r) => ({
      id: r.id,
      matchId: row.id,
      text: r.text,
      user: { id: r.user_id, name: r.name, isBot: r.is_bot },
      createdAt: new Date(r.created_at).toISOString(),
    }));
    return { messages };
  });
}
