# 12. Background jobs: the expiry sweeper

::: lead
Not everything happens in response to a request. Abandoned holds and unpaid bookings need cleaning up on a timer. This chapter covers how the sweeper works, why it's safe to run alongside live traffic, and how you'd run it at scale.
:::

## 12.1 The scheduler (`src/utils/expirySweeper.js`)

```js
const SWEEP_INTERVAL_MS = Number(process.env.SWEEP_INTERVAL_MS) || 60 * 1000;

async function sweepOnce() {
  try {
    const result = await withTransaction((client) => expirePendingBookings(client));
    if (result.bookingsCancelled > 0 || result.seatsFreed > 0) console.log(`Expiry sweeper: …`);
  } catch (err) {
    console.error("Expiry sweeper failed:", err);       // never crash the server
  }
}

function startExpirySweeper() {
  const timer = setInterval(sweepOnce, SWEEP_INTERVAL_MS);
  timer.unref();
  return timer;
}
```

| Detail | Why |
|---|---|
| Started inside `app.listen`'s callback | Only runs once the server is actually up and the DB connection was verified |
| `try/catch` around each sweep | An error in a timer callback would otherwise be an unhandled rejection, which can crash the process. A failed sweep just logs and tries again next minute. |
| `timer.unref()` | Tells Node "don't keep the process alive just for this timer". The process can exit cleanly (tests, shutdown) without someone calling `clearInterval`. |
| Reuses `withTransaction` | The same rollback and connection-release guarantees as API requests |
| Logs only when it did something | Avoids log spam every minute |

## 12.2 What one sweep does (`src/queries/sweeper.js`)

All in **one transaction**:

**Part 1: cancel expired pending bookings**

```sql
SELECT b.booking_id FROM bookings b
WHERE b.status = 'pending'
  AND EXISTS (SELECT 1 FROM booking_seats bs
              JOIN show_seats ss ON ss.show_seat_id = bs.show_seat_id
              WHERE bs.booking_id = b.booking_id
                AND (ss.locked_until IS NULL OR ss.locked_until <= NOW(3)))
ORDER BY b.booking_id
FOR UPDATE SKIP LOCKED;
```

then, for those ids:

1. `UPDATE bookings SET status='cancelled' WHERE booking_id IN (?) AND status='pending'`. The extra `status='pending'` is a **defensive re-check**.
2. Lock their seat rows (`FOR UPDATE`, ordered), and reset them to `available` with lock fields cleared.
3. `DELETE FROM booking_seats WHERE booking_id IN (?)`, which frees the UNIQUE slot so the seats can be booked again.

**Part 2: free "lone" expired locks**: seats locked by `lockSeats` but never confirmed (no booking_seats row):

```sql
SELECT ss.show_seat_id FROM show_seats ss
WHERE ss.status = 'locked' AND ss.locked_until IS NOT NULL AND ss.locked_until <= NOW(3)
  AND NOT EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.show_seat_id = ss.show_seat_id)
ORDER BY ss.show_seat_id
FOR UPDATE SKIP LOCKED;
```

→ reset to `available`.

Returns `{ bookingsCancelled, seatsFreed }` for the log line.

## 12.3 Why it's safe alongside live traffic

- **`SKIP LOCKED`**: any booking or seat currently locked by a user transaction (e.g. mid-payment) is skipped, not waited on. The sweeper never slows users down, and never cancels a booking a payment is busy confirming.
- **Same lock order as the API** (bookings → show_seats, ascending ids), so it can't deadlock with payment or lock requests.
- **Idempotent**: running it twice in a row changes nothing the second time. If two server instances run it at the same moment, `SKIP LOCKED` makes them pick **disjoint** rows instead of fighting.
- **Not required for correctness** (lazy expiry, Chapter 11.6).

::: say
"The sweeper is a `setInterval` job that runs one transaction a minute. It cancels pending bookings whose payment window has passed and frees expired holds. It uses `FOR UPDATE SKIP LOCKED`, so it never waits on, or interferes with, a row a user's transaction is touching, and it follows the same lock ordering as the API so it can't deadlock. If several instances run it, `SKIP LOCKED` divides the work instead of duplicating it."
:::

## 12.4 Limitations and production alternatives

::: gotcha
- **Runs in every app instance.** With 5 servers there are 5 sweepers. That's safe (SKIP LOCKED, idempotent) but wasteful. Options: a single dedicated worker process, a **leader election / advisory lock** (`SELECT GET_LOCK('sweeper', 0)` so only one instance sweeps at a time), or an external scheduler.
- **Granularity**: rows are physically freed up to about 60 s late (correctness is still exact thanks to lazy expiry).
- **One big transaction**: a huge backlog (say 100 000 expired rows after downtime) would be one large transaction holding many locks. Production code would **batch**, e.g. `LIMIT 500` per iteration.
- **No graceful shutdown**: on SIGTERM the process just exits. A mid-sweep transaction is rolled back by MySQL (safe), but a clean shutdown would stop the timer, finish in-flight requests (`server.close()`), then `pool.end()`.
:::

| Alternative | When |
|---|---|
| **Cron / scheduled job** (`node-cron`, a Kubernetes CronJob, a platform scheduler) | Job independent of the web process |
| **Job queue** (BullMQ on Redis, RabbitMQ, SQS) with a **delayed job** per booking: "check booking 12 at 10:15" | Exact-time actions, retries, visibility into failures |
| **Redis key expiry** for holds (`PX 300000`) | Holds vanish automatically, with no sweeper for locks |
| **MySQL Event Scheduler** (`CREATE EVENT … EVERY 1 MINUTE`) | Keeps logic inside the DB; harder to test and version |
