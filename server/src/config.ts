import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

/** All configuration comes from environment variables (SSM-backed in production). */
export interface Config {
  port: number;
  env: string;
  instanceId: string;
  databaseUrl: string | null;
  pgliteDir: string | null;
  redisUrl: string | null;
  jwtSecret: string;
  simSeedSecret: string;
  simEnabled: boolean;
  simIntervalMs: number;
  adminEmail: string;
  adminPassword: string;
  fanPassword: string;
  groqApiKey: string | null;
  geminiApiKey: string | null;
  groqModelFast: string;
  groqModelSmart: string;
  groqModelGuard: string | null;
  /** Daily request caps (free tiers): per Groq model, per Gemini model, and for commentary overall. */
  aiDailyCapGroq: number;
  aiDailyCapGemini: number;
  aiDailyCapCommentary: number;
  geminiModel: string;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string;
  webDist: string | null;
  /** Secret CloudFront adds to every origin request; proves a request came through CloudFront. */
  originVerify: string | null;
  botsEnabled: boolean;
}

const opt = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProd = env.NODE_ENV === 'production';
  const jwtSecret = opt(env.JWT_SECRET) ?? (isProd ? '' : 'dev-only-jwt-secret-dev-only-jwt-secret');
  if (isProd && (jwtSecret.length < 32 || /^(change-me|dev-only)/.test(jwtSecret))) {
    throw new Error('JWT_SECRET must be a random value of at least 32 characters in production');
  }
  // Fail closed in production: no built-in default secrets or passwords.
  if (isProd) {
    for (const key of ['SIM_SEED_SECRET', 'ADMIN_PASSWORD', 'FAN_PASSWORD'] as const) {
      const v = opt(env[key]);
      if (!v || v.length < 12 || v.startsWith('change-me')) throw new Error(`${key} must be set (12+ chars) in production`);
    }
  }
  return {
    port: Number(env.PORT ?? 8080),
    env: env.NODE_ENV ?? 'development',
    instanceId: opt(env.INSTANCE_ID) ?? `${hostname()}-${randomUUID().slice(0, 6)}`,
    databaseUrl: opt(env.DATABASE_URL),
    pgliteDir: opt(env.PGLITE_DIR) ?? (isProd ? null : './.data/pglite'),
    redisUrl: opt(env.REDIS_URL),
    jwtSecret,
    simSeedSecret: opt(env.SIM_SEED_SECRET) ?? 'dev-only-sim-seed',
    simEnabled: (env.SIM_ENABLED ?? 'true') !== 'false',
    simIntervalMs: Math.min(2500, Math.max(300, Number(env.SIM_INTERVAL_MS ?? 2200))),
    adminEmail: (opt(env.ADMIN_EMAIL) ?? 'admin@krikbuzz.test').toLowerCase(),
    adminPassword: opt(env.ADMIN_PASSWORD) ?? 'admin-dev-password',
    fanPassword: opt(env.FAN_PASSWORD) ?? 'fan-dev-password',
    groqApiKey: opt(env.GROQ_API_KEY),
    geminiApiKey: opt(env.GEMINI_API_KEY),
    groqModelFast: opt(env.GROQ_MODEL_FAST) ?? 'openai/gpt-oss-20b',
    groqModelSmart: opt(env.GROQ_MODEL_SMART) ?? 'openai/gpt-oss-120b',
    groqModelGuard: opt(env.GROQ_MODEL_GUARD) ?? 'openai/gpt-oss-safeguard-20b',
    aiDailyCapGroq: Number(env.AI_DAILY_CAP_GROQ ?? 95),
    aiDailyCapGemini: Number(env.AI_DAILY_CAP_GEMINI ?? 900),
    aiDailyCapCommentary: Number(env.AI_DAILY_CAP_COMMENTARY ?? 400),
    geminiModel: opt(env.GEMINI_MODEL) ?? 'gemini-3.5-flash-lite',
    vapidPublicKey: opt(env.VAPID_PUBLIC_KEY),
    vapidPrivateKey: opt(env.VAPID_PRIVATE_KEY),
    vapidSubject: opt(env.VAPID_SUBJECT) ?? 'mailto:admin@krikbuzz.test',
    webDist: opt(env.WEB_DIST),
    originVerify: opt(env.ORIGIN_VERIFY),
    botsEnabled: (env.BOTS_ENABLED ?? 'true') !== 'false',
  };
}
