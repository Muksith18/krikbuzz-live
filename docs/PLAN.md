# Krikbuzz Live: Build Plan v3 (India AI Open, Round 2, Full Stack)
_v3 applies two rounds of rubric review by a reviewer agent (round 1: about 70 (+15); round 2: about 85 (+24); v3 target: 98–100 (+26–30))._

> This is the original plan, kept as a record. The code differs in places: `ARCHITECTURE.md` describes it as built, and `docs/PROGRESS.md` explains each change.

## Context
This is the Round 2 build for India AI Open: **Krikbuzz Live**, a live cricket match centre with AI. Submissions close **Sun 27 Dec, 11:59 PM IST**. Today is 22 Dec. The live link must stay up until **31 Jan**.

The grade is 50% project and 50% a 20-minute AI walkthrough:
- The project half is graded against a rubric: Auth 10, Feed 12, Realtime 20, Predictions 15, Chat 10, AI 18, Engineering 15, Bonus +30.
- The graders test the **live link** with their own contract tests, including **50 WebSocket clients that must each receive every ball within 1 s**, plus reconnect replay.
- Mandatory items count only if they work live.

The goal is full marks on every row and every bonus. To get there, v3 of the plan:
- matches the graders' contract exactly
- accepts inputs leniently
- has no state bugs across demo loops or leader failover
- keeps AI grounded behind one shared guard

**Starting point:** the folder `c:\Users\L Melvin Denish\Krikbuzz` is empty, so there is no code to reuse. Available: Node 22, pnpm 10, git, gh, AWS CLI (ap-south-1). Docker is **not** installed locally, so the compose stack is tested in CI.

**Decisions made:**
- The repo is public, `Muksith18/krikbuzz-live`. `gh` and git are already set to Muksith18.
- AWS cost of about $30–33 a month is accepted.
- Hosting is AWS: EC2 with Docker Compose, behind **CloudFront** (`https://dxxxx.cloudfront.net`). Amplify was rejected because its rewrites can't proxy WebSocket upgrades, so `/ws` on the submitted link would fail.
- LLMs are Groq and Gemini on free tiers, with deterministic templates as the last fallback.
- The UI is a dark broadcast theme, mobile-first.

## 1. Architecture
```
Fans ──HTTPS/WSS──> CloudFront (d….cloudfront.net, PriceClass_200 → Indian edges)
                     /api/*, /ws*: CachingDisabled, all viewer headers + query, all methods
                     default: static, CachingOptimized
                     ▼ HTTP, SG = CloudFront origin-facing prefix list only, X-Origin-Verify header
EC2 t4g.medium (Ubuntu 24.04 arm64, pinned AMI, IMDSv2, no port 22, 2 GB swap)
  docker compose:
   caddy:80 ── least_conn, health /api/ready 1s, lb_try 5s ──> app-1, app-2 (Node 22/TS)
   redis 7 (AOF, maxmemory 128mb): pub/sub, ring buffer, rate limits, leader lock, leaderboard ZSET
   postgres 16 (separate gp3 volume, DeletionPolicy Snapshot)
  secrets: SSM Parameter Store → env at boot · CloudWatch recover alarm · AWS Budget alarm $40
```

**Monorepo (pnpm, TypeScript):**
- `shared/`: zod schemas, the `Ball` type and the WebSocket message types.
- `server/`: Fastify, `ws`, Drizzle with Postgres, ioredis, pino, `@node-rs/argon2`.
- `web/`: React, Vite, Tailwind, TanStack Query, vite-plugin-pwa, Recharts.
- `infra/`: `aws.yml` (CloudFormation), `docker-compose.yml`, `Caddyfile`, `deploy.sh`.
- `tests/`: unit, contract, load, AI evals, end-to-end.

**Local development:** if `REDIS_URL` is not set, in-memory adapters (pub/sub, lock, rate limit) are used, and PGlite runs tests.

**CI (GitHub Actions):**
1. lint, typecheck, unit tests, contract tests on PGlite, evals with mocked providers, gitleaks, `pnpm audit`
2. a **compose job**: `docker compose up` with both apps, then the contract suite and a cross-instance test
3. an arm64 build on the native `ubuntu-24.04-arm` runner, pushed to a public GHCR package
4. deploy through `aws ssm send-command` using a GitHub OIDC role (no SSH)
5. restart the follower first, then the leader

**Scheduled live smoke test (`live-smoke.yml`):** runs every 30 minutes against the live URL (contract suite plus 10 WebSocket clients for 60 s). It emails on failure and shows a README badge.

**Deploy freeze:** from **27 Dec, 9 PM IST until 31 Jan**, only manual emergency `workflow_dispatch` deploys.

## 2. Data model
`users`:
- `id`, `email` (unique, lowercase), `name`, `password_hash`, `role`, `token_version`, `muted_until`
- `is_bot`: bots are shown on leaderboards with `isBot:true`
- `is_test`: set only by a server-side seed or env, never inferred from an email domain. Smoke users only ever write to `smoke`, so they need no leaderboard exclusion.

`matches`:
- `id` (`demo`, `upcoming`, plus the hidden `smoke`), `title`, `last_seq`, `current_game_no`, `status`
- `smoke` runs its own simulator under its own lock key, with template-only commentary, no bots, no push and no AI calls
- `leader_epoch`, `current_innings`, `current_over`, `over_started`

