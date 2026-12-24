# Progress log

New entries go at the top. Each entry has: date and time (IST), what was done, next steps, known issues, and gate results.

## 2026-12-24 (night): SonarCloud quality gate
- Fixed: third-party CI actions pinned to a commit, `randomUUID()` for rate-limit slot ids, unhandled promises marked, a checked `since` in the WebSocket URL, full path to docker in the failover test, and versioning plus HTTPS-only access for the backup bucket.
- Accepted with the reason in the code (`NOSONAR`): the origin's public IP, no access logs on CloudFront or the backup bucket, and the offline copy of the public scorecard in localStorage.
- **Not applied yet:** the `infra/aws.yml` bucket changes need a CloudFormation stack update. The live site doesn't depend on them.

## 2026-12-24 (night): repo-wide error sweep
- ARCHITECTURE.md: the ball-flow diagram didn't render on GitHub (Mermaid treats `;` as a line end). Fixed, plus details that no longer matched the code. All 3 diagrams checked with Mermaid 11.
- CI: actions moved to Node 24 versions (deprecation warnings). `pnpm typecheck` now covers `tests/` too.
- Flaky live-smoke test: it now waits for the next game when no over is open for predictions (the 22 Dec failure).
- Dependencies: `pnpm audit` is clean (`@fastify/static` 10, Vitest 4, pinned transitive fixes in `pnpm-workspace.yaml`). `@fastify/static` 10 changed `setHeaders`; `tests/integration/static.test.ts` now covers page serving.

## 2026-12-24 (evening): four match-page features inspired by Cricbuzz
- Key stats strip (partnership, last wicket, last 5 overs), over summary cards, a wickets / fours and sixes filter, and two graphs with a table view on the Scorecard tab.
- All counted in the browser from balls the page already has: no new endpoints, libraries or AI calls. `tests/unit/match-stats.test.ts` checks them against the server's scorecard after every ball.
- Next: submit (form text in `docs/SUBMISSION.md`).

## 2026-12-24 (final): submission
- Commentary guard now also rejects phrases about other balls ("another", "off the mark", "begins his spell"), which one ball's data can't support. 192 evals, 90 tests pass.
- `docs/SUBMISSION.md` holds the final form text. The user is submitting today. The live link must stay up until 31 Jan; live-smoke watches it every 3 hours.

## 2026-12-24 (afternoon): verified live, chat hardening
- **Verified on the live link:** contract suite 10/10 (50 clients, p99 38 ms). AI commentary works: 26 of 26 balls after a 13 s warm-up, from one Gemini call. "How many runs did Virat Kohli score?" is refused.
- **Chat (from the automated security review):** one network can use at most 15 LLM checks a minute, so it can't use up everyone's moderation budget; blocked messages have their own flood cap; the local filter now blocks adverts and links when the AI moderator is unavailable.
- Commentary prompt: livelier, more varied lines.
- **Known limit:** while the LLM is unavailable, subtle abuse in scripts the word list doesn't cover (e.g. Devanagari) can be published until the background re-check.
- **Next:** small daily commits, walkthrough rehearsal, confirm the 26 vs 27 Dec deadline, submit.

## 2026-12-24: audit fixes (written 22 Dec, committed and deployed 24 Dec)
185 evals, 88 tests, 10/10 contract tests against a local server, typecheck and build pass. Before this deploy, only 101 of about 70,000 live commentary lines were live AI.

**Done**
- Commentary: one LLM call per 10 overs instead of one per over, Gemini only. Summaries: Gemini first, and only when someone is watching. `/status` shows calls skipped by the daily cap.
- Fallback commentary: a bigger bank of lines written by AI ahead of time. A local model was considered and rejected: the t4g.medium sustains only 20% per CPU core and also runs the live feed.
- Ask: unknown names, other matches and part-of-innings statistics we don't compute are refused; 11 new question types; "first innings" and team names are understood.
- Guard: numbers must match what they count ("9 off 21" fails when the truth is 21 off 9).
- Chat: the blocklist runs first (always 422); flood caps raised; mute after 15 blocks.
- The `smoke` match never uses the LLM. The live-smoke workflow is set to every 3 hours.
- UI: batters and bowler on the scoreboard; leaderboard opens on "This game"; the scorecard no longer cancels slow requests.

