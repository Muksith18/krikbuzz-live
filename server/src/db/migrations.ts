/**
 * Schema migrations, applied in order at startup under a Postgres advisory lock
 * (so two replicas starting together never race). Append only; never edit a
 * migration that has shipped.
 */
export const MIGRATIONS: Array<{ id: number; name: string; sql: string }> = [
  {
    id: 1,
    name: 'init',
    sql: `
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  token_version INTEGER NOT NULL DEFAULT 0,
  muted_until   TIMESTAMPTZ,
  is_bot        BOOLEAN NOT NULL DEFAULT FALSE,
  is_test       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  listed          BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order      INTEGER NOT NULL DEFAULT 100,
  simulated       BOOLEAN NOT NULL DEFAULT TRUE,
  last_seq        INTEGER NOT NULL DEFAULT 0,
  leader_epoch    BIGINT NOT NULL DEFAULT 0,
  current_game_no INTEGER NOT NULL DEFAULT 1,
  current_innings INTEGER NOT NULL DEFAULT 1,
  current_over    INTEGER NOT NULL DEFAULT 1,
  over_started    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE games (
  match_id   TEXT NOT NULL REFERENCES matches(id),
  game_no    INTEGER NOT NULL,
  team_a     TEXT NOT NULL,
  team_b     TEXT NOT NULL,
  start_seq  INTEGER NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ,
  result     TEXT,
  PRIMARY KEY (match_id, game_no)
);

-- Every delivery, keyed by its sequence number. 'data' holds the frozen Ball JSON.
CREATE TABLE balls (
  match_id   TEXT NOT NULL REFERENCES matches(id),
  seq        INTEGER NOT NULL,
  game_no    INTEGER NOT NULL,
  innings    INTEGER NOT NULL,
  over_no    INTEGER NOT NULL,
  data       JSONB NOT NULL,
  commentary TEXT,
  commentary_ai BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX balls_game_idx ON balls (match_id, game_no, innings, over_no);

CREATE TABLE predictions (
  id         TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  game_no    INTEGER NOT NULL,
  user_id    TEXT NOT NULL REFERENCES users(id),
  innings    INTEGER NOT NULL,
  over_no    INTEGER NOT NULL,
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  points     INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scored','void')),
  scored_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- one prediction per fan per over (per game of the looping demo match)
  UNIQUE (match_id, game_no, user_id, innings, over_no)
);
CREATE INDEX predictions_over_idx ON predictions (match_id, game_no, innings, over_no);
CREATE INDEX predictions_user_idx ON predictions (match_id, user_id);

CREATE TABLE over_results (
  match_id  TEXT NOT NULL,
  game_no   INTEGER NOT NULL,
  innings   INTEGER NOT NULL,
  over_no   INTEGER NOT NULL,
  runs      INTEGER NOT NULL,
  bucket    TEXT NOT NULL,
  ball_seq  INTEGER NOT NULL,
  scored_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game_no, innings, over_no)
);

CREATE TABLE chat_messages (
  id         TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_idx ON chat_messages (match_id, created_at DESC);

CREATE TABLE moderation_log (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  text       TEXT NOT NULL,
  stage      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    TEXT,
  match_id   TEXT NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE innings_summaries (
  match_id   TEXT NOT NULL,
  game_no    INTEGER NOT NULL,
  innings    INTEGER NOT NULL,
  headline   TEXT NOT NULL,
  highlights JSONB NOT NULL,
  ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
  ball_seq   INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game_no, innings)
);

CREATE TABLE ai_calls (
  id           BIGSERIAL PRIMARY KEY,
  purpose      TEXT NOT NULL,
  provider     TEXT NOT NULL,
  model        TEXT NOT NULL,
  latency_ms   INTEGER NOT NULL,
  ok           BOOLEAN NOT NULL,
  guard_result TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT NOT NULL,
  action     TEXT NOT NULL,
  detail     JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`,
  },
];