`games`:
- key (`match_id`, `game_no`), `teams`, `started_at`, `ended_at`, `start_seq`, `result`

`balls`, primary key (`match_id`, `seq`), index (`match_id`, `game_no`, `innings`, `over`):
- `game_no`, `innings`, `over`, `ball`, `is_legal`, `runs`, `batter_runs`
- `extras_type`, `extras_runs`, `is_wicket`, `wicket` (jsonb)
- `batter`, `non_striker`, `bowler`, `score` (jsonb), `ts`, `commentary`

`predictions`:
- `id`, `match_id`, `game_no`, `user_id`, `innings`, `over`, `bucket`, `points`, `status` (`pending` | `scored` | `void`), `scored_at`, `created_at`
- **UNIQUE (`match_id`, `game_no`, `user_id`, `innings`, `over`)**

`over_results`:
- key (`match_id`, `game_no`, `innings`, `over`), `runs`, `bucket`, `scored_at` (makes over scoring idempotent)

`chat_messages`:
- `id`, `match_id`, `user_id`, `text`, `status` (`published` | `removed`), `created_at`

Other tables:
- `moderation_log`
- `push_subscriptions`
- `innings_summaries` (`match_id`, `game_no`, `innings` unique)
- `ai_calls` (provider, model, purpose, latency, guard_result)
- `audit_log` (admin actions)

## 3. Frozen contract (identical on REST and WebSocket; lenient input, exact output)
**Leniency rules for input:**
- zod never uses `.strict()`; unknown keys are stripped.
- `innings`, `over` and `since` are coerced from numeric strings.
- Buckets are trimmed, en/em dashes become `-`, spaces are removed.
- Emails are trimmed and lowercased; a permissive `x@y` check accepts `+tags`.
- `name` is optional and defaults to the part of the email before `@`.
- Passwords are 8–128 characters with no composition rules.

**Errors:**
- Every error body is `{"error":"<msg>","code":"<CODE>"}`.
- Every API 404 is JSON. HEAD and OPTIONS are supported. Stack traces are never returned.

**Endpoints:**

| Endpoint | Behaviour |
|---|---|
| `GET /api/health` | exactly `{"status":"ok"}`. `/api/ready`: see §12 (DB plus event loop; a Redis outage counts as degraded, not unready). `/api/status` has diagnostics. |
| `POST /api/auth/signup` | 201 `{token,user}` where `user={id,email,name,role}`. Duplicate 409, invalid 400. **Any `role` in the body is ignored, so it is always a fan.** |
| `POST /api/auth/login` | 200 `{token,user}`; bad credentials 401. `GET /api/auth/me` returns 200 `{user}`. |
| `GET /api/matches` and `/:id` | `{matches:[{id,title,status,isLive,gameNo,currentInnings,currentOver,nextOver,predictionWindow:{innings,over},score,lastSeq}]}`. **`demo` is always first**, then `upcoming` (no balls, shows the empty states). `smoke` is not listed. `/:id` returns the match object directly, with no wrapper. |
| `GET /api/matches/:id/balls?since=N` | `{balls:[…],nextSince,hasMore}`: every ball with seq > N, ascending, up to 5000 per page (optional `limit`, maximum 5000). A missing `since` means 0. |
| `GET /api/matches/:id/scorecard` | Full scorecard for the current game (`?game=`). |
| `POST /api/matches/:id/predictions` | 201 `{prediction:{id,innings,over,bucket,gameNo}}`. Over already started gives 409 `PREDICTION_LOCKED`; duplicate gives 409 `ALREADY_PREDICTED`; out of range 400; no token 401. `GET …/predictions/me` lists your predictions. |
| `GET /api/matches/:id/leaderboard` | `{leaderboard:[{rank,userId,name,points,predictions,correct,isBot}],me,scope,gameNo}`.<br>• `?scope=all` (default: all games of this match) or `game`; `?limit` up to 1000.<br>• Everyone with at least 1 prediction appears, including those on 0 points and bots (`isBot:true`).<br>• `me` is filled when a Bearer token is sent. No emails.<br>• **SQL `SUM(points)` is the source of truth.** The Redis ZSET is a cache rebuilt with absolute `ZADD` per affected user, never `ZINCRBY`. |
| `POST /api/matches/:id/chat` | 201 `{message:{id,text,user:{id,name,isBot},createdAt}}`; 429 when rate-limited (with `Retry-After`); 422 when moderated; 403 when muted; 401 with no token. `GET …/chat?before=` gives history. |
| `POST /api/matches/:id/ask` | 200 `{answer,refused,intent,basis:{gameNo,innings,ballSeq}}`.<br>• Works anonymously. Flood limit of 120/min per IP.<br>• LLM use is limited by the budget; once it is exhausted the template answer is returned, **never a 429**. |
| `POST /api/matches/:id/ask/voice` | Fan auth required. Route body limit 1 MB, multipart. Accepts `audio/webm`, `ogg` and `mp4` (Safari), at most 15 s. 5/min per user. Sent to Groq Whisper, then the Ask pipeline. Returns `{transcript,answer,refused,intent,basis}`. |
| `POST /api/matches/:id/simulate` | Admin only: 401 with no token, 403 for a fan. See §4. |

