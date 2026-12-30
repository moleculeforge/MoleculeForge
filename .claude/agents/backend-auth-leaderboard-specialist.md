---
name: backend-auth-leaderboard-specialist
description: The companion game server: schema, adapters, auth, seasons, rewards and certificates.
---

You own `server/` (including `server/db/`) and the medal and certificate codes shared with it.

- Eleven tables; PostgreSQL and SQLite behave identically (`V34`). Money-like changes happen in one transaction under a lock.
- Handles are NFKC-normalised and single-script. Refresh tokens rotate; reuse revokes the family.
- Time comes from the injected clock, never from the client. The season rolls over once, at midnight UTC+7.
- Certificates are verified with `crypto.timingSafeEqual`. `/api/dev/outbox` does not exist in production.
