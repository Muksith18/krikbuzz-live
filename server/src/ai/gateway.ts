/**
 * LLM gateway: one function, many providers, never trusted, never blocking.
 *
 *   Groq (fast, OpenAI-compatible)  ->  Gemini  ->  null (caller uses a template)
 *
 * - Every call has a hard timeout (AbortController).
 * - Per-provider circuit breaker: 3 consecutive failures -> skip it for 30 s.
 * - Per-purpose budget (requests/minute) so cheap features (commentary) can never
 *   starve important ones (Ask, moderation) of the free-tier quota.
 * - Every call is recorded in ai_calls (provider, latency, ok) for /status.
 */
import type { Config } from '../config';
import type { Db } from '../db';
import type { Bus } from '../bus';

export type Purpose = 'ask' | 'moderation' | 'summary' | 'commentary' | 'intent';
export type Tier = 'fast' | 'smart' | 'guard';

export interface CompleteRequest {
  purpose: Purpose;
  tier: Tier;
  system: string;
  user: string;
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs: number;
}

export interface CompleteResult {
  text: string;
  provider: 'groq' | 'gemini';
  model: string;
  latencyMs: number;
}

/** Returned as `text` when the provider's safety filter refused the content. */
export const SAFETY_BLOCKED = '__SAFETY_BLOCKED__';

class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    /** from Retry-After / x-ratelimit-reset headers, when the provider sends them */
    public retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

/** Parse "14m24s", "18.09s", "2h0m0s" or plain seconds into ms. */
function retryAfterOf(res: Response): number | null {
  const raw = res.headers.get('retry-after') ?? res.headers.get('x-ratelimit-reset-requests') ?? res.headers.get('x-ratelimit-reset-tokens');
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw) * 1000;
  let ms = 0;
  for (const [, n, u] of raw.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) ms += Number(n) * (u === 'h' ? 3600e3 : u === 'm' ? 60e3 : u === 's' ? 1e3 : 1);
  return ms || null;
}

/** Provider order per purpose (see takeDaily for why they differ). */
const CHAINS: Record<Purpose, Array<'groq' | 'gemini'>> = {
  // Gemini only: a 10-over block is bigger than Groq's free tokens-per-minute limit. The fallback is the line bank.
  commentary: ['gemini'],
  moderation: ['groq', 'gemini'],
  ask: ['groq', 'gemini'],
  intent: ['groq', 'gemini'],
  summary: ['gemini', 'groq'],
};

/** Requests per minute allowed per purpose (per instance). Ask > moderation > summary > commentary. */
const BUDGET_PER_MIN: Record<Purpose, number> = { ask: 20, intent: 10, moderation: 40, summary: 4, commentary: 6 };

interface Breaker {
  failures: number;
  openUntil: number;
}

export class AiGateway {
  /** One breaker per (provider, purpose): Ask failures can never switch moderation off. */
  private breakers = new Map<string, Breaker>();
  private breaker(p: 'groq' | 'gemini', purpose: Purpose): Breaker {
    const key = `${p}:${purpose}`;
    let b = this.breakers.get(key);
    if (!b) {
      b = { failures: 0, openUntil: 0 };
      this.breakers.set(key, b);
    }
    return b;
  }
  private window = new Map<Purpose, number[]>();
  stats = { calls: 0, ok: 0, failed: 0, skippedBudget: 0, skippedDaily: 0, byProvider: { groq: 0, gemini: 0 } as Record<string, number> };
  lastError: string | null = null;

  constructor(
    private config: Config,
    private db: Db | null,
    private fetchImpl: typeof fetch = fetch,
    private bus: Bus | null = null,
  ) {}

  get enabled(): boolean {
    return !!(this.config.groqApiKey || this.config.geminiApiKey);
  }

  private takeBudget(purpose: Purpose): boolean {
    const now = Date.now();
    const w = (this.window.get(purpose) ?? []).filter((t) => t > now - 60_000);
    if (w.length >= BUDGET_PER_MIN[purpose]) {
      this.window.set(purpose, w);
      return false;
    }
    w.push(now);
    this.window.set(purpose, w);
    return true;
  }