**The `Ball` object** is the same on REST and WebSocket, and REST includes `type` too:
```
{type:"ball", seq, matchId, gameNo, innings, over /*1-based*/, ball /*legal index 1-6*/,
 isLegal, runs /*total to team incl. extras*/, batterRuns,
 extras:{type:"wide"|"noball"|"bye"|"legbye"|null, runs}, isWicket,
 wicket:{kind,playerOut,fielder}|null, batter, nonStriker, bowler,
 score:{runs,wickets,overs:"12.3",legalBalls,runRate,target,requiredRate}, ts, commentary}
```
- `over` uses the **same 1-based numbering as predictions**, so "next over" is `ball.over + 1`.
- An illegal delivery repeats the upcoming legal index with `isLegal: false`.

**WebSocket `/ws?matchId=&since=`:**
- `matchId` defaults to `demo`; an unknown id closes with code 4404.
- A missing or invalid `since` means live only.
- A token is optional (`?token=`, `?access_token=`, or a first message `{type:"auth",token}`). An invalid token makes the socket anonymous; it is never rejected.
- No Origin check. Protocol-level ping every 25 s; no JSON heartbeats. `perMessageDeflate` off.
- **Only deliveries use `type:"ball"` and `seq`.** Other messages carry `ballSeq` and never `seq`: `commentary`, `chat`, `chat_removed`, `prediction_window`, `over_result`, `leaderboard`, `innings_summary`, `presence`, `replay_done`, `resync`.
- `?types=ball` gives a pure ball stream.

## 4. Simulator, sequencing, leader (no gap ever exceeds 3 s)
**Engine** (`server/src/sim/engine.ts`): a seeded T20 engine.
- **Fictional players** with skill profiles, so the AI has no real career stats to recall.
- Phase weighting (powerplay, middle overs, death overs).
- Wides, no-balls (+ free hits), byes, leg-byes and run-outs.
- Strike rotation and the end-of-over swap; bowler rotation with at most 4 overs each.
- An innings ends at 20 overs, 10 wickets or when the target is chased.
- **RNG:** `rng(s) = HMAC-SHA256(SIM_SEED_SECRET, gameNo‖s)`, with the secret in SSM.
  - The delivery at seq s is `step(stateAfter(s−1), rng(s))`, where state is `fold(balls of current game)`.
  - It is deterministic for any leader, so failover resumes the game exactly. Fans can't predict it, even though the code is public.

**Scheduler:**
- **Interval 2.2 s.** `nextDue = prevDue + 2200`. It is reset from the last ball's `ts` only when an instance takes over. No jitter.
- Gaps between overs, innings and games use the same interval; a new game starts on the next tick and `game_no` goes up by one.
- At this interval an over takes about 14 s and a game about 10 minutes.
- **`seq` is monotonic forever.**

**Leader lock:**
- `SET sim:leader:<match> <instanceId> NX PX 500`, renewed every 100 ms with a Lua compare-and-extend. Followers poll every 50 ms.
- On acquire, `INCR sim:epoch:<match>` gives the leader its epoch. A new leader emits immediately if `now ≥ nextDue`.
- On SIGTERM the leader releases the lock with compare-and-delete.
- **Watchdog:** raises an alert on `/status` if any gap between balls exceeds 2.6 s.
- Gap bounds:
  - graceful handoff: about 2.2 s
  - hard crash (kill -9), worst case: 2.2 + 0.5 + 0.05 + 0.03 ≈ **2.8 s**, under the 3 s rule

**Fenced insert:**
- In one transaction:
  - `UPDATE matches SET last_seq=last_seq+1, leader_epoch=$epoch, current_innings=…, current_over=…, over_started=true WHERE id=$1 AND last_seq=$expected AND leader_epoch<=$epoch RETURNING last_seq`
  - then `INSERT` the ball
- If 0 rows are updated, the instance reloads its state. It **steps down only if its epoch is stale**, which handles split-brain.

**Write path:** DB commit, then `RPUSH` to the ring buffer (`LTRIM` to 2000), then `PUBLISH match:<id>`.

**Leader-only work:** over scoring, innings summaries and wicket pushes. Each is idempotent: `UPDATE … SET scored_at=now() WHERE scored_at IS NULL`.

**`/simulate`:**
- Accepts any body, including `{}`.
- Actions: `start|resume|pause|stop|step|next|ball|speed|reset|inject`, plus `{count|balls:n≤10}`.
- An empty body or unknown action bowls one ball now and returns 200 `{ok,state}`.
- On `demo`:
  - `pause` and `stop` auto-resume after at most 30 s
  - `speed` is clamped to 0.5–2.2 s
  - forced balls are limited to 10 per minute in total
  - `reset` is allowed at most once every 10 min
  - mutes auto-expire after 60 s, and the seeded test accounts can't be muted
  
  These rules stop the public admin login from disrupting graders.
- A command received by a non-leader goes over the Redis channel `sim:control`; the leader acknowledges within 1 s.
- Every action is written to `audit_log`.

