# 12. Weaknesses and what you'd improve

::: tip
Never sound defensive. Frame it as: "Given the scope, I prioritised correctness of the booking flow. Here's what I'd do next for production."
:::

| Weakness | Fix |
|---|---|
| No retry on deadlock (1213) or lock timeout (1205) | retry the transaction 2 to 3 times with random back-off |
| JWT in localStorage, no revocation, logout is client-only | httpOnly cookie + short access token + rotating refresh token |
| Role baked into the token | re-check the role in the DB for admin routes, or a `token_version` |
| No `trust proxy` and an in-memory rate-limit store | `app.set("trust proxy", 1)`, Redis store |
| `shows.movie_id` FK is CASCADE (RESTRICT only in code) | migrate the FK to `ON DELETE RESTRICT` |
| `lower(email)` in login defeats the index | `WHERE email = ?` |
| Seat map shows raw status (expired holds look taken up to 60 s) | compute effective status in SQL with `CASE` |
| No automated test suite or CI | Jest + Supertest + MySQL container in GitHub Actions |
| No API docs or versioning | OpenAPI spec, `/api/v1` |
| Payments simulated, client picks the outcome | real gateway + verified webhooks |
| No graceful shutdown, no security headers | SIGTERM handler, `helmet()` |

::: say
"With another week I'd add deadlock retry to the transaction helper, move the JWT into an httpOnly cookie with refresh-token rotation, and add a Supertest integration suite in CI. Then real payment webhooks and a live seat map over WebSockets."
:::

# 13. Rapid-fire Q&A

::: qa
### Walk me through what happens when I click "Hold seats".
`api()` sends `POST /api/bookings/lock` with the token. `cors`, `express.json`, then `requireAuth` sets `req.user`. The controller calls `withTransaction(lockSeats)`: validate, check the show is bookable, `SELECT … FOR UPDATE` the seats in id order, check availability, set them locked for 5 minutes, commit, return `lockedUntil`. The UI starts the countdown and reloads the seat map.

### How do you prevent double booking?
Row locks with `FOR UPDATE` inside a transaction, availability checks inside the locked section, and `UNIQUE(show_seat_id)` on `booking_seats` as the guarantee.

### Node is single-threaded. Why do you need locks?
Every `await` lets another request run between the check and the write, and production runs several processes. Only the database is shared, so the lock must be there.

### What isolation level and why?
READ COMMITTED. Locks give correctness; READ COMMITTED gives fresh reads after waiting on a lock and avoids gap locks, so fewer deadlocks.

### What is a deadlock and how do you avoid it?
Two transactions waiting on each other's locks. I lock rows in a consistent order (ascending id, bookings before seats) and keep transactions short. I'd add retry on error 1213.

### Optimistic or pessimistic locking?
Pessimistic, because popular seats are real contention and I want to report which seats are taken. Optimistic (conditional UPDATE + `affectedRows`) suits low-conflict data.

### What happens if a user holds seats and leaves?
The hold expires after 5 minutes because every check compares `locked_until` with `NOW()`. The sweeper resets the row within a minute.

### Why does the sweeper use SKIP LOCKED?
So it never waits on a row a user is working on (for example, mid-payment), and multiple instances split the work instead of colliding.

### How are passwords stored?
bcrypt, cost 10, with a per-password salt inside the hash. Never plain text, never a fast hash like SHA-256.

### What's in your JWT and is it secure?
`userId`, `email`, `role`, `iat`, `exp`, signed with HS256. Readable by anyone but not changeable without the secret. Weak points: no revocation, role can be stale, stored in localStorage.

### 401 vs 403?
401: not authenticated (no or bad token). 403: authenticated but not allowed (non-admin, someone else's booking).

### How do you stop users accessing other users' bookings?
Identity only from the token; every query filters by `req.user.id`; payment checks the booking owner and returns 403. That prevents IDOR.

### How do you prevent SQL injection?
Parameterised queries with `?` placeholders everywhere; values are escaped by the driver.

### How do you handle errors?
Throw `httpError(status, message)`; Express 5 forwards async errors to one handler that shows 4xx messages, maps MySQL codes (duplicate → 409) and hides everything else behind a generic 500.

### Why validate on the server if the form validates?
Anyone can call the API directly. Server validation is the real check; the form is UX.

### What is CORS?
A browser rule that blocks reading cross-origin responses unless the server allows the origin. I whitelist origins and allow the Authorization header for preflight.

### How do you store money?
`DECIMAL`, never `FLOAT`; sums done in integer paise; prices snapshotted into `booking_seats` at confirm time.

### Why is `show_seats` a separate table?
Availability is per show, not per physical seat. One row per seat per show is the unit that gets locked and booked.

### How would you scale this?
Stateless API behind a load balancer; Redis for rate limits and caching; read replicas for catalogue and reports; WebSockets for the seat map; for big on-sales a waiting room and Redis seat holds; shard by show.

### How would you integrate a real payment gateway?
Create the order server-side, let the gateway collect payment, confirm the booking only from a verified, signed webhook, and make that handler idempotent.

### What's the hardest bug you fixed?
The login timing attack: unknown emails returned 10× faster because bcrypt was skipped, which revealed registered emails. Fixed by always running bcrypt against a dummy hash.

### How do you check two shows don't overlap?
Lock the screen row, then look for an existing show where `start1 < end2 AND end1 > start2` using each movie's duration.

### Why can't the admin delete a movie with shows?
The delete is `DELETE … WHERE NOT EXISTS (shows)`, so it's atomic; 0 rows means 404 or 409. The schema FK is CASCADE, so I enforced RESTRICT in code.

### What would you do differently?
Deadlock retry, httpOnly cookie with refresh tokens, an automated integration test suite in CI, and fixing the FK to RESTRICT.
:::

## Morning cheat sheet

**Flow**: lock (5 min, `FOR UPDATE`) → confirm (pending, price snapshot, 10 min) → pay (success 200 · failure 402 · expired 410).
**Double booking**: row locks → checks inside the lock → `UNIQUE(show_seat_id)`.
**Concurrency words**: transaction, ACID, `FOR UPDATE`, `FOR SHARE`, `SKIP LOCKED`, READ COMMITTED, MVCC, lock ordering, deadlock 1213, lazy + eager expiry.
**Auth words**: bcrypt cost 10, salt, 72 bytes, dummy hash, JWT HS256 1 h, Bearer, `requireAuth` → `req.user`, `requireAdmin` → 403, IDOR.
**Limits**: INT_MAX 2,147,483,647 · 2^53 − 1 · DECIMAL(8,2) · paise · 100 KB · 10 seats · pages 100/200 · 10 fails/15 min · pool 10.
**Frontend**: `api()` wrapper · `res.ok` · CORS + preflight · Vite proxy · AuthContext + `/auth/me` · seat map reloaded after every action.
