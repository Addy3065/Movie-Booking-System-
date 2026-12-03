# 15. Testing

::: lead
Be honest here: the project has concurrency test scripts, not a full automated test suite. Know what the scripts prove, how you tested manually, and exactly what you would add.
:::

## 15.1 What exists: race-condition scripts

**`tests/race.js`**: concurrent seat locking.

```bash
node tests/race.js <token1> <token2> <showId> <showSeatId>
```

```js
for (let i = 0; i < 10; i++) {
  attempts.push({ user: 1, promise: lock(token1) });   // fired without awaiting
  attempts.push({ user: 2, promise: lock(token2) });
}
const statuses = await Promise.all(attempts.map((a) => a.promise));
// PASS only if every status is 200 or 409 AND only one user ever got 200
```

All 20 requests are in flight at once (`Promise.all`), so they genuinely compete for the same row. The pass condition is the business invariant: **exactly one user acquires the seat**. The same user may get several 200s (re-locking your own seat is allowed), but never both users.

**`tests/race-pay.js`**: payment races.

- **Test 1, double pay**: one pending booking, 10 simultaneous `POST /payments/pay`. Exactly one success; the booking ends `confirmed`, the seat `booked`, and exactly one `success` payment row. It checks the database directly with `pool.query`, not just HTTP statuses.
- **Test 2, pay vs stale release, 10 rounds**: each round creates a pending booking, sets its seat's `locked_until` to 1.5 seconds from now, sleeps a random 1.4–1.6 s so the requests land right on the expiry boundary, then fires user 1's pay and user 2's lock together. Invariants checked against the DB: pay and the other lock never both succeed; a 200 from pay means the booking is `confirmed`; a confirmed booking keeps its `booking_seats` and its seat is `booked`; a cancelled booking has no `booking_seats` left. It also prints how often each outcome occurred, showing that both orderings of the race really happen.

::: say
"Unit tests can't catch race conditions, so I wrote concurrency scripts that fire many simultaneous requests at the running API and then assert the invariants: one winner per seat, one successful payment per booking, and a consistent final DB state. I verified them against the database directly, not only via HTTP status codes."
:::

## 15.2 The testing pyramid, and what you'd add

| Level | What | Tools | Example for Marquee |
|---|---|---|---|
| **Unit** | One function, no I/O | Jest / Vitest / `node:test` | `parsePositiveInt("1e3")` throws 400; `parsePrice("0.005")` rejects; `parseDate("2026-02-31")` rejects; `errorHandler` maps `ER_DUP_ENTRY` → 409 |
| **Integration** | Route + middleware + real test DB | **Supertest** + a MySQL test container | `POST /bookings/lock` without a token → 401; with a user token on `/admin/movies` → 403; lock → confirm → pay → seat is `booked` |
| **Concurrency** | Invariants under parallel load | the existing scripts, k6, autocannon | 20 lockers, one winner |
| **End-to-end** | Real browser | Playwright | Log in, pick seats, pay, see booking |
| **Load** | Throughput and latency | k6, autocannon, JMeter | 500 users locking seats for one show |

Integration test sketch:

```js
const request = require("supertest");
test("non-admin cannot create a movie", async () => {
  const res = await request(app)
    .post("/api/admin/movies")
    .set("Authorization", `Bearer ${userToken}`)
    .send({ title: "X", duration_min: 100, language: "English" });
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ error: "Admin access required" });
});
```

::: tip
To make the app testable with Supertest, **export `app` separately from `app.listen()`** (e.g. an `app.js` that builds the app, and a `server.js` that starts it). Currently `server.js` does both, so tests would have to start a real server on a port. Mentioning this shows you understand testability as a design property.
:::

## 15.3 Testing time-based logic

Expiry logic depends on `NOW()`. Ways to test it without waiting 5 minutes:

- Directly set `locked_until` in the test DB to a moment just ahead, e.g. `NOW(3) + INTERVAL 1500000 MICROSECOND` (this is what `race-pay.js` does), or into the past to force immediate expiry.
- Make durations configurable via env (the sweeper interval already is).
- Call `expirePendingBookings` directly inside a transaction and assert the result counts. The query layer doesn't depend on Express, which makes this easy.

## 15.4 Manual testing done during development

- **curl/Postman** through every endpoint and error path: 400, 401, 403, 404, 409, 410, 402, 429.
- The seeded data covers every lifecycle state: a confirmed and paid booking, a past show, a pending booking with locked seats, and a cancelled and refunded booking.
- Headless-browser checks of the frontend (desktop and mobile) for the admin pages.
- Tested against **MySQL 8**, which the schema requires (CHECK constraints, `FOR SHARE`, `SKIP LOCKED`, CTEs).