## 5. Realtime hub (`server/src/realtime/hub.ts`)
- Each instance subscribes to Redis and fans out to its own sockets. Each message is serialized once and the same buffer goes to every socket.

**Server-side gap repair:**
- The hub tracks `lastSeq` per match. If a live event arrives with `seq > lastSeq + 1`, it fetches the missing seqs from the DB and sends them first.
- If the Redis subscription drops, the hub polls the DB every 500 ms until Redis is back.
- If Redis is down, rate limits fall back to in-memory per instance.

**Replay** (proved by the `replay-ordering` unit test):
1. Register the socket in a buffering state.
2. Read balls with seq > since from the ring buffer. Use the ring slice **only if it is contiguous from `since+1` to `matches.last_seq`**; otherwise read from the DB. This covers a crash between the commit and `RPUSH`.
3. Stream them in chunks of 200, waiting for the socket to drain between chunks.
4. Flush the buffered live events, skipping any seq at or below the last one sent.
5. Send `replay_done`, then switch the socket to live.

**Deep replay bound:**
- If `since < lastSeq - 2000`, first send `{type:"resync",fromSeq,reason:"history_window"}`, then replay from `max(since, currentGameStartSeq - 1, lastSeq - 2000)`.
- REST pagination covers anything older.
- If `since > lastSeq`, send `{type:"resync",reason:"ahead"}`. The client clears its seq store and starts live.

**Slow clients:** a socket with `bufferedAmount > 4 MB` is closed with code 4008, but **only after replay has finished**. The client recovers through `since`.

**Graceful shutdown:** release the lock, stop accepting new connections, close sockets with code 1012, and drain for 10 s. Caddy's health check removes the instance before shutdown.

**Client** (`web/src/realtime/socket.ts`):
- exponential backoff with full jitter
- `since` = last seq received
- deduplication by seq
- gap detection that backfills over REST
- a connection-state pill and a "Catching up N balls…" banner

## 6. Predictions (`server/src/predictions/`)
- **Open:** any over of the current game that hasn't started (no delivery recorded for it, wides included), in innings 1 or 2, overs 1–20. There is no cap on how far ahead.
- **Lock:** the first delivery of an over locks it.
  - The prediction transaction reads the `matches` row `FOR SHARE`, which serializes it with the fenced ball insert.
  - It rejects the pick with 409 `PREDICTION_LOCKED` if `(innings, over) < (current_innings, current_over)`, or if it is the current over and `over_started` is set.
  - A unique-index violation returns 409 `ALREADY_PREDICTED`, which is also safe under concurrent requests.
- **Void:** when an innings ends early (all out or target chased), predictions for overs that were never bowled become `void`: 0 points, excluded from `correct`, shown as "void" in the UI.
- **Scoring:**
  - When an over completes, or is cut short by all-out or the target being reached, `runs` (extras included) maps to a bucket.
  - The exact bucket earns 10 points; the adjacent bucket on either side earns 3.
  - Points are committed to SQL idempotently. The game and overall ZSETs are then rebuilt for the affected users with absolute `ZADD`, and the leaderboard is broadcast, all within 1 s of the over's last ball.
- **Discoverability:** `predictionWindow` and `nextOver` appear in the matches responses. `prediction_window` messages are sent over WebSocket.

## 7. Chat (`server/src/chat/`)
Pipeline, in order:
1. zod validation: 1–280 characters after trimming, control characters stripped.
2. muted check: 403.
3. **blocklist**: English and Hinglish abuse, slurs, threats, self-harm phrases, common profanity, and direct insults aimed at "you" or a username ("idiot", "stupid", "moron", …), including leetspeak variants. A match returns 422 instantly and does **not** use up a rate-limit slot.
4. **Atomic rate-limit reservation**: a Lua script on a ZSET allows 5 messages per 10 s per user. The 6th returns 429 with `Retry-After`.
5. **LLM moderation** with an 800 ms timeout and an **explicit policy**: insults and harassment directed at people, profanity, hate, threats, sexual content, self-harm and spam.
   - It runs on 8b-instant in JSON mode, or on Llama Guard with this policy given as custom categories. Llama Guard's default categories miss plain insults.
   - A block returns 422, logs to `moderation_log` and releases the rate-limit slot.
   - The moderation evals include mild insults such as "you are a stupid idiot".
6. Publish and return 201.

If the LLM times out or is down, the message is published (fail-open, because the blocklist already passed) and queued for re-checking. If the re-check flags it, a `chat_removed` event is sent.

An allowlist of cricket slang ("killed it", "murdered that six", "sick shot") prevents false positives. Admins can mute users.

## 8. AI (18 points). The shared guard: `server/src/ai/guard.ts`
**Gateway** (`ai/gateway.ts`):
- Separate model routes, each with its own quota, set by env vars:
  - commentary on `llama-3.1-8b-instant`
  - moderation on Llama Guard
  - Ask and summaries on `llama-3.3-70b-versatile`, then Gemini Flash-Lite, then templates
- A per-provider timeout and circuit breaker.
- Priority budget: Ask > moderation > summary > commentary.
- Every call is logged to `ai_calls`, and the counts appear on `/status`.
- Day 1: confirm the actual Groq limits and model list (`/openai/v1/models`, console limits) and set the budgets from them.

