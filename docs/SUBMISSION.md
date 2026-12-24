# Submission form (final)

- **GitHub repository:** https://github.com/Muksith18/krikbuzz-live
- **Live link:** https://dd4c7lc3oddv8.cloudfront.net

## What you built, in 3 lines (542 of 600 characters)

```
Krikbuzz Live is an always-live T20 match centre: every ball reaches every fan in under 1 s, with over predictions, a live leaderboard, moderated chat, and Ask the match, which answers only from match data.
Built with React PWA, Fastify and WebSockets on 2 replicas with Redis pub/sub and Postgres, on AWS EC2 behind CloudFront. Reconnecting fans replay missed balls by seq, and a grounding guard checks AI text against the match facts.
Next: spread WebSockets across more servers, split chat into rooms, and connect a real cricket data feed.
```

Every claim above is backed by a test or a measurement in the README. The AI interview starts from this text, so be ready to explain each one (see `docs/WALKTHROUGH.md`).

## Final checklist (submitting 24 Dec)
- [ ] Repo is public, with commits across the days
- [ ] No secrets in the repo or its history (gitleaks job is green)
- [ ] Live link works in an incognito window: scoreboard, WebSocket, signup, predict, chat, ask
- [ ] README has setup, `.env.example`, test logins, feature status and the AI usage log
- [ ] ARCHITECTURE.md has the diagram, data model and trade-offs
- [ ] `TARGET_URL=<live> pnpm test:contract` is 10/10, and the live-smoke badge is green
- [ ] Deploy freeze from 9 PM IST