**Deviation from PLAN.md:** the plan says one commentary call per over, after its predictions lock. Blocks of 10 overs include overs still open for predictions. This stays fair: planned balls go only to the LLM provider and our own cache, and fans get nothing about a ball until it is bowled.

**After deploying, check**
1. The commentary cap resets at 05:30 IST (it counts per UTC day). After that, `/status` should show `blockCalls` and `aiLines` rising. The 10-over prompt has only been tested with a scripted LLM, so also look at `rejectedByGuard`.
2. The real Gemini daily limit in AI Studio (our caps assume at least 630 requests a day).
3. The live-smoke workflow: it had not run by 22 Dec, but has since run on schedule by itself (last 5 runs green).

**Still open:** the 26 Dec vs 27 Dec deadline question below.

## 2026-12-22 (night): competition audit (no code changed)
Checked the repo and the live link against the brief on the dashboard. 83 tests, 106 evals and typecheck pass; live 50-client load test passes (0 missing, 100% within 1 s, replay 0 gaps).

**Question for the organisers:** the public rules page says Round 2 closes **26 Dec, 11:59 PM**; the dashboard says 27 Dec. Work to 26 Dec until they confirm.

**Known issues found, in priority order**
1. Live commentary is all templates (0 AI lines in 324 balls). The 400/day commentary cap appears to be used up (inferred: 59 overs attempted, no provider call). Innings summaries run even with nobody watching (about 360/day against a cap of 66 on the model Ask uses).
2. Ask gives wrong answers instead of refusing: "How many runs did Virat Kohli score?" returns the team score; "first innings score" returns the current innings; "which bowler conceded the most runs" returns a batter.
3. `groundingGuard` checks that a number exists in the facts, not what it refers to: "9 off 21" passes when the fact is 21 off 9.
4. Chat: after 6 blocked messages the sender gets 403, and abuse sent after a burst gets 429; the brief asks for 422.
5. The live-smoke workflow had not run yet at this point, although the README says every 30 minutes (it started later). As written it also uses the moderation quota.
6. Docs that contradict the code: 800 ms moderation budget (code: 1500), "blocked messages don't use a slot" (LLM blocks do), older balls "paged through GET /balls" (they are pruned).
7. UI: the leaderboard opens on "All games", where bots have about 13,000 points; the scorecard cancels its request on every new ball.

## 2026-12-22 (evening, user feedback): push verified on a phone, mobile UI reworked, deployed `60b67c7`
- Push: the user received a wicket alert on an Android phone. The server sends fine to every subscription (FCM 201). Laptop not receiving: a local Windows/Chrome notification setting (see the README steps).
- Push fixes: PNG notification icon; white-on-transparent Android badge (it showed as a grey square); `renotify` so each wicket alert pops up; paging through all subscriptions; push stats on `/status`.
- Mobile UI: app-style bottom tab bar with icons (all 6 sections, thumb-reachable, no horizontal scroll); compact header and scorebug; "caught up" toast only for real reconnects (3+ balls), auto-dismissed after 5 s; SVG mic icon.

## 2026-12-22 (end of day): quota-safe AI, deployed `ecaca83`
- **Found:** Groq's free tier is **100 requests per day per model**. Commentary had used up `gpt-oss-20b` within hours, and moderation shared that model.
- **Fixed:**
  - per-purpose provider chains (commentary uses Gemini first; moderation uses `gpt-oss-safeguard-20b`; Ask and summaries use `gpt-oss-120b`);
  - Redis daily caps per model, with a moderation reserve that rejected requests can't use up;
  - 429 back-off that honours the provider's reset headers;
  - AI commentary and demo bots only while fans are watching;
  - **a stricter local filter whenever the AI moderator is unavailable.**
