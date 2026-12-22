# Progress log

New entries go at the top. Each entry has: date and time (IST), what was done, next steps, known issues, and gate results.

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