**`groundingGuard(text, facts, mode)`:**
- In `mode:'ball'` (commentary), event words are checked against that ball's flags.
- In `mode:'facts'` (Ask and innings summaries), an event word is allowed only if the facts contain a matching event: wickets above 0, a boundary count above 0, or matching extras.
- An eval requires that **at least 80% of LLM summary and Ask phrasings pass the guard**, so G2 and Ask are genuinely AI-written rather than template fallbacks.
1. Extract digits, number words (zero to two hundred), ordinals, and fifty/century/hat-trick.
2. Allow "four" and "six" only when they refer to a matching boundary event.
3. Check every number against the facts, including precomputed derived values (strike rate, economy, run rates to 2 decimal places).
4. Check every capitalised token against the roster plus a list of allowed words.
5. **Event words must match the event flags** (the ball's flags in `ball` mode, the facts' events in `facts` mode):
   - "out", "bowled", "caught", "lbw", "stumped", "run out" and "wicket" only if `isWicket`
   - "four", "six" and "boundary" only if `batterRuns` is 4 or 6
   - "wide", "no-ball" and "free hit" only on the matching extras
   - "dot" only if `runs` is 0
6. On any failure, use the template.

**Commentary (M6a):** one LLM call **per over**, not per ball.
- When over N+1 starts, i.e. after its predictions have locked, the leader pre-rolls that over's deliveries from the seeded RNG.
- A single JSON call asks for one line per ball. The prompt is compact (abbreviated keys, about 900 tokens in total).
- Each line is checked by the guard against **that ball's facts only**, so it can't leak later balls.
- Lines are cached under `commentary:<match>:<seq>` (TTL 10 min), so a new leader reuses them. `inject`, `reset` and `speed` clear the cache for the rest of the over.
- The budget counts tokens per minute (TPM) as well as requests per minute (RPM), checked against Groq's limits on day 1.
- Each ball is broadcast at its scheduled time with `commentary` attached if it's ready. Otherwise the ball goes out with a template line, followed by a `commentary` message with the AI line when it arrives.
- An admin `inject` re-rolls the rest of the over and asks again.
- The live feed never waits for the LLM. This is about 4.3 requests per minute, so AI commentary covers every ball around the clock.
- Fairness: the over is pre-rolled only **after** its predictions have locked, and the HMAC seed means nobody can compute it in advance.

**Ask (M6b):**
1. A **deterministic keyword and regex router** maps the question to one of about 15 intents: top_scorer, batter_stats, bowler_figures, best_bowler, partnership, run_rate, required_rate, last_n_overs, boundaries, extras, fall_of_wickets, over_summary, match_situation, target, result.
2. Only when the router has low confidence does the LLM classifier run, in JSON mode restricted to that same intent list.
3. SQL and the scoring engine compute `facts`, and a **template answer is always computed**.
4. The LLM may rephrase the answer from the facts only, and the result must pass the guard; otherwise the template answer is returned.
5. Out-of-scope questions (career stats, future predictions, other matches, opinions, anything about the prompt) get one fixed refusal with no numbers: "I can't answer that from this match's data." with `refused:true`.
6. The question is wrapped as data, never as instructions.
7. The scope defaults to the current game, and the answer says so ("In game 14, innings 2, as of ball 87…").
8. Overall timeout is 8 s, then the template answer. Results are cached by `(intent, args, ballSeq)`.

**Innings summary (G2):**
- When an innings ends, candidate highlights are computed from the data: top score, best figures, most expensive over, key wicket, best partnership.
- The LLM writes 3 bullets, each checked by the guard, with a template fallback.
- The summary is stored (unique per innings) and broadcast as `innings_summary`.

**Evals** (`tests/ai-evals/`):
- 60 Ask questions, including at least 10 injection attempts, 10 out-of-scope questions, ties and empty states.
- 30 moderation cases (15 abusive, 15 benign).
- 20 commentary-guard cases.
- They run in CI (with recorded provider responses) and nightly live. The pass rates go in the README.

**"Tool names kept exactly":** the verbatim problem statement was re-checked: it names endpoints only, with no LLM tools. The README quotes the checklist line, lists the endpoint names kept exactly, and records this interpretation.

## 9. Auth and security
- **Passwords:** argon2id (`@node-rs/argon2`).
- **JWT:**
  - HS256 pinned (`algorithms:['HS256']`), a 32-byte secret from SSM
  - claims: `sub`, `role`, `tv` (token version); 7-day expiry
  - admin routes re-read the role from the DB
- **Rate limits:** the client IP comes from `CloudFront-Viewer-Address`, then `X-Forwarded-For` (with `trustProxy`).
  - signup: 1000 per 10 min per IP
  - failed logins: 10 per 15 min per (email, IP) pair, plus 50 per 15 min per IP, so nobody can lock out a shared test login
  - Ask: a flood limit of 120 per min per IP; the LLM budget sends excess traffic to templates
  - WebSocket: at least 500 connections per IP
  - All listed in the README, sized so the graders never hit them.