- **Found by the live contract suite:** the safety model labelled "contract message 3" as spam. Spam now means links and ads only, and plain test-like messages are allowed.
- **Load from inside AWS (through CloudFront):** 50 clients p99 16 ms; 1000 clients p99 174 ms; 100% of balls within 1 s; replay had 0 gaps. Local runs from the dev laptop were slow because of the laptop's own network (1 s+ connect times), not the server.
- **To do:** commit on 23-27 Dec; test push in a real Chrome window (see below); rehearse the walkthrough; submit by 8 PM on 27 Dec.

## 2026-12-22 (after the keys were added): AI live, deployed `8dbac2d`
**Fixed:** the configured LLM IDs had been retired by the providers (llama-3.x and gemini-2.0-flash-lite returned 404). Switched to Groq `openai/gpt-oss-20b` (fast) and `openai/gpt-oss-120b` (smart) with low reasoning effort, and Gemini `gemini-3.5-flash-lite` (low thinking) as the fallback. `/status` now shows the model names and a classified last error.

**Verified live**

| Check | Result |
|---|---|
| AI calls | 11/11 ok |
| Commentary | 25 AI lines vs 1 template line; 57/59 passed the guard (96.6%) |
| Ask | LLM-phrased and grounded; refusals still number-free |
| LLM moderation | Blocks insults that aren't on the blocklist (422) |
| Whisper voice | Transcribes and answers |
| Offline PWA | Works when signed in |
| Lighthouse (mobile) | Accessibility 100, SEO 100, Best Practices 96 |
| Contract suite | 10/10 |

**Still for the user**
1. Push notifications in a real Chrome window: press "Get wicket alerts", then on `/admin` press "Force a wicket". A notification should arrive within a few seconds. (Playwright's Chromium has no push service, so this couldn't be automated.)
2. Commit on 23-27 Dec.
3. Walkthrough rehearsal.
4. Submit by 8 PM on 27 Dec using `docs/SUBMISSION.md`; deploy freeze from 9 PM.

## 2026-12-22 (late night): advisor review fixes, deployed `5d3dead`
- **History retention:** keep the current and previous game. `since=0` now returns about 300-1000 balls ending at the live head (verified live: 287 balls, `hasMore: false`). The hub's replay floor is the oldest retained seq, so a replay never has a silent gap.
- **Public admin login:** can no longer pause or reset `demo` (returns `applied:false`); speed auto-reverts after 60 s.
- **Leaderboard:** a signed-in caller is always in the returned rows.
- **Service worker:** caches user-agnostic match data even for signed-in fans, so the offline scorecard works when logged in.
- **README:** states honestly that the live link runs on deterministic AI fallbacks until LLM keys are added.
- **Open:** (1) LLM keys. After adding them, check the model IDs exist (Groq `/openai/v1/models`, Gemini models list), confirm `/status` shows `ai.stats.ok > 0`, and measure the guard pass rate on real output (target at least 80%). (2) Verify push end to end in a normal window. (3) Playwright offline test. (4) Commits on 23-27 Dec.

## 2026-12-22 (night): All mandatory, good-to-have and bonus features live
**Deployed:** `857b7dc`. CI is green: tests, evals, gitleaks, and the compose stack with failover.

**Done since the day-1 gate**
- AI:
  - `groundingGuard`
  - commentary pre-generated per over, cached by ball signature
  - Ask: router, then facts, then template, then guarded LLM phrasing
  - G2 innings summaries
  - 106 evals
- UI: Predict, Leaderboard, Chat and Ask tabs (voice and read-aloud); summary card; admin console; `/status`.
- Bonus:
  - Web Push for wickets (VAPID, SSRF-safe endpoints)
  - PWA (offline scorecard)
  - voice Ask (Web Speech API, or the Whisper fallback)
- Labelled demo bots. Security review findings fixed (see the commits).
- Docs: README, ARCHITECTURE, WALKTHROUGH, SUBMISSION draft; live-smoke workflow every 30 minutes.

