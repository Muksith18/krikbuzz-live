# Krikbuzz Live

A real-time cricket match centre: every ball reaches every fan in well under a second. You can predict the next over, chat with other fans, and ask the match questions. The AI answers only from this match's data.

**Live:** https://dd4c7lc3oddv8.cloudfront.net (the `demo` match is always live: one ball every 2.2 s, looping forever)

[![CI](https://github.com/Muksith18/krikbuzz-live/actions/workflows/ci.yml/badge.svg)](https://github.com/Muksith18/krikbuzz-live/actions/workflows/ci.yml)
[![Live smoke](https://github.com/Muksith18/krikbuzz-live/actions/workflows/live-smoke.yml/badge.svg)](https://github.com/Muksith18/krikbuzz-live/actions/workflows/live-smoke.yml)

## Test logins

| Role | Email | Password |
|---|---|---|
| Admin | `admin@krikbuzz.test` | `KrikbuzzAdmin#2026` |
| Fan | `fan1@krikbuzz.test` | `KrikbuzzFan#2026` |
| Fan | `fan2@krikbuzz.test` | `KrikbuzzFan#2026` |

These logins are shared, so please sign up your own fan account for prediction and chat tests (`POST /api/auth/signup`). Shared accounts are rate-limited per network so one person can't lock others out.

## Measured on the live link

| Check | Result |
|---|---|
| History retention | Current + previous game of `demo` (about 1,000 balls). `GET /balls?since=0` returns all of it, ending at the live head. Older reconnects get `resync`. |
| Contract suite (`pnpm test:contract`) | 10/10 pass. The live-smoke workflow runs it on a schedule (every 3 hours). |
| 50 WebSocket clients | Fan-out p50 38 ms, p99 40 ms, every ball to every client |
| 500 clients | p50 86 ms, p99 164 ms, 100% within 1 s, 0 missing; 100 reconnects replayed with 0 gaps |
| 50 clients, from inside AWS | p50 11 ms, p99 16 ms, every ball to every client; 10 reconnects replayed with 0 gaps |
| 1000 clients, from inside AWS (same region, through the public CloudFront URL) | p50 75 ms, p99 174 ms, max 214 ms, 100% within 1 s, 0 missing; 200 reconnects replayed with 0 gaps |
| 1000 clients (from one laptop) | p50 136 ms, p99 309 ms, 100% within 1 s, 0 missing; 200 reconnects replayed with 0 gaps |
| AI on live output (22 Dec, one call per over) | Commentary: 57/59 lines pass the grounding guard (96.6%). Ask answers are LLM-phrased and grounded. Moderation blocks insults the blocklist doesn't catch ("you are blind and useless" gets 422). |
| Voice (Whisper) | A spoken "Who is the top scorer?" is transcribed exactly and answered from the match data. |
| Offline PWA | Signed in, network cut, page reloaded: the scoreboard and full scorecard still load, with an offline banner. |
| Lighthouse (mobile) | Accessibility 100, SEO 100, Best Practices 96 |
| Rolling deploy | Largest gap between balls 2.2 s, 0 seq holes |
| Simulator leader `kill -9` | The follower takes over; worst-case gap about 2.8 s (less than 3 s). Proven by tests and a CI compose job. |

Latency is measured from the server's publish timestamp to the client receive time, corrected for clock skew with `/api/time`.

## Feature status

| Requirement | Status | Where |
|---|---|---|
| M1 Auth and roles (fan/admin enforced on the server) | Working | `server/src/routes/auth.ts`, `server/src/http.ts` |
| M2 Sequenced balls; scoreboard (runs, wickets, legal-ball overs, run rate) | Working | `server/src/cricket/game.ts` (fold), property tests |
| M3 WebSocket fan-out under 1 s; reconnect replay in order before live balls | Working | `server/src/realtime/hub.ts`, `web/src/realtime/socket.ts` |
| M4 Predictions: lock, one per over, 10/3 scoring, live leaderboard | Working | `server/src/predictions/service.ts` |
| M5 Chat: realtime, 5 per 10 s rate limit, AI moderation with 422 | Working | `server/src/routes/chat.ts`, `server/src/chat/*` |
| M6a AI commentary per ball, from ball data only, never blocks the feed | Working | `server/src/ai/commentary.ts` |
| M6b Ask the match: grounded, never invents numbers, refuses otherwise | Working | `server/src/ai/ask.ts`, `server/src/ai/guard.ts` |
| M7 Responsive UI; loading, empty and error states; keyboard and screen reader | Working | `web/src` |
| G1 2 instances with Redis pub/sub | Working (live: app-1 + app-2) | `infra/docker-compose.yml`, `/status` |
| G2 AI innings summary with 3 highlights | Working | `server/src/ai/summary.ts` |
| Bonus: wicket push notifications | Working. Needs a normal browser window: private windows block notifications. | `server/src/routes/push.ts`, `web/src/sw.ts` |
| Bonus: offline PWA scorecard | Working (installable; the scorecard is readable offline) | `web/src/sw.ts` |
| Bonus: voice "Ask the match" | Working. Chrome/Edge use the Web Speech API; other browsers record audio, which Whisper transcribes. | `web/src/components/AskPanel.tsx`, `server/src/routes/voice.ts` |
| Extra: key stats, over summaries, highlights filter and graphs (runs per over, score by over), all counted in the browser from the feed | Working | `web/src/lib/matchStats.ts` |
| Extra: admin console, `/status` page, demo bots (labelled), AI evals, load test | Working | `/admin`, `/status`, `tests/` |

**AI on the live link:**
- **Models:** Gemini `gemini-3.5-flash-lite` writes commentary and innings summaries (summaries fall back to Groq); Groq `openai/gpt-oss-120b` phrases Ask answers; Groq `openai/gpt-oss-safeguard-20b` checks chat (moderation), with Gemini as the fallback; Groq `whisper-large-v3-turbo` transcribes voice.
- **Real output (measured 22 Dec, one call per over):** **96.6% of the LLM commentary lines (57 of 59) passed the grounding guard.** The rest fell back automatically.
- **Without the LLM:** if a provider is down or over budget, templates and the blocklist keep every feature correct.
- **Free-tier quotas:** Groq allows 100 requests a day per model, so the AI layer is built around that:
  - each purpose has its own provider chain (commentary uses Gemini only; moderation has a dedicated safety model, `gpt-oss-safeguard-20b`);
  - every model has a global daily cap held in Redis, with part of it reserved for moderation;
  - one commentary call covers **10 overs**, so the 400-call daily cap lasts about 15 hours of watched cricket (one call per over lasted 90 minutes);
  - AI commentary, AI summaries and the demo bots run only while fans are watching;
  - when the quota is gone, commentary comes from a bank of lines **written by AI ahead of time** (`server/src/ai/templates.ts`), filled in from the ball's data and checked by the same guard;
  - if the AI moderator is unavailable, chat switches to a **stricter** local filter (it never gets looser).
- **Live view:** [/status](https://dd4c7lc3oddv8.cloudfront.net/status) shows the active models, call counts, guard rejections and the last provider error.

## Contract and interpretations

The required endpoints keep their exact names and shapes. The problem statement says "Required endpoints and tool names kept exactly". It names HTTP endpoints only and no LLM tool names, so the endpoint names are what is kept exactly.

| Topic | Interpretation |
|---|---|
| `over` | **1-based** (over 1 is the first over), the same in balls and predictions. "Next over" is `ball.over + 1`. `GET /api/matches/:id` returns `predictionWindow: {innings, over}`. |
| Bucket runs | Runs **conceded** in the over, extras included. |
| "3 for the next one" | The adjacent bucket on either side earns 3 points. |
| Lock | An over locks when its first delivery (including a wide) is bowled. A pick for a started over gets **409 `PREDICTION_LOCKED`**; a duplicate gets **409 `ALREADY_PREDICTED`**. |
| Incomplete overs | An over cut short by all out or the target being reached is scored on the runs actually conceded. Picks for overs that are never bowled become **void** (0 points). |
| Looping demo | `seq` never resets. Each new game increments `gameNo`, and predictions are per game. |
| Leaderboard | Defaults to `scope=all` (every game of the match); `?scope=game` gives the current game only. The response includes `me` when you send a token. |
| Replay | `/ws?since=N` replays every ball after N (up to 2000, within the current and previous game; older balls are pruned and announced with `resync`). If `since` is ahead of the server, you get `resync`. |
| WS messages | Only deliveries use `"type":"ball"` and `seq`. Commentary, chat, leaderboard and summary messages carry `ballSeq`, never `seq`. `?types=ball` gives a pure ball stream. |
| Chat limits | 5 messages per 10 s per user (429 with `Retry-After`). Abuse on the blocklist gets 422 even past the rate limit, and doesn't use a slot (its own flood cap is 60 a minute). Subtler abuse that only the LLM catches gets 422 too, but uses a slot. After 15 blocked messages in 10 minutes the sender is muted for 10 minutes (403 for clean messages). If the LLM is slow, a stricter local filter decides, and a published message is re-checked in the background; if it's then flagged, a `chat_removed` event retracts it. |
| Ask | Works without logging in, scoped to the current game ("In game N, innings I: …"). It refuses with a fixed sentence containing no numbers. |
| Errors | Always `{"error": "...", "code": "..."}`. Input is lenient (numeric strings are accepted, unknown keys ignored); output is exact. |

## Run it locally

Prerequisites: Node 22 and pnpm 10. No Docker, Postgres or Redis is needed locally: the app falls back to an embedded PGlite database and in-memory pub/sub.

```bash
pnpm install
cp .env.example .env            # optional: add GROQ_API_KEY / GEMINI_API_KEY for LLM features
pnpm --filter @krikbuzz/web build
pnpm --filter @krikbuzz/server dev       # http://localhost:8080 (serves the web build too)
# or the web dev server with hot reload: pnpm --filter @krikbuzz/web dev  (http://localhost:5173)
```

## Tests

```bash
pnpm test                                   # 100 unit + integration tests (PGlite + in-memory bus)
pnpm test:evals                             # 192 AI evals (grounding, router questions, unknown names, injection, fallbacks)
TARGET_URL=https://dd4c7lc3oddv8.cloudfront.net pnpm test:contract      # contract suite vs any deployment
TARGET_URL=https://dd4c7lc3oddv8.cloudfront.net CLIENTS=500 pnpm test:load   # load + reconnect test
```

CI (`.github/workflows/ci.yml`) runs typecheck, tests, evals, the build and a gitleaks scan. It also starts **the production compose stack** (Caddy + 2 app replicas + Postgres + Redis), runs the contract suite against it, and `kill -9`s the simulator leader to prove failover.

## Deploy (AWS, ap-south-1)

- `infra/aws.yml` (CloudFormation) creates:
  - one EC2 t4g.medium host running Docker Compose;
  - CloudFront in front, which provides HTTPS/WSS and the public URL;
  - a security group that admits only CloudFront, plus a secret origin header;
  - an EBS data volume with snapshots;
  - nightly `pg_dump` backups to S3;
  - an auto-recover alarm.
- Secrets live only in **SSM Parameter Store** (`scripts/put-secrets.ps1`). The host renders them at deploy time. Nothing secret is in the repo.
- `scripts/deploy.ps1` deploys over SSM (no SSH): pull, build, then restart the **follower first**, then the leader. The deploy has zero downtime.

## AI usage log

| Date | Tool | What it did | What I checked or changed |
|---|---|---|---|
| 22 Dec | Claude Code (Claude Opus 5.5) | Turned the problem statement into a plan. A separate reviewer agent scored the plan against the rubric three times (about 70, then 85, then 95+ out of 100). | Decided hosting (AWS EC2 + CloudFront instead of Amplify, because Amplify can't proxy WebSockets), the LLM providers and the UI direction. |
| 22 Dec | Claude Code | Generated the engine, simulator, hub, API, web app, infrastructure and tests from the plan, phase by phase. | Ran every test locally and against the live URL. Reviewed the design choices (epoch fencing, HMAC RNG, register-then-replay). |
| 22 Dec | Claude Code security review (automatic on each commit) | Flagged issues such as a WebSocket upgrade crash, fail-open configuration, rate-limit bypasses, moderation fail-open paths, SSRF in push endpoints, and caching of per-user data. | All fixed in follow-up commits (see the history). Two were accepted as documented trade-offs: CloudFront-to-origin traffic is HTTP (restricted to CloudFront plus a secret header), and the test admin login is public. |
| 22 Dec | AI evals | The template self-consistency eval caught real bugs in the Ask templates ("0 no-balls" was rejected; a score appeared without its facts). | Fixed the guard and templates; 106/106 evals pass. |
| 22 Dec | Claude Code (audit of the live link) | Found that AI commentary had silently used up its daily quota, that Ask answered "How many runs did Virat Kohli score?" with the team score, and that the guard accepted "9 off 21" when the truth was 21 off 9. | Wrote failing evals first, then fixed them: 10-over commentary blocks, unknown names are refused, numbers are checked against what they count. 192/192 evals pass. |

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): diagram, data model, trade-offs, and what breaks first at 100,000 fans.
- [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md): short answers to the walkthrough questions, with file pointers.
- [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md): the plan and a daily log.
