# Submission form draft

- **GitHub repository:** https://github.com/Muksith18/krikbuzz-live
- **Live link:** https://dd4c7lc3oddv8.cloudfront.net

## What you built, in 3 lines (about 520 of 600 characters; check again before submitting)

```
Krikbuzz Live: an always-live T20 match centre where every ball reaches every fan well under 1 s (p99 309 ms at 1,000 fans), with over-by-over predictions, a live leaderboard, moderated chat and an AI that answers only from match data.
Built with a React PWA, Fastify and WebSockets on 2 replicas over Redis pub/sub, Postgres, an epoch-fenced simulator leader and a guard that rejects any AI number, name or event not in the facts; on AWS EC2 + CloudFront.
Next: a horizontal WebSocket tier, sharded chat rooms and real data feeds.
```

Every claim above is backed by a test or a measurement in the README. The AI interview starts from this text, so be ready to explain each one (see `docs/WALKTHROUGH.md`).

## Final checklist (27 Dec)
- [ ] Repo is public, with commits across the days
- [ ] No secrets in the repo or its history (gitleaks job is green)
- [ ] Live link works in an incognito window: scoreboard, WebSocket, signup, predict, chat, ask
- [ ] README has setup, `.env.example`, test logins, feature status and the AI usage log
- [ ] ARCHITECTURE.md has the diagram, data model and trade-offs
- [ ] `TARGET_URL=<live> pnpm test:contract` is 10/10, and the live-smoke badge is green
- [ ] Deploy freeze from 9 PM IST
