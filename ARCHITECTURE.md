# Architecture

## System diagram

```mermaid
flowchart LR
  subgraph Clients
    F[Fans: React PWA<br/>mobile-first]
    T[Graders / load tests]
  end
  F -- HTTPS + WSS --> CF
  T -- HTTPS + WSS --> CF
  CF["CloudFront (HTTPS + WSS)<br/>API and WebSocket: not cached<br/>static assets: cached"]
  CF -- HTTP + X-Origin-Verify<br/>SG: CloudFront prefix list only --> CAD
  subgraph EC2["EC2 t4g.medium (ap-south-1), Docker Compose"]
    CAD[Caddy<br/>least_conn, health 1 s]
    A1[app-1<br/>Fastify + ws + SPA]
    A2[app-2<br/>Fastify + ws + SPA]
    R[(Redis<br/>pub/sub, ring buffer,<br/>locks, rate limits)]
    P[(Postgres 16<br/>users, balls, predictions,<br/>chat, summaries)]
    CAD --> A1 & A2
    A1 <--> R
    A2 <--> R
    A1 --> P
    A2 --> P
  end
  EC2 -. "LLM (timeouts, breakers)" .-> G[Gemini and Groq]
  EC2 -. "wicket push (leader only)" .-> WP[Browser push services]
  P -. nightly pg_dump .-> S3[(S3 backups)]
```

**One Node service** serves the SPA, `/api` and `/ws` from one origin, so the app needs no cross-origin requests. It runs as **2 replicas** behind Caddy (G1). Each replica holds its own WebSocket fans; a ball bowled by the leader on app-1 reaches fans on app-2 through **Redis pub/sub**.

## How a ball flows (M2 + M3)

```mermaid
sequenceDiagram
  participant L as Simulator leader (app-1)
  participant PG as Postgres
  participant R as Redis
  participant H1 as Hub app-1
  participant H2 as Hub app-2
  participant F as Fans
  L->>L: nextBall(state, HMAC rng(seq)), commentary = cached AI line or pre-written line
  L->>PG: One transaction: fenced UPDATE of matches.last_seq, then INSERT the ball
  L->>R: RPUSH to the ring buffer (keep 2000), then PUBLISH the ball JSON on ev:demo
  R-->>H1: ball
  R-->>H2: ball
  H1->>F: same serialized buffer to every socket (p50 under 50 ms)
  H2->>F: same serialized buffer to every socket
  L->>PG: After-ball hooks, leader only: score the over, bots, wicket push, innings summary
```

- **Fencing:** the `UPDATE` only matches `WHERE last_seq = $expected AND leader_epoch <= $epoch`. If it matches no row, another leader is ahead, and nothing is written.
- **Sequencing:** `seq` comes from the fenced `UPDATE … RETURNING`, so it is unique and strictly increasing per match, forever. It never resets between looping games; `game_no` increments instead.
- **The match page's extra stats** (key stats, over summaries, graphs) are counted in the browser from the same balls (`web/src/lib/matchStats.ts`) and tested against the server's scorecard.
- **The scoreboard is derived, never stored.** `applyBall()` folds balls into a state (runs, wickets, legal-ball overs, run rate, cards, partnerships). Property tests over 40 seeded games prove that Σ runs = score, that the number of legal balls matches the overs, and so on.
- **Leader election:** Redis `SET NX PX 500`, renewed every 100 ms. On acquire, `INCR sim:epoch` gives the leader its epoch, which works as a **fencing token**: a paused or zombie leader can never write a ball (tests cover `kill -9` and the zombie case).
- **Cadence:** every 2.2 s, scheduled from the previous due time so it doesn't drift. Worst case on a hard crash: 2.2 + 0.5 + 0.05 ≈ **2.8 s**, under the required 3 s.
- **HMAC RNG:** `rng(seq) = HMAC(secret, match|game|seq)`. It is deterministic, so a new leader continues the exact same match. It is also secret, so fans can't compute future balls from the public code.

## Reconnect replay (the walkthrough question)

1. The socket is registered as **replaying**, so live events are buffered instead of lost.
2. The hub reads every ball with seq > `since`, from the Redis ring buffer if it is **contiguous**, otherwise from Postgres.
3. It sends them in order, in chunks of 200, waiting for the socket buffer to drain between chunks.
4. It flushes the buffered live events, skipping any seq already sent.
5. It sends `replay_done` and switches the socket to live.