**Live measurements**
- Contract suite: 10/10.
- 50 clients: p50 38 ms.
- 500 clients: p99 164 ms.
- 1000 clients: p99 309 ms, 100% of balls within 1 s, 0 missing; reconnect replay had 0 gaps.

**Next**
- **The user adds `GROQ_API_KEY` and `GEMINI_API_KEY` to SSM**, then redeploy (`scripts/deploy.ps1`). Then verify that AI commentary, Ask phrasing and moderation stage 2 work live, and update the README.
- Lighthouse and axe pass on mobile; Playwright smoke flows (signup, predict, chat, ask, offline).
- Daily commits through 27 Dec. Walkthrough rehearsals.

## 2026-12-22 (evening): Day-1 gate passed live
**Live URL:** https://dd4c7lc3oddv8.cloudfront.net (CloudFormation stack `krikbuzz-live`, ap-south-1b, instance i-0a83c95c4453b7366)

**Done**
- Engine: fold-derived scoreboard, HMAC RNG, property tests.
- Simulator: leader lock with epoch fencing; tests cover kill -9 failover and a zombie leader.
- Hub: register-then-replay; ring buffer with DB fallback; gap repair; presence.
- Auth: scrypt + HS256 JWT; role always read from the DB.
- Matches, balls, scorecard; admin simulate with demo guard rails.
- Predictions: FOR SHARE lock, unique pick, idempotent scoring, void handling.
- Leaderboard computed in SQL.
- Chat: blocklist, then rate limit, then LLM moderation, which fails open and re-checks later.
- AI gateway: Groq, then Gemini; circuit breakers and budgets.
- Web: scorebug, over tracker, feed, scorecard; accessible tabs; announcer.
- Infra: CloudFront + EC2 (Caddy, 2 apps, Postgres, Redis); secrets in SSM; deploys through `scripts/deploy.ps1`.
- CI: tests, gitleaks, compose stack, failover.
- 82 unit/integration tests and 9 contract tests.

**Live gate results (run against the CloudFront URL)**
- Contract suite: 9/9 pass. This includes Authorization forwarding on GET through the CDN, the 50-client test, and replay.
- Fan-out latency over 50 clients: p50 34 ms, p99 36 ms, skew-corrected via `/api/time`.
- Rolling deploy: largest ball gap 2202 ms, 0 seq holes.
- Both replicas serve WebSocket fans (`/api/status` lists app-1 and app-2).

**Deviations**
- Leaderboard uses SQL as the source of truth with no Redis ZSET cache. This is simpler, and the SQL aggregate is cheap at this scale.
- Deploys run through SSM from `scripts/deploy.ps1` rather than GitHub OIDC.
- Migrations live in a TS module (no separate .sql files) so the bundle needs nothing from disk.
- The local dev clock is about 1.2 s fast, which is why `/api/time` exists for skew correction.

**Next (23 Dec)**
- AI: commentary pre-rolled per over plus the guard; Ask router, facts and guard; innings summary; evals.
- UI tabs: Predict, Leaderboard, Chat, Ask.
- Bots.

**Waiting on the user**
- `GROQ_API_KEY` and `GEMINI_API_KEY`. Until they are set, AI runs in template mode and moderation runs the blocklist only.

## 2026-12-22: Day 1 kickoff
**Done**
- Plan v3 approved after 3 rounds of rubric review (`docs/PLAN.md`).
- `CLAUDE.md` context file and this log created. Git repo initialised.

**Deviations from the plan (simpler and easier to explain)**
- Raw SQL behind a small `Db` interface instead of Drizzle. The same SQL runs on `pg` in production and on PGlite in tests.
- Password hashing uses Node's built-in `crypto.scrypt` instead of argon2. No native module is needed, and scrypt is still a memory-hard KDF that OWASP accepts.

**Next**
- Monorepo scaffold, schema, scoring engine, simulator, balls API, WebSocket hub, deploy skeleton.

**Known issues / waiting on the user**
- Groq and Gemini API keys, to be stored in SSM.