  /** Returns null when no provider is available, over budget, or every provider failed. */
  async complete(req: CompleteRequest): Promise<CompleteResult | null> {
    if (!this.enabled) return null;
    if (!this.takeBudget(req.purpose)) {
      this.stats.skippedBudget += 1;
      return null;
    }
    // Free tiers have small per-model DAILY quotas (Groq: 100 requests/day/model), so each
    // purpose has its own provider chain: commentary leans on Gemini, moderation has a
    // dedicated safety model, Ask uses the big model. Summaries try Gemini first so they leave it alone. Quotas never collide.
    const providers = CHAINS[req.purpose].filter((p) => (p === 'groq' ? this.config.groqApiKey : this.config.geminiApiKey));

    for (const p of providers) {
      const br = this.breaker(p, req.purpose);
      if (br.openUntil > Date.now()) continue;
      const started = Date.now();
      const model = this.modelFor(p, req.tier);
      if (!(await this.takeDaily(p, model, req.purpose))) {
        this.stats.skippedDaily += 1;
        continue;
      }
      try {
        this.stats.calls += 1;
        const text = p === 'groq' ? await this.callGroq(model, req) : await this.callGemini(model, req);
        // Only moderation understands a safety refusal; for anything else it means "no answer".
        if (text === SAFETY_BLOCKED && req.purpose !== 'moderation') return null;
        br.failures = 0;
        this.stats.ok += 1;
        this.stats.byProvider[p] = (this.stats.byProvider[p] ?? 0) + 1;
        const latencyMs = Date.now() - started;
        this.record(req.purpose, p, model, latencyMs, true);
        return { text, provider: p, model, latencyMs };
      } catch (err) {
        // Only outages trip the breaker (network, timeout, 429, 5xx). A 4xx caused by
        // one request's content must not let a user switch the provider off for everyone.
        const status = err instanceof ProviderError ? err.status : 0;
        if (status === 429) {
          // Rate limited: wait exactly as long as the provider says (per-minute limits are short,
          // daily ones long), capped at 30 min; 60 s when it doesn't say.
          const wait = err instanceof ProviderError && err.retryAfterMs ? err.retryAfterMs : 60_000;
          br.openUntil = Date.now() + Math.min(wait, 30 * 60_000);
        } else if (status === 0 || status >= 500) {
          br.failures += 1;
          if (br.failures >= 3) br.openUntil = Date.now() + 30_000;
        }
        this.stats.failed += 1;
        // Surfaced on /status so a retired model or bad key is visible immediately.
        // Fixed classification only (never raw exception text).
        const reason = err instanceof ProviderError ? `HTTP ${err.status}` : err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network error';
        this.lastError = `${p}/${model}: ${reason} at ${new Date().toISOString()}`;
        this.record(req.purpose, p, model, Date.now() - started, false);
      }
    }
    return null;
  }

  private modelFor(p: 'groq' | 'gemini', tier: Tier): string {
    if (p === 'gemini') return this.config.geminiModel;
    if (tier === 'guard') return this.config.groqModelGuard ?? this.config.groqModelFast;
    return tier === 'smart' ? this.config.groqModelSmart : this.config.groqModelFast;
  }

  /**
   * Global (all replicas, via Redis) daily request cap per model, kept just under the
   * provider's free-tier limit, plus a separate daily cap for commentary so it can
   * never use up the quota that moderation and Ask need.
   */
  private async takeDaily(p: 'groq' | 'gemini', model: string, purpose: Purpose): Promise<boolean> {
    if (!this.bus) return true;
    const day = new Date().toISOString().slice(0, 10);
    try {
      if (purpose === 'commentary') {
        const used = await this.bus.incr(`ai:day:${day}:commentary`);
        if (used > this.config.aiDailyCapCommentary) return false;
      }
      // A slice of each model's daily quota is reserved for moderation, so Ask/commentary
      // traffic (which anonymous users can drive) can never leave chat unmoderated.
      const full = p === 'groq' ? this.config.aiDailyCapGroq : this.config.aiDailyCapGemini;
      if (purpose !== 'moderation') {
        // Non-moderation traffic has its own counter, checked BEFORE touching the shared
        // total, so rejected Ask/commentary requests can never eat the moderation reserve.
        const other = await this.bus.incr(`ai:day:${day}:${p}:${model}:other`);
        if (other > Math.floor(full * 0.7)) return false;
      }
      const n = await this.bus.incr(`ai:day:${day}:${p}:${model}`);
      return n <= full;
    } catch {
      return true; // Redis hiccup: let the provider's own limit decide
    }
  }