Because the socket is registered **before** the history is read, no ball can fall into a gap between replay and live. The client keeps `lastSeq` and reconnects with exponential backoff and full jitter. It drops duplicates, and if it ever sees a hole it backfills it over REST. The server also repairs holes caused by lost pub/sub messages by reading them from the DB.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  matches ||--o{ chat_messages : has
  matches ||--o{ games : loops
  matches ||--o{ balls : "seq (PK match_id, seq)"
  games ||--o{ balls : game_no
  matches ||--o{ predictions : "UNIQUE(match, game, user, innings, over)"
  matches ||--o{ over_results : "PK(match, game, innings, over)"
  matches ||--o{ innings_summaries : "PK(match, game, innings)"
  users {
    text id PK
    text email UK
    text name
    text password_hash
    text role
    int token_version
    timestamptz muted_until
    bool is_bot
    bool is_test
  }
  matches {
    text id PK
    int last_seq
    bigint leader_epoch
    int current_game_no
    int current_innings
    int current_over
    bool over_started
  }
  balls {
    text match_id PK
    int seq PK
    int game_no
    int innings
    int over_no
    jsonb data
    text commentary
  }
  games {
    text match_id PK
    int game_no PK
    text team_a
    text team_b
    int start_seq
    timestamptz ended_at
    text result
  }
  predictions {
    text id PK
    text match_id FK
    text user_id FK
    int game_no
    int innings
    int over_no
    text bucket
    int points
    text status
  }
  over_results {
    text match_id PK
    int game_no PK
    int innings PK
    int over_no PK
    int runs
    text bucket
    int ball_seq
  }
  chat_messages {
    text id PK
    text match_id FK
    text user_id FK
    text text
    text status
  }
  innings_summaries {
    text match_id PK
    int game_no PK
    int innings PK
    text headline
    jsonb highlights
    bool ai_generated
  }
```

Other tables: `moderation_log`, `push_subscriptions`, `ai_calls` (provider, latency, guard result), `audit_log` (admin actions), `schema_migrations`.

## Predictions (M4)

- **Lock:** the prediction transaction reads the `matches` row with `FOR SHARE`, which serialises it with the simulator's fenced ball `UPDATE`. A pick can't slip in after the over's first ball has committed.
- **One pick per over:** a unique index, safe even for simultaneous requests (tested with 6 parallel posts: exactly one 201 and five 409s).
- **Scoring:** once the over ends (or the innings ends early), the runs conceded map to a bucket: exact = 10 points, adjacent = 3. This is **idempotent** through the `over_results` primary key, so a failover can't score an over twice. Picks for overs that are never bowled become `void`.
- The leaderboard is a SQL `SUM(points)` with `RANK()`, pushed to fans after every over.

## AI (M6, G2): how the AI is stopped from inventing stats

- **A single gate, `groundingGuard(text, facts)`, checks every AI sentence:**
  - every number, including number words, ordinals, "century" and "fifty", must be in the facts, **and count the right thing**: "9 off 21 balls" fails when the facts say 21 off 9;
  - every capitalised name must be a player or team from the facts;
  - event words must match what happened ("wicket" only on a wicket, "six" only on a six).

  Anything that fails is replaced by a **template answer** (Ask, summaries) or a **pre-written line** (commentary).
- **Commentary:** the simulator is deterministic (same seed, same state, same balls), so the leader works out the next **10 overs** and asks the LLM for all their lines in **one call**, about 33 s before the current block runs out. Each line is guarded against **that ball's facts only** and cached with the ball's **signature**. At bowling time the line is a cache lookup (capped at 50 ms), so the feed never waits for the LLM. If an admin inject changes a ball, the signature no longer matches: the rest of the block is dropped and planned again, at most once a minute. Planned balls go only to the LLM provider and our own cache; fans get nothing about a ball until it is bowled. With no AI line ready, a bank of lines written by AI ahead of time is used.
- **Ask:**
  1. Any word that is neither match vocabulary nor one of this game's names ("Kohli", "Pakistan") stops the regex router from answering. Otherwise it maps the question to one of 27 whitelisted intents. The LLM classifier is only a fallback for unclear questions: it can only pick from the same list, and code refuses if the person it names isn't in this game.
  2. Code computes the facts from the folded scorecard.
  3. A template answer is built.
  4. Optionally, the LLM rephrases it. It sees **only the intent and the facts, never the user's raw question**, and its output must pass the guard.
  5. Out-of-scope questions and prompt injections get one fixed refusal that contains no numbers.
- **Moderation:**
  1. A local blocklist runs first, instantly, and works with no LLM. It handles leetspeak, Hinglish, confusable letters, and a cricket-slang allowlist.
  2. The atomic rate limit is applied (5 messages per 10 s).
  3. The LLM checks the message against an explicit written policy, with a 1.5 s budget and at most 15 checks a minute per network. If the LLM is unavailable, a **stricter local filter** decides. If the LLM was slow or down, the published message is re-checked in the background and retracted with `chat_removed` if it is flagged.
- **Quotas (free tiers):**
  - per-purpose provider chains (commentary: Gemini only, because a 10-over block is too big for Groq's free tokens-per-minute limit; summaries: Gemini first; moderation: its own safety model; Ask: `gpt-oss-120b`);
  - Redis-held daily caps per model, with a share reserved for moderation;
  - 429 back-off that honours the provider's reset headers;
  - AI commentary and summaries only while fans are watching.
- **Fictional players and teams**, so a model has no real career stats to leak.
- The evals (`tests/ai-evals`) use a scripted LLM to prove: hallucinated numbers and names are rejected, questions about people or matches outside the data are refused, prompt injections fail, and every template and pre-written line passes the guard.

## Trade-offs (honest)

| Decision | Why | Cost |
|---|---|---|
| 2 replicas on **one** EC2 host | Demonstrates horizontal fan-out over Redis (G1) at about $30/month for 5 weeks of uptime | The host, Redis and Postgres are single points of failure. The production path is an ALB + ASG across AZs, ElastiCache and RDS Multi-AZ; the code needs no change because it already uses Redis + Postgres. |
| CloudFront to origin over HTTP | A VPC origin would need a NAT gateway; Let's Encrypt can't validate an origin that only CloudFront may reach | Mitigated: the origin accepts only CloudFront IPs (managed prefix list) plus a secret header (checked by Caddy **and** the app). The hop stays within the AWS region. |
| Leaderboard computed in SQL each time | Correct by construction, cheap at this scale | At very large scale, cache the top 100 and per-user rank (Redis ZSET). |
| Replay window of 2000 balls on the socket | Bounds the memory and time a single reconnect can cost | Only the current and previous game are kept; anything older is announced with `resync`. |
| Simulated match, not a real feed | The brief asks for a built simulator; it is deterministic and testable | Fictional players (also a grounding safeguard). |
| Pre-written AI lines when the LLM quota is gone, instead of a local model | A t4g.medium sustains only 20% of each CPU core and already runs 2 replicas, Postgres and Redis; a model writing 27 lines a minute would compete with the live feed | Less variety than live AI lines. |

## What breaks first at 100,000 fans (in order)

1. **LLM quota for Ask and moderation.** It's per-request, so it scales with users, not balls. Fixes:
   - answer cache keyed by `(intent, args, ballSeq)` (already in place), so 100k people asking "top scorer?" cost at most one LLM call per ball on each replica;
   - deterministic templates as the default;
   - moderation sampling plus the blocklist;
   - a paid tier with batching.
2. **Chat fan-out, which grows as N².** 100k fans each sending 1 message a minute means about 1.7k messages/s × 100k recipients. Fixes:
   - shard chat into rooms of about 1k fans;
   - slow mode;
   - show a sample to everyone and full chat to friends only.
3. **Sockets per node.** Measured on one t4g.medium: 1000 clients at p99 174 ms from inside AWS (309 ms from a laptop), still well under 1 s. At about 20-30k sockets per node, the limits become memory (about 30-50 KB per socket), file descriptors and event-loop send time. Fixes:
   - horizontal WebSocket tier behind a load balancer (this code already shares state through Redis);
   - raise ulimits;
   - per-instance connection cap with a "busy" redirect.
4. **Reconnect storm after a deploy or network blip.** 100k clients replaying at once. Already mitigated:
   - jittered backoff on the client;
   - ring-buffer replay (no DB read);
   - follower-first rolling restarts.

   Next steps: stagger connection drains, and serve replays from a read replica.
5. **Prediction writes at each over boundary**, a burst of writes in about 14 s. Fixes: batch inserts through a Redis queue; score with one UPDATE per over (already the case).
6. **Postgres connections:** 10 per replica. Fix: PgBouncer plus a read replica for history and leaderboards.

The ball pipeline itself is not the bottleneck: one ball every 2.2 s is one DB write and one pub/sub publish, whatever the number of fans.