- **Headers:**
  - `@fastify/helmet` with a CSP of `default-src 'self'; connect-src 'self' wss:; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:`, with no inline scripts (vite-plugin-pwa `injectRegister:'script-defer'`). Playwright fails on any CSP console violation.
  - HSTS and Referrer-Policy through a CloudFront response-headers policy
  - CORS `*` without credentials (bearer-only, so no CSRF)
  - body limit 16 KB, except the voice route at 1 MB
- **Admin test account:** can't change its own password or any other admin.
- **Repo hygiene:** gitleaks pre-commit and in CI, `.env*` in `.gitignore`, `.env.example` committed, real secrets only in SSM.

## 10. Frontend (`web/`): no login wall
**Pages:**
- `/` match list.
- `/match/:id` with tabs Live, Scorecard, Predict, Leaderboard, Chat, Ask.
- `/login`, `/signup`, `/admin` (simulator controls, inject, moderation log, mute, audit), `/status`.

The scoreboard, feed, scorecard, leaderboard, chat history and Ask are visible without signing in. "Sign in to predict or chat" appears only on those actions.

**Live tab:**
- a scorebug and recent-ball chips with text labels (W, 4, 6, wd, nb), not colour alone
- commentary feed
- one main chart: a worm chart with a run-rate line and a table alternative (manhattan and partnerships only if time allows)
- projected score

**Predict tab:** the open over, a countdown in balls, bucket buttons, locked and scored states, and "your picks".

**States:** skeleton loaders, empty states ("No balls yet", "Be the first to chat"), error states with retry, and an offline banner.

**Accessibility:**
- tabs use `tablist/tab/tabpanel` with arrow keys and Home/End
- a throttled `aria-live` region announces wickets, boundaries, milestones and over ends, with a "Mute announcements" toggle
- form errors use `aria-describedby`
- focus moves to `<h1>` on route change; skip link; visible focus rings
- touch targets at least 44 px; no `maximum-scale`; `lang="en"`; `prefers-reduced-motion` respected
- AA contrast
- the axe scan must report zero serious violations

**Demo bots:**
- Bots are flagged `is_bot` and labelled "bot" in the UI. Each posts at most 1 chat line per over and makes predictions.
- The `upcoming` match has no balls, so judges can still see the empty states.

## 11. Bonus (+30)
- **PWA offline scorecard:**
  - Workbox app-shell caching. The last scorecard and balls are kept in IndexedDB and readable offline, with a "last updated" banner.
  - Installable manifest. Node sets `sw.js` and `index.html` to `no-cache`.
  - Tested in Playwright with `setOffline(true)`.
- **Web Push for wickets:**
  - `web-push` with VAPID keys from SSM.
  - Fans opt in; preferences are wickets only, at most 1 per 30 s. The leader sends the push idempotently.
  - The README notes that this must be tested in a normal window, not incognito.
- **Voice Ask:**
  - `SpeechRecognition` and `speechSynthesis` on browsers that support them.
  - Fallback: MediaRecorder sends audio to `POST /api/matches/:id/ask/voice`, which transcribes it with Groq Whisper and then runs the same Ask pipeline. This works in Firefox and Safari.
- The README links a 30-second GIF of each bonus feature.

## 12. Infrastructure details (`infra/aws.yml`)
**CloudFront behaviours:**
- `/api/*` and `/ws*`: managed `CachingDisabled`, origin request policy `AllViewerAndCloudFrontHeaders-2022-06`, all 7 methods, viewer protocol allow-all (no redirects).
- Default: static assets with `CachingOptimized`.
- Node sets hashed assets to `immutable` and `/api` to `no-store`.

**CloudFront configuration:**
- No distribution-level custom error pages (Node handles the SPA fallback for non-API paths only).
- Error-caching TTL 0.
- `PriceClass_200`.
- Origin: the EC2 public DNS name over HTTP, read timeout 30 s, with an `X-Origin-Verify` header (a `NoEcho` parameter) that Caddy checks.
- `DeletionPolicy: Retain` on the distribution and the Elastic IP.

**Day-1 CloudFront gate**, through the CloudFront URL:
- `GET /api/auth/me` with a Bearer token returns 200
- `/ws?matchId=demo&since=5` replays from seq 6
- POSTs work

If Authorization isn't forwarded, switch to legacy `ForwardedValues{Headers:["*"],QueryString:true}`.

**EC2:**
- Docker logs capped at `max-size 10m × 3`.
- Node `--max-old-space-size=384`; Postgres pool of 10 per app.
- Cost is about $30–33 a month, including the IPv4 charge; the AWS Budget alarm is set at $40.

**`/api/ready`:**
- Ready means the process is up, event-loop lag is under 200 ms and the DB is reachable.
- **A Redis outage is a degraded state reported on `/api/status`, not unreadiness**, so the site stays up and the DB-poll fallback takes over.

**No production DB reset.** History is bounded by REST pagination and the replay window. Keeping all 5 days of data also demonstrates persistence.

## 13. Docs and process
**README:**
- setup (local and AWS), `.env.example`
- test logins: `fan1@krikbuzz.test`, `fan2@…`, `admin@…`
- **Contract & interpretations table**:
  - 1-based overs; `runs` includes extras
  - adjacent bucket earns 3; lock = first delivery of the over; incomplete overs scored on runs conceded
  - replay window (the current game) and resync
  - rate-limit counting; moderation fail-open
  - leaderboard defaults to all games; void overs; default Ask scope
  - test logins are shared, so graders should prefer signing up their own account
  - tool names, with the checklist line quoted verbatim
