# 7. Concurrency: the core of the project

::: lead
Expect the deepest follow-up questions here. Understand the race, the lock, the isolation level, deadlocks and the last line of defence.
:::

## 7.1 The race condition

```text
time  Request A                         Request B
 t1   SELECT status of seat 101 → free
 t2                                     SELECT status of seat 101 → free
 t3   UPDATE seat 101 locked_by = A
 t4                                     UPDATE seat 101 locked_by = B   ← overwrites
      Both get 200. Double booking.
```

This is a **check-then-act** race. Node being single-threaded doesn't help: each `await` lets another request run, and multiple server instances truly run in parallel. A JS variable or Map can't be shared across processes, so **the database is the only place to solve it**.

## 7.2 Transactions and ACID

A **transaction** groups statements into one unit: `BEGIN … COMMIT` or `ROLLBACK`.

| | Meaning | Example |
|---|---|---|
| Atomicity | all or nothing | confirm inserts the booking, its seats and extends locks, or none of it |
| Consistency | constraints always hold | FK, UNIQUE, CHECK |
| Isolation | no seeing half-done work | row locks serialise conflicting writers |
| Durability | committed data survives a crash | InnoDB redo log |

```js
async function withTransaction(callback) {
  const client = await pool.getConnection();        // one connection for the whole transaction
  let broken = false;
  try {
    await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await client.beginTransaction();
    const result = await callback(client);
    await client.commit();
    return result;
  } catch (err) {
    try { await client.rollback(); } catch { broken = true; }
    throw err;                                       // → central error handler
  } finally {
    broken ? client.destroy() : client.release();   // never return a broken connection to the pool
  }
}
```

## 7.3 Pessimistic locking with `SELECT … FOR UPDATE`

`FOR UPDATE` puts an **exclusive row lock** on each returned row until COMMIT/ROLLBACK. Other `FOR UPDATE`, `UPDATE` and `DELETE` on that row **wait**; plain SELECTs don't (they read a snapshot via MVCC).

```sql
SELECT show_seat_id, status, locked_by,
       (locked_until > NOW(3)) AS lock_active,
       EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.show_seat_id = ss.show_seat_id) AS has_booking
FROM show_seats ss
WHERE show_id = ? AND show_seat_id IN (?)
ORDER BY show_seat_id
FOR UPDATE
```

```text
A: BEGIN; SELECT 101 FOR UPDATE → gets lock, free → UPDATE locked_by=A → COMMIT
B: BEGIN; SELECT 101 FOR UPDATE → WAITS … unblocks, sees locked_by=A → 409 → ROLLBACK
```

- A seat is available if it's **not booked**, **not in a booking**, and **not actively held by someone else**. An expired hold counts as free.
- **All or nothing**: if any requested seat is taken, nothing is locked; 409 with `unavailable: [ids]`.
- **Lock only what you need**: `FOR UPDATE` on a JOIN locks rows in every joined table, so confirm locks only `show_seats`, then reads prices with a plain SELECT.

## 7.4 Isolation levels and why READ COMMITTED

| Level | Dirty read | Non-repeatable | Phantom |
|---|---|---|---|
| READ UNCOMMITTED | yes | yes | yes |
| **READ COMMITTED** (used) | no | yes | yes |
| REPEATABLE READ (MySQL default) | no | no | mostly no (gap locks) |
| SERIALIZABLE | no | no | no |

::: say
"Correctness comes from explicit row locks, not from snapshot isolation. I use READ COMMITTED so any plain read after waiting on a lock sees the latest committed data instead of a stale snapshot from the start of the transaction, and because it avoids InnoDB's gap locks, which means fewer deadlocks. I only lock rows that already exist, so phantoms don't matter."
:::

## 7.5 `FOR SHARE` and `SKIP LOCKED`

| Clause | On a row someone else locked |
|---|---|
| `FOR UPDATE` | wait (default up to 50 s) |
| `FOR UPDATE NOWAIT` | error immediately |
| `FOR UPDATE SKIP LOCKED` | skip the row |
| `FOR SHARE` | shared lock: others can read-lock, nobody can update or delete |

- **Create show** reads the movie `FOR SHARE`, so it can't be deleted or have its duration changed mid-transaction.
- **The sweeper** uses `SKIP LOCKED`: a booking a user is paying for right now is skipped, never waited on. It's also how you build a **job queue in SQL** with several workers.

## 7.6 Deadlocks

Two transactions each hold a lock the other needs. InnoDB detects it and kills one (`ER_LOCK_DEADLOCK`, 1213). **Prevention used here:**

1. **Consistent order**: every seat lock has `ORDER BY show_seat_id`, so everyone locks in ascending order.
2. **Same table order everywhere**: bookings before show_seats (payment, sweeper, stale-booking release).
3. **Short transactions**: no network calls or user waits inside them.

::: gotcha
There is **no retry** on deadlock: a 1213 would become a 500. The fix is a few lines in `withTransaction`: retry 2 to 3 times with random back-off on 1213 and 1205 (lock wait timeout).
:::

## 7.7 Three layers against double booking

1. **Row locks** serialise competing requests.
2. **State checks inside the lock** decide who wins.
3. **`UNIQUE(show_seat_id)`** on `booking_seats` makes a second booking of the same seat impossible, even with a bug in layers 1 and 2.

## 7.8 Pessimistic vs optimistic

| | Pessimistic (used) | Optimistic |
|---|---|---|
| How | lock first (`FOR UPDATE`) | conditional `UPDATE … WHERE status = 'available'` or a version column, then check `affectedRows` |
| Conflict | others wait | 0 rows updated → retry or 409 |
| Best for | hot rows (popular seats) | rare conflicts (profile edits) |

I chose pessimistic because it makes it easy to report **which** seats are unavailable. At Ticketmaster scale: seat holds in **Redis** (`SET seat:7:101 user NX PX 300000`), a virtual waiting room, and the DB unique constraint still guarding the final booking.

## 7.9 The pay-vs-expiry race

At the exact moment a payment window ends, the user clicks Pay while another user locks the same seat. **Both code paths lock the booking row first and re-check its status**, so they run one after the other: either the payment sees the window expired (410, booking cancelled, the other user gets the seat), or the other user's lock cancels the stale booking first and the payment gets 409. Exactly one person gets the seat, and nobody pays for a seat they don't get.

**Tests**: `tests/race.js` fires 20 concurrent lock requests at one seat (exactly one winner); `tests/race-pay.js` fires 10 simultaneous payments on one booking (exactly one succeeds) and the pay-vs-expiry race.
