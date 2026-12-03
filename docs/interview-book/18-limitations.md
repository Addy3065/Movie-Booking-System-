# 18. Known limitations and how you'd improve them

::: lead
"What would you do differently?" and "What are the weaknesses?" are guaranteed questions. A candidate who lists real, specific weaknesses, with fixes, sounds senior. Here is the list, ordered roughly by importance.
:::

::: tip
Framing: "Given the scope, I prioritised correctness of the booking flow. These are the things I'd do next for production." Never sound defensive. Each item below has a cause, its impact, and a fix.
:::

## 18.1 Correctness and robustness

| # | Limitation | Impact | Fix |
|---|---|---|---|
| 1 | **No deadlock / lock-timeout retry** in `withTransaction` | A rare deadlock (1213) or lock wait timeout (1205) becomes a 500 | Retry the callback 2–3× with jittered back-off on those codes |
| 2 | **`shows.movie_id` FK is `ON DELETE CASCADE`**; RESTRICT is only in app code | A manual SQL delete would wipe shows | Migrate the FK to `ON DELETE RESTRICT` |
| 3 | **Seat map shows raw status**: expired holds look taken until swept (up to 60 s) | Slightly stale UI | Compute effective status in SQL with `CASE … locked_until <= NOW(3)` |
| 4 | **Cancelling deletes `booking_seats`** (needed to free the UNIQUE slot) | Lose which seats a cancelled booking had | Keep rows with an `active` flag + unique on a generated column |
| 5 | **Updating a movie's duration isn't re-checked** against existing shows | Can create overlaps after the fact | Re-run the overlap check for that movie's future shows in the update |
| 6 | **No buffer between shows** in the overlap check | Unrealistic back-to-back scheduling | Add a configurable cleaning interval |
| 7 | Sweeper does **one unbounded transaction** | A huge backlog means a big lock footprint | Process in batches (`LIMIT 500`) |
| 8 | **No graceful shutdown** | In-flight requests cut off on deploy | SIGTERM handler: `server.close()`, `clearInterval`, `pool.end()` |
| 9 | **Timezone handling is implicit** (DB server time, JS dates) | Bugs if the DB, server and users are in different zones | Pin the DB session `time_zone = '+00:00'`, store UTC, convert at the UI |
| 10 | `getAllShows` uses `LIKE` for city, cinemas use `=` | `%` wildcards accepted; inconsistent | Use `=`, or a `cities` table with ids |

## 18.2 Security

| # | Limitation | Fix |
|---|---|---|
| 11 | **JWT in localStorage** (XSS-stealable) | httpOnly Secure SameSite cookie + CSRF protection |
| 12 | **No token revocation / refresh**; logout is client-only | Short access token + rotating refresh token in DB; or a `jti` denylist in Redis |
| 13 | **Role baked into the token** | Re-read the role for admin routes, or a `token_version` column |
| 14 | **No `trust proxy`** behind Caddy, so the rate limit keys on the proxy IP | `app.set("trust proxy", 1)` |
| 15 | **In-memory rate-limit store** | Redis store for multi-instance deployments |
| 16 | **No rate limit on booking endpoints** | Per-user limits on lock/confirm; cap concurrent held seats per user |
| 17 | `jwt.verify` doesn't pin the algorithm | `{ algorithms: ["HS256"] }` |
| 18 | No security headers | `helmet()`; `app.disable("x-powered-by")` |
| 19 | `lower(email)` in the login query defeats the index | `WHERE email = ?` (input is already lower-cased) or a functional index |
| 20 | Register reveals whether an email exists | Email-verification flow with a uniform response |

## 18.3 API design and code quality

| # | Limitation | Fix |
|---|---|---|
| 21 | `DELETE` with a JSON body for releasing seats | `POST /bookings/release`, or model holds as resources |
| 22 | Mixed naming (`showId` in bodies vs `movie_id` in queries/columns) | Pick one convention (camelCase JSON, mapped at the DB layer) |
| 23 | Business logic lives in the query modules (no service layer) | Add services for rules; keep repositories pure SQL |
| 24 | Validation is hand-written | Zod/Joi schemas as route middleware, which also generate docs |
| 25 | No API documentation | OpenAPI/Swagger spec |
| 26 | No API versioning | `/api/v1/...` |
| 27 | `server.js` builds and starts the app in one file | Split `app.js` (export) and `server.js` (listen) for Supertest |
| 28 | No automated unit/integration suite or CI | Jest + Supertest + MySQL container in GitHub Actions |
| 29 | No idempotency keys for POSTs | `Idempotency-Key` header storage for confirm/pay |
| 30 | Payments simulated, client chooses the outcome | Real gateway + verified webhooks (Chapter 16.8) |

## 18.4 Product features you might be asked about

- **Cancellation and refunds** by users (the schema already has `refunded`).
- **Email/SMS tickets** with a QR code (async via a job queue).
- **Real-time seat map** via WebSockets or Server-Sent Events.
- **Search and pagination** for movies; posters; genres.
- **Dynamic pricing**, coupons, convenience fees.
- **Seat-gap rules** (don't leave single empty seats).
- **Audit log** of admin actions.

::: say
"If I had another week I'd do three things first: add deadlock retry to the transaction helper, move the JWT to an httpOnly cookie with refresh-token rotation, and add a Supertest integration suite in CI. After that, real payment webhooks and a real-time seat map."
:::
