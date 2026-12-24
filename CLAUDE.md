# Krikbuzz Live: context for every Claude chat

**Read `docs/PROGRESS.md` before you start. Append to it before you stop.** `ARCHITECTURE.md` describes the code as it is now. `docs/PLAN.md` is the original plan; where the build differs, `docs/PROGRESS.md` says why.

## What this is
This is the India AI Open Round 2 entry (Full Stack, Build): **Krikbuzz Live**, a real-time cricket match centre with AI.
- **Deadline:** Sun 27 Dec 2026, 11:59 PM IST. Target: submit by 8 PM, deploy freeze from 9 PM until 31 Jan.
- **Grading:** 50% on the live link, 50% on a 20-minute AI walkthrough of the code. Mandatory items count only if they work on the **live link**, which must stay up until 31 Jan.
- **Rubric:** Auth 10, Feed 12, Realtime 20 (their test: 50 WebSocket clients, every ball to every client within 1 s, reconnect replay), Predictions 15, Chat 10, AI 18, Engineering 15, Bonus +30.
- **Walkthrough questions:**
  1. How does a reconnecting fan get missed balls?
  2. How do you stop the AI from inventing stats?
  3. What breaks first at 100k fans?

  Answers live in `docs/WALKTHROUGH.md` and `ARCHITECTURE.md`.
- **The submitting human must understand every line.** Keep the code plain, small and commented where it isn't obvious. No clever abstractions.

## Frozen contract: never rename or reshape these (the graders' tests use them)
- `GET /api/health` returns exactly `{"status":"ok"}`.
- `POST /api/auth/signup {email,password,name}` returns 201, and `POST /api/auth/login {email,password}` returns 200. Both return `{token,user:{id,email,name,role}}`. Bearer auth. Signup **ignores any `role`**.
- `GET /api/matches` returns `{matches:[…]}` with `demo` always first.
- `GET /api/matches/:id/balls?since=N` returns `{balls,nextSince,hasMore}`: every ball with seq > N.
- WebSocket `/ws?matchId=<id>&since=<seq>`: every delivery is `{"type":"ball","seq":<int>,…}`. **Non-ball messages never carry `seq`; they use `ballSeq`.**
- `POST /api/matches/:id/predictions {innings,over,bucket}`, with bucket `0-5`, `6-10` or `11+`. `over` is **1-based**. 409 `PREDICTION_LOCKED` or `ALREADY_PREDICTED`.
- `GET /api/matches/:id/leaderboard`; `POST …/chat {text}` returns 201, 429 when rate-limited (5 per 10 s), 422 when moderated; `POST …/ask {question}` returns `{answer,…}`.
- `POST /api/matches/:id/simulate`: admin only (401 with no token, 403 for a fan).
- Errors are always `{"error":"…","code":"…"}`. Input is lenient (coerce numbers, strip unknown keys); output is exact.
- The `Ball` shape is defined once in `shared/src/types.ts`. REST and WebSocket send the identical object.

## Architecture (see ARCHITECTURE.md)
- **One Node 22 + TypeScript service** (Fastify, `ws`) serves the SPA, `/api` and `/ws` from one origin.
- It runs as **2 replicas** behind Caddy, on **one EC2 instance** (Docker Compose) **behind CloudFront**, which supplies the live HTTPS URL.
- Postgres stores everything. Redis handles pub/sub, the ring buffer, rate limits, the leader lock and the daily AI quotas. The leaderboard is computed in SQL.
- Locally and in tests, with no `REDIS_URL`, in-memory adapters replace Redis, and **PGlite** stands in for Postgres. Docker is not installed on the dev machine; the compose stack runs in CI.
- **Simulator:** only the leader instance runs it, under a Redis lock with **epoch fencing** on the ball insert. One ball every **2.2 s**, forever. `seq` never resets; each new game increments `game_no`. The RNG is `HMAC(SIM_SEED_SECRET, gameNo‖seq)`: deterministic for failover, unpredictable to fans.
- **Replay order:**
  1. register the socket as buffering
  2. read balls with seq > since (ring buffer if contiguous, else DB)
  3. send them
  4. flush the buffered live events, skipping any already sent
  5. send `replay_done`
- **AI:** each purpose has its own provider chain over Gemini and Groq (`CHAINS` in `server/src/ai/gateway.ts`), with deterministic templates behind it. **Every AI text passes `groundingGuard`** (numbers, names and event words must exist in the facts) or the template is used instead.
  - Ask: unknown names are refused, then a deterministic intent router, then facts computed from the scorecard, then optional LLM phrasing, then the guard.
  - Commentary: one LLM call per 10 overs, planned ahead from the seed (planned balls are never exposed to fans); never blocks the feed. Fallback: the AI-written line bank in `server/src/ai/templates.ts`.

## Conventions
- pnpm workspaces: `shared/` (types and zod schemas), `server/`, `web/` (React, Vite, Tailwind), `infra/`, `tests/`.
- TypeScript strict. zod at every input boundary, never `.strict()`. Raw SQL through the small `Db` interface (`server/src/db`); migrations live in `server/src/db/migrations.ts` (append only).
- Tests: `pnpm test` (Vitest unit tests), `pnpm test:contract` (with `TARGET_URL`), `pnpm test:load`, `pnpm test:evals`.
- Commits: small, meaningful, conventional style (`feat:`, `fix:`, `test:`, `docs:`), **several per day**, as GitHub user **Muksith18**. Repo: `Muksith18/krikbuzz-live` (public).
- **Secrets:** never in the repo. Production secrets live in AWS SSM Parameter Store (`/krikbuzz/*`, region ap-south-1). Only `.env.example` is committed. gitleaks runs in CI.

## Rules for any chat working here
1. Don't change the frozen contract. If something seems wrong, write it in PROGRESS.md as a question.
2. Run `pnpm test` before every commit, and run the contract tests against the live URL after every deploy.
3. No new libraries after 25 Dec. Deploy freeze from 27 Dec 9 PM IST (manual emergency deploys only).
4. Prefer the simple, explainable solution. Every module should be explainable in 60 seconds.
5. Update `docs/PROGRESS.md`: what you did, what's next, and any known issues.
