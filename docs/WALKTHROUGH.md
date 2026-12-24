# Walkthrough prep (60-second answers)

## 1. How does a reconnecting fan get the missed balls?
"The client remembers the last `seq` it showed, and reconnects to `/ws?matchId=demo&since=<lastSeq>`. On the server, `Hub.connect()` in `server/src/realtime/hub.ts` does five steps in order:
1. It **registers the socket first, in replaying mode**, so any ball published meanwhile is **buffered**, not lost.
2. It reads every ball with seq > since. It uses the Redis ring buffer if that slice is contiguous; otherwise it reads Postgres (`ballsSince`).
3. It sends them in order, 200 at a time, waiting for the socket to drain.
4. It flushes the buffer, skipping any seq at or below the last one sent (dedupe).
5. It sends `replay_done`.

Because we register before reading, there is no gap between history and live. The client (`web/src/realtime/socket.ts`) also dedupes by seq, backfills any hole over REST, and reconnects with exponential backoff plus full jitter. The tests are 'a reconnecting client gets every missed ball, in order, before live ones' (integration) and the contract and load tests against the live URL (500 clients, 100 reconnects, 0 gaps)."

## 2. How do you stop the AI from inventing stats?
"The LLM never produces facts; code does. For Ask (`server/src/ai/ask.ts`):
1. A deterministic router maps the question to one of 27 whitelisted intents. A word it doesn't know, like "Kohli", means it refuses (or asks the LLM classifier, whose answer code checks again).
2. Code computes the facts from the folded scorecard.
3. A template answer is built from those facts.
4. The LLM may only rephrase. It gets the intent and facts, never the user's raw question.
5. Every AI sentence goes through `groundingGuard` (`server/src/ai/guard.ts`). Every number, including number words, must be in the facts and count the right thing: "9 off 21" fails if the truth is 21 off 9. Every name must be a player in the facts. Event words must match what happened. If anything fails, we return the template.

Questions outside the data get a fixed refusal with no numbers. Commentary is the same idea, per ball: each line is checked against that ball's own fields. The players are fictional, so the model has no real stats to leak. The evals (`tests/ai-evals`) prove that hallucinated numbers and names are rejected."

## 3. What breaks first at 100,000 fans?
"In order: (1) the LLM quota for Ask and moderation, (2) chat fan-out growing as N², (3) sockets per node, (4) reconnect storms, (5) prediction write bursts, (6) Postgres connections. ARCHITECTURE.md lists each fix.

The ball pipeline doesn't break: it's one write and one publish per ball, whatever the number of fans. Fan-out is horizontal because every replica subscribes to Redis. Measured: 1000 clients on one small instance at p99 309 ms."

## Other things they may ask
- **Epoch fencing:** a lock isn't enough. A leader can pause (GC, network) and wake up after its lock expired. So every ball insert is `UPDATE … WHERE last_seq = $expected AND leader_epoch <= $myEpoch`. A stale leader's update matches 0 rows, and it steps down. Test: 'a zombie leader with a stale epoch is fenced'.
- **Why an HMAC RNG?** Deterministic, so a new leader continues the same game exactly, and the AI can write the next 10 overs' commentary in one call. Secret, so nobody can predict balls from the public code.
- **Prediction locking:** the `FOR SHARE` read of the match row serialises the pick with the ball's `UPDATE`; the unique index blocks duplicates; scoring is idempotent through the `over_results` primary key.
- **Rate limit across 2 replicas:** a Lua script on a Redis sorted set makes reserving a slot atomic.
- **Why 2.2 s?** The rule is at least one ball every 3 s. 2.2 s plus a 0.5 s lock TTL plus a 50 ms poll keeps even a `kill -9` failover under 3 s.

## 4. What broke, and how was it fixed?
Three real ones, with the tests that now cover them (`tests/ai-evals/audit.eval.test.ts`):
- **AI commentary silently stopped.** One LLM call per over used up the 400-call daily cap after about 90 minutes of watching, and nothing on `/status` said so. Fix: one call per 10 overs (`planBlock` in `server/src/ai/commentary.ts`), AI summaries only while someone is watching, and a "skipped by the daily cap" counter on `/status`.
- **Ask answered the wrong question.** "How many runs did Virat Kohli score?" matched the word "score" and returned the team score. Every number was real, so the guard passed it. Fix: words we don't know stop the router (`server/src/ai/vocabulary.ts`).
- **The guard checked numbers, not meaning.** "9 off 21" passed when the truth was 21 off 9. Fix: numbers are grouped by what they count (`wrongClaim` in `server/src/ai/guard.ts`).

The lesson: 106 evals passed the whole time, because none of them asked about someone who wasn't in the match.

## 5. Where did AI help, and where did you check it or not use it?
Prepare this in your own words; they check that you understand it. Facts to build on:
- AI wrote most of the code. The README's AI usage log lists what was checked and changed.
- At runtime, AI only phrases text. Scores, prediction points, leaderboard, replay and Ask facts are plain code.
- **Why not a local model as the fallback?** The server sustains only 20% of each CPU core and also runs both replicas, Postgres and Redis. A model writing 27 lines a minute would put the live feed at risk, so the fallback is lines written by AI ahead of time.