  /** Today's usage per model, for /status. */
  async dailyUsage(): Promise<Record<string, number>> {
    if (!this.bus) return {};
    const day = new Date().toISOString().slice(0, 10);
    const out: Record<string, number> = {};
    const keys = [
      `groq:${this.config.groqModelFast}`,
      `groq:${this.config.groqModelSmart}`,
      `groq:${this.config.groqModelGuard ?? this.config.groqModelFast}`,
      `gemini:${this.config.geminiModel}`,
      'commentary',
    ];
    for (const k of keys) out[k] = Number((await this.bus.get(`ai:day:${day}:${k}`).catch(() => null)) ?? 0);
    return out;
  }

  private async callGroq(model: string, req: CompleteRequest): Promise<string> {
    const res = await this.timed(req.timeoutMs, (signal) =>
      this.fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.groqApiKey}` },
        body: JSON.stringify({
          model,
          temperature: req.temperature ?? 0.4,
          // gpt-oss models reason before answering: keep it short and hidden, and leave
          // token headroom for it so the visible answer is never cut off.
          ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : {}),
          max_tokens: (req.maxTokens ?? 300) + (model.startsWith('openai/gpt-oss') ? 400 : 0),
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        }),
      }),
    );
    if (!res.ok) throw new ProviderError(`groq ${res.status}`, res.status, retryAfterOf(res));
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new ProviderError('groq empty', 422);
    return text.trim();
  }

  private async callGemini(model: string, req: CompleteRequest): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await this.timed(req.timeoutMs, (signal) =>
      this.fetchImpl(url, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.config.geminiApiKey! },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig: {
            temperature: req.temperature ?? 0.4,
            maxOutputTokens: (req.maxTokens ?? 300) + 500,
            // Gemini 3 models think by default (slow); keep it minimal for a fallback.
            thinkingConfig: { thinkingLevel: 'low' },
            ...(req.json ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      }),
    );
    if (!res.ok) throw new ProviderError(`gemini ${res.status}`, res.status, retryAfterOf(res));
    const data = (await res.json()) as {
      promptFeedback?: { blockReason?: string };
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
    };
    // A content-safety refusal is an answer ("this is unsafe"), not an outage.
    const finish = data.candidates?.[0]?.finishReason ?? '';
    if (data.promptFeedback?.blockReason || ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(finish)) return SAFETY_BLOCKED;
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('');
    // An empty reply is content-related, not an outage: status 422 never trips the breaker.
    if (!text) throw new ProviderError('gemini empty', 422);
    return text.trim();
  }

  private async timed(ms: number, fn: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      return await fn(ctrl.signal);
    } finally {
      clearTimeout(t);
    }
  }

  private record(purpose: Purpose, provider: string, model: string, latencyMs: number, ok: boolean, guard?: string): void {
    if (!this.db) return;
    void this.db
      .query('INSERT INTO ai_calls (purpose, provider, model, latency_ms, ok, guard_result) VALUES ($1,$2,$3,$4,$5,$6)', [
        purpose,
        provider,
        model,
        latencyMs,
        ok,
        guard ?? null,
      ])
      .catch(() => {});
  }

  /** Record the outcome of the grounding guard for an AI text (for /status and evals). */
  recordGuard(purpose: Purpose, passed: boolean): void {
    this.record(purpose, 'guard', 'groundingGuard', 0, passed, passed ? 'pass' : 'fail');
  }

  status() {
    return {
      enabled: this.enabled,
      providers: { groq: !!this.config.groqApiKey, gemini: !!this.config.geminiApiKey },
      openBreakers: [...this.breakers.entries()].filter(([, b]) => b.openUntil > Date.now()).map(([k]) => k),
      models: { fast: this.config.groqModelFast, smart: this.config.groqModelSmart, gemini: this.config.geminiModel },
      lastError: this.lastError,
      stats: this.stats,
    };
  }
}

/** Extract the first JSON object from an LLM reply (models sometimes wrap it in prose/fences). */
export function parseJsonReply<T>(text: string): T | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