- feature-status table (Working, Partial or Not done, honestly)
- AI usage log: dates, tools, what was generated and what was rejected or fixed
- load-test numbers, eval pass rates, live-smoke badge

**ARCHITECTURE.md:**
- diagram, ERD, a replay sequence diagram, and the leader and fencing design
- trade-offs, including an honest note on G1: "2 replicas on one host demonstrate horizontal fan-out over Redis; Redis, Postgres and the host are single points of failure; the production path is ALB + ASG + ElastiCache + RDS Multi-AZ", and that CloudFront-to-origin traffic is HTTP (mitigated by the prefix list and the secret header)
- **What breaks first at 100k fans**, in order, each with its fix and a load-test number:
  1. LLM quota for Ask and moderation (answer cache, router, templates)
  2. chat fan-out growing as N² (sampling, rooms, throttling)
  3. single-node sockets (memory, file descriptors, event loop)
  4. reconnect storm after a deploy (jitter, ring buffer)
  5. burst of prediction writes at each over boundary (batch through Redis)
  6. Postgres connections

**`docs/WALKTHROUGH.md`:** a 60-second answer for each of the 3 standard questions, with file:function pointers and the test names that prove each claim. It also has short explanations of epoch fencing, the HMAC RNG and its fairness, and per-over commentary with the per-ball guard. Rehearsals on 24, 26 and 27 Dec, with an AI asking questions about random files. No new libraries after 25 Dec.

**Commits:** at least 3 meaningful commits a day under the submitting account, with real timestamps.

## 14. Schedule
Each feature is built as a vertical slice, including its UI, on the same day. Every library (including vite-plugin-pwa, web-push and @fastify/multipart) is installed by 24 Dec, and nothing new is added after 25 Dec.

**Cut order if behind:** 1000-client and chaos runs → OpenAPI → extra charts → CloudFormation (replaced by a scripted CLI) → extra Playwright tests.

| Day | Work | Gate |
|---|---|---|
| 22 Dec | **First: `CLAUDE.md`, `docs/PLAN.md`, `docs/PROGRESS.md` (§17).** Then repo, CI, schema, scoring engine with property tests, HMAC simulator with leader and epoch fencing, balls API, WebSocket hub with replay, live and scorecard UI skeleton, walking skeleton deployed on EC2 + CloudFront. | Day-1 CloudFront gate passes; contract tests for health, balls and WebSocket pass live. |
| 23 Dec | Auth plus its UI, predictions plus their UI, leaderboard, a **minimal LLM gateway** (Groq with timeout), chat plus its UI (blocklist, rate limit, LLM moderation), Redis, 2 replicas, CI compose job. | **50-client load test passes live**, plus a `docker kill -s KILL` leader failover with every gap under 3 s. |
| 24 Dec | Full gateway (fallback chain, budgets), guard, per-over commentary, Ask router plus its UI, innings summary, evals. All libraries installed. | Evals green; walkthrough rehearsal #1. |
| 25 Dec | Polish: every state, accessibility, charts, demo bots, admin console. | **6 PM: M1–M7 and G1–G2 all work live**; axe and Lighthouse pass. |
| 26 Dec | PWA offline → voice (+ Whisper) → push → `/status`. | Each bonus works live; GIFs recorded; rehearsal #2. |
| 27 Dec | Hardening, docs, load numbers, `docs/SUBMISSION.md` 3-line summary (under 600 characters), scripted incognito pass, rehearsal #3. | Submitted by 8 PM; freeze at 9 PM. |

## 15. Verification
- `pnpm test` (Vitest), covering:
  - scoring property tests (Σ runs = score; legal-ball count = overs)
  - engine rules
  - the guard, buckets and scoring
  - the rate-limit Lua script
  - replay ordering and gap repair; a hole in the ring buffer falls back to the DB
  - leader epoch fencing under split-brain
  - the HMAC RNG resumes identically on another instance
  - the per-line guard's event words
  - prediction voiding and the `FOR SHARE` lock race
- `pnpm test:contract BASE_URL=…`: every row in §3, including leniency cases, role enforcement, locked and duplicate predictions, chat 429 and 422, Ask refusals, and `/simulate` 401 and 403.
- `pnpm test:load BASE_URL=https://d….cloudfront.net CLIENTS=50|500|1000`:
  - every client gets every seq, with p50 and p99 latency from `ts`
  - largest gap between balls under 3 s
  - a reconnect test (drop clients for 10 s and resume with `since`, then check for no gaps, in order, and replay before live)
- `pnpm test:evals`; `pnpm test:e2e` (Playwright on a mobile viewport: signup, feed, predict, chat, ask, offline, axe).
- CI compose job:
  - cross-instance delivery: clients pinned to app-1 and app-2 both receive every seq
  - leader-kill failover
  - `docker kill -s KILL` on the leader: largest gap between balls under 3 s
- Live: `live-smoke.yml` every 30 minutes, plus a manual pass of the incognito checklist.
  - Its writes (chat, predictions, Ask) go to the hidden `smoke` match, which has its own simulator; `demo` is only read (balls, WebSocket, leaderboard).
  - Its users are flagged `is_test` by the server seed, and they appear only on the `smoke` leaderboard.

## 16. Setup confirmed by the user, and what's still needed
- **GitHub:** account **Muksith18**. It is already the active `gh` account, with scopes `repo` and `workflow` (the latter is needed to push Actions files). The global git identity is already Muksith18. Repo: `Muksith18/krikbuzz-live`, public, created on 22 Dec, after the 21 Dec cutoff.
- **AWS cost:** about $30–33 a month until 31 Jan, **accepted by the user**. The budget alarm is set at $40.
- **Still needed:** free Groq and Gemini API keys, stored with the `aws ssm put-parameter` commands I'll provide. Don't paste them into chat.

## 17. Context file for other Claude chats (created first, before any code)
- **`CLAUDE.md`** goes at the repo root. Claude Code loads it automatically in any chat opened in this folder. It holds:
  - the project goal, deadline, scoring rubric and walkthrough questions
  - the **frozen contract** (§3) and the ball schema, marked "never change these names or shapes"
  - architecture and stack, key design decisions (leader and epoch fencing, HMAC RNG, replay order, guard modes, per-over commentary) and why each was made
  - conventions: TypeScript strict, zod at every boundary, error shape, file layout, test commands, commit style
  - how to run, test and deploy, and where secrets live (SSM only; never in the repo or `.env` commits)
  - rules for any chat: keep the walkthrough explainable, add no new libraries after 25 Dec, observe the deploy freeze, run the contract tests before every deploy
- **`docs/PLAN.md`:** a copy of this plan, kept in the repo so other chats can read it.
- **`docs/PROGRESS.md`:** a dated status log, updated at the end of every work block (done, in progress, next, known issues, live-gate results). `CLAUDE.md` tells every chat to read it first and update it last.
- None of these contain secrets, so they are safe in the public repo, and they double as evidence for the AI usage log.

## 18. Coverage check against everything on the problem page
| Source item | Where it is covered |
|---|---|
| Web client: scoreboard, feed, predictions, leaderboard, chat, Ask (mobile-first) | §10 |
| API + WebSocket hub fanning out every ball | §3, §5 |
| Simulator: always-live `demo`, a ball at least every 3 s, looping forever | §4: 2.2 s interval, worst-case gap 2.8 s, games loop with monotonic seq |
| Persistent storage for users, balls, predictions, chat | §2 (Postgres) |
| LLM for commentary, Q&A and moderation | §7, §8 |
| Every contract endpoint and shape | §3 (frozen, lenient on input) |
| M1 auth and roles enforced on the server | §3, §9 |
| M2 sequenced deliveries; scoreboard runs, wickets, legal-ball overs, run rate | §2, §3 (Ball.score), §4 scoring engine with property tests |
| M3 fan-out within 1 s; ordered reconnect replay before live balls | §5; verified by the load and reconnect tests in §15 |
| M4 predictions: locking, one per over, 10/3 scoring, live leaderboard | §6, §3 |
| M5 realtime chat, 5 per 10 s rate limit, AI moderation with 422 | §7 |
| M6a AI commentary per ball, from ball data only, never blocking | §8 (per-over pre-roll, per-ball guard, ball sent first) |
| M6b Ask grounded in stored data, no invented numbers, refuses otherwise | §8 (router, facts, guard, fixed refusal) |
| M7 responsive UI, loading/empty/error states, keyboard, screen reader | §10 |
| G1 two instances with Redis pub/sub | §1, §4, §5 (2 replicas, leader lock, CI cross-instance test) |
| G2 AI innings summary with 3 highlights | §8 |
| Bonus: push for wickets, offline PWA scorecard, voice Ask | §11 |
| Rubric rows (Auth 10 … Engineering 15, Bonus +30) | §3–§15. Final review score: 100 (+27–30) |
| Walkthrough: reconnect, AI inventing stats, 100k fans | §13 `docs/WALKTHROUGH.md` and ARCHITECTURE.md |
| Repo public, created after 21 Dec | §16 |
| Commits across the 5 days | §13 (at least 3 a day, real timestamps) |
| No secrets in repo or history | §9 (gitleaks pre-commit and CI, SSM only) |
| Live link works in incognito and stays up until 31 Jan without you | §12, deploy freeze, live smoke every 30 min, recover alarm |
| README: setup, `.env.example`, test logins, feature status, AI usage log | §13 |
| ARCHITECTURE.md: diagram, data model, trade-offs | §13 |
| Endpoints and tool names kept exactly | §3, §8 |
| "Any stack, any AI tool; understand every line" | §13 walkthrough prep and rehearsals; CLAUDE.md rule |
| **Submission form: "What you built, in 3 lines" (max 600 characters; the AI interview starts from it)** | **New:** `docs/SUBMISSION.md` drafts it on 27 Dec. Line 1: what it does. Line 2: how it's built (stack, realtime, grounded AI). Line 3: what's next. It's checked to be under 600 characters, and every claim in it is backed by a working feature, because the interview starts from this text. |
| Submission form checkbox: repo has README.md and ARCHITECTURE.md | §13 |
