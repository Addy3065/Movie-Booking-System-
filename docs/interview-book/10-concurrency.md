# 10. Concurrency: transactions, locks and the double-booking problem

::: lead
This is the chapter that makes your project stand out. Most CRUD projects never deal with concurrency; yours is built around it. Expect follow-up after follow-up here, so understand every line.
:::

## 10.1 The problem: a race condition

A **race condition** is when the result depends on the timing of concurrent operations. The naïve booking code:

```js
const seat = await query("SELECT status FROM show_seats WHERE show_seat_id = 101");
if (seat.status !== "available") throw httpError(409, "Taken");
await query("UPDATE show_seats SET status = 'locked', locked_by = ? WHERE show_seat_id = 101", [me]);
```

Two users click seat 101 at the same moment:

```text
time   Request A (Riya)                      Request B (Karan)
 t1    SELECT status → 'available'
 t2                                          SELECT status → 'available'
 t3    UPDATE … locked_by = Riya
 t4                                          UPDATE … locked_by = Karan   ← overwrites!
 t5    200 "Seats locked"                     200 "Seats locked"
       Both think they hold seat 101. Both may pay. Double booking.
```

This is the classic **check-then-act** (or **read-modify-write**) race. The gap between the check (t1) and the act (t3) lets another request slip in.

::: tip
"But Node is single-threaded!" Yes, but each `await` yields the thread. Request A's `await query(SELECT)` pauses A and lets B run. And with several Node processes or servers, they truly run in parallel. **Application-level locks (a JS variable, a Map) don't work** across processes. The only shared component is the database, so that's where the race must be solved.
:::

## 10.2 Transactions and ACID

::: def
A **transaction** is a group of SQL statements that succeed or fail **as a unit**: `BEGIN` … `COMMIT` (keep all changes) or `ROLLBACK` (undo all changes).
:::

| Property | Meaning | In Marquee |
|---|---|---|
| **Atomicity** | All or nothing | `confirmBooking` inserts the booking, inserts booking_seats, and extends locks. If any step throws, ROLLBACK undoes all of them, so there's never a booking without seats. |
| **Consistency** | Constraints hold before and after | FKs, UNIQUE, CHECK are always satisfied at commit. |
| **Isolation** | Concurrent transactions don't see each other's half-done work | Riya's transaction can't see Karan's uncommitted lock; row locks serialise conflicting writes. |
| **Durability** | Committed data survives crashes | InnoDB writes to its redo log before COMMIT returns. |

### The `withTransaction` helper (`src/utils/transaction.js`)

```js
async function withTransaction(callback) {
  const client = await pool.getConnection();          // 1. one dedicated connection
  let broken = false;
  try {
    await client.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");  // 2.
    await client.beginTransaction();                   // 3. BEGIN
    const result = await callback(client);             // 4. all queries use `client`
    await client.commit();                             // 5. COMMIT
    return result;
  } catch (err) {
    try { await client.rollback(); }                   // 6. ROLLBACK on any error
    catch (rollbackErr) { broken = true; console.error("ROLLBACK failed:", rollbackErr); }
    throw err;                                         // 7. re-throw → error handler
  } finally {
    if (broken) client.destroy();                      // 8. bad connection: throw it away
    else client.release();                             //    good connection: back to pool
  }
}
```

Why each detail matters:

1. **Same connection**: a transaction belongs to a connection. If statements went through `pool.query`, each could use a *different* connection, outside the transaction.
2. `SET TRANSACTION ISOLATION LEVEL` (without `SESSION`) applies only to the **next** transaction on this connection, so it doesn't leak to other code that reuses the pooled connection.
3. & 5. Explicit BEGIN/COMMIT.
4. The callback pattern guarantees commit/rollback/release happen in one place. Callers can't forget them.
6. Any thrown error (validation 400, business 409, DB error) undoes partial writes.
7. Re-throwing lets Express 5 send the error response.
8. If ROLLBACK itself fails (e.g. the network died), the connection is in an unknown state: maybe still inside a transaction and holding locks. Returning it to the pool would poison the next request, so it's **destroyed**. Releasing healthy connections prevents **pool exhaustion**.

::: say
"All multi-step writes go through a `withTransaction` helper. It checks out one connection, sets the isolation level, begins, runs my callback, commits, and on any error rolls back and re-throws. The `finally` always releases the connection, or destroys it if rollback failed so a broken connection never goes back into the pool. Business-rule errors thrown inside the callback automatically roll back partial changes."
:::

## 10.3 Isolation levels and anomalies

| Anomaly | What happens |
|---|---|
| **Dirty read** | You read another transaction's **uncommitted** change, which may be rolled back |
| **Non-repeatable read** | You read a row twice and get different values, because someone committed in between |
| **Phantom read** | You run the same range query twice and new rows appear |
| **Lost update** | Two transactions read, modify and write the same row; one write overwrites the other |

| Level | Dirty | Non-repeatable | Phantom | Notes |
|---|---|---|---|---|
| READ UNCOMMITTED | possible | possible | possible | almost never used |
| **READ COMMITTED** (used here) | prevented | possible | possible | each statement sees the latest committed data |
| REPEATABLE READ (**MySQL default**) | prevented | prevented | mostly prevented (InnoDB next-key locks) | whole transaction reads one snapshot |
| SERIALIZABLE | prevented | prevented | prevented | plain SELECTs become locking reads; most blocking |

### How InnoDB reads: MVCC

InnoDB keeps old versions of rows in its **undo log**. A plain `SELECT` (a **consistent / non-locking read**) reads a **snapshot**, never blocks, and is never blocked by writers.

- In **REPEATABLE READ**, the snapshot is taken at the **first** read in the transaction and reused for every later plain SELECT.
- In **READ COMMITTED**, every plain SELECT takes a **fresh** snapshot.
- **Locking reads** (`SELECT … FOR UPDATE / FOR SHARE`), `UPDATE` and `DELETE` always read the **latest committed** version and take locks, at any isolation level.

### Why READ COMMITTED here (a strong answer)

1. **Fresh data after waiting on a lock.** In `confirmBooking`, the transaction first runs `assertShowBookable` (a plain SELECT), then `SELECT … FOR UPDATE` on the seats (which may **wait** for another transaction), then a *plain* SELECT that gathers seat details, including the `EXISTS (SELECT 1 FROM booking_seats …)` check. Under REPEATABLE READ, the snapshot would date from the first statement, *before* the wait, so that later plain SELECT could miss a booking the other transaction just committed. Under READ COMMITTED it sees the latest committed state. The same applies to the `has_booking` subquery inside the lock query: MySQL doesn't lock rows read by a subquery unless the subquery has its own locking clause, so the subquery is a consistent read and must be fresh.
2. **Fewer gap locks, so fewer deadlocks.** In REPEATABLE READ, InnoDB uses **next-key locks** (a row plus the gap before it) to prevent phantoms. Under READ COMMITTED, locking reads lock only the matching index records, with no gap locks except for foreign-key and duplicate-key checks. Less locking means less contention and fewer deadlocks for a high-traffic seat table.
3. **Phantoms don't matter here.** We lock specific, pre-existing rows by primary key. We never rely on "no new rows can appear in this range".

::: say
"I use READ COMMITTED deliberately. The correctness comes from explicit row locks with `SELECT … FOR UPDATE`, not from snapshot isolation. READ COMMITTED means any plain read after waiting on a lock sees the latest committed data rather than a stale snapshot from the start of the transaction, and it avoids InnoDB's gap locking, which reduces deadlocks. Since every row I lock already exists, phantoms aren't a concern."
:::

## 10.4 Pessimistic locking with `SELECT … FOR UPDATE`

`FOR UPDATE` places an **exclusive (X) row lock** on every row the SELECT returns, held **until COMMIT or ROLLBACK**.

| Another transaction tries… | While I hold X lock on row 101 |
|---|---|
| plain `SELECT` row 101 | **does not wait**; reads the last committed version (MVCC) |
| `SELECT … FOR UPDATE` row 101 | **waits** until I commit |
| `SELECT … FOR SHARE` row 101 | **waits** |
| `UPDATE`/`DELETE` row 101 | **waits** |

The real lock query in `lockSeats`:

```sql
SELECT ss.show_seat_id, ss.status, ss.locked_by,
       (ss.locked_until IS NOT NULL AND ss.locked_until > NOW(3)) AS lock_active,
       EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.show_seat_id = ss.show_seat_id) AS has_booking
FROM show_seats ss
WHERE ss.show_id = ? AND ss.show_seat_id IN (?)
ORDER BY ss.show_seat_id
FOR UPDATE
```

The same race from 10.1, now with row locks:

```text
time   Request A (Riya)                          Request B (Karan)
 t1    BEGIN
 t2    SELECT … 101 FOR UPDATE  → gets X lock,
       status 'available'
 t3                                              BEGIN
 t4                                              SELECT … 101 FOR UPDATE  → BLOCKS (waits)
 t5    UPDATE … status='locked', locked_by=Riya
 t6    COMMIT  → lock released
 t7                                              … unblocks, reads LATEST row:
                                                 status 'locked', locked_by Riya, lock_active 1
 t8                                              → unavailable = [101] → throw 409 → ROLLBACK
       Riya: 200 "Seats locked"                  Karan: 409 "Some seats are no longer available"
```

The check and the write are now **atomic with respect to other lockers**: nobody can get between Riya's check and Riya's update.

### The availability rule

```js
const unavailable = rows.filter((r) =>
  r.status === "booked" ||
  r.has_booking ||
  (r.status === "locked" && r.lock_active && r.locked_by !== uid)
).map((r) => r.show_seat_id);
```

A seat can be locked by me if it is **not booked**, **not in any booking**, and **not actively held by someone else**. "Locked but expired" (`lock_active = 0`) counts as free: that's **lazy expiry** (Chapter 11). Re-locking my own held seat is allowed and simply extends the hold.

### All-or-nothing

If you request seats [101, 102, 103] and only 103 is taken, **nothing** is locked: the code throws 409 with `unavailable: [103]` and the transaction rolls back. The frontend uses that list to refresh the map. Partial success would leave a user with seats they didn't choose together.

### Lock only what you need

`confirmBooking` locks in two steps:

```js
// lock only the show_seats rows; FOR UPDATE would also lock every joined table
await client.query(`SELECT show_seat_id FROM show_seats
                    WHERE show_id = ? AND show_seat_id IN (?)
                    ORDER BY show_seat_id FOR UPDATE`, [sid, ids]);
// then a plain (non-locking) SELECT joins shows, seats, seat_types for prices
```

A `FOR UPDATE` on a join locks the matching rows in **every** joined table, here the `shows` row and the `seat_types` rows. Then every concurrent booking for that show, or for any seat of the same type, would queue on those shared rows. Locking only `show_seats` keeps contention per-seat. That's why READ COMMITTED matters for the second, plain query (10.3).

## 10.5 `FOR SHARE`: shared locks

```sql
SELECT duration_min FROM movies WHERE movie_id = ? FOR SHARE   -- in createShow
```

A **shared (S) lock** lets other transactions also take S locks (read) but blocks X locks (update/delete) until commit. In `createShow`, it guarantees the movie can't be **deleted or have its duration changed** between reading the duration (used for the overlap check) and inserting the show. A concurrent `DELETE FROM movies` waits, and when it runs, its `NOT EXISTS (SELECT 1 FROM shows …)` check sees the new show and refuses.

::: gotcha
`FOR SHARE` and `SKIP LOCKED` are **MySQL 8** syntax. MariaDB uses `LOCK IN SHARE MODE` for shared locks, and only supports `SKIP LOCKED` from 10.6. The schema header says "MySQL 8"; run it on MySQL 8 or adapt that syntax.
:::

## 10.6 `FOR UPDATE SKIP LOCKED`: the sweeper never blocks users

The background sweeper (Chapter 12) looks for expired pending bookings:

```sql
SELECT b.booking_id FROM bookings b
WHERE b.status = 'pending' AND EXISTS ( …expired seat… )
ORDER BY b.booking_id
FOR UPDATE SKIP LOCKED
```

`SKIP LOCKED` means: lock the matching rows that are free, and **silently skip** rows another transaction has locked, instead of waiting. If a user is *right now* paying for booking 42 (their transaction holds its lock), the sweeper skips 42 and handles it next minute, if it's still expired. The sweeper never makes a user wait, and never fights with a payment. `SKIP LOCKED` is also the standard way to build a **job queue in SQL**: several workers each grab different unlocked rows.

| Clause | Behaviour on a locked row |
|---|---|
| `FOR UPDATE` | wait (up to `innodb_lock_wait_timeout`, 50 s default) |
| `FOR UPDATE NOWAIT` | fail immediately with an error |
| `FOR UPDATE SKIP LOCKED` | leave it out of the result |

## 10.7 Deadlocks and lock ordering

::: def
A **deadlock** happens when two transactions each hold a lock the other needs, so neither can proceed.
:::

```text
A: locks seat 101 ……… then wants seat 102 (waits for B)
B: locks seat 102 ……… then wants seat 101 (waits for A)   → deadlock
```

InnoDB detects the cycle almost instantly and **kills one transaction** (the one that did less work) with error `ER_LOCK_DEADLOCK` (1213); the other proceeds.

**Prevention used in Marquee: consistent lock ordering.**

- Every locking query on seats has `ORDER BY show_seat_id`, so rows are locked in ascending id order. If A and B both want {101, 102}, both lock 101 first. One gets it, the other waits, and a cycle is impossible.
- Across tables, every code path locks **bookings before show_seats**: payment (booking `FOR UPDATE` → seats `FOR UPDATE`), the sweeper (bookings → seats), and `releaseStalePendingBookings` inside `lockSeats` (bookings → then the seat lock query). The same global order everywhere means no cycles between those paths.
- Transactions are **short**: no network calls or user waits inside them.

::: gotcha
The code does not **retry** on deadlock. If one did happen, `ER_LOCK_DEADLOCK` isn't in `DB_ERRORS`, so the user would get a 500. Best practice: retry the whole transaction 2–3 times with a small random back-off on errors 1213 (deadlock) and 1205 (lock wait timeout). That would be a few lines inside `withTransaction`. A great improvement to mention.
:::

## 10.8 The database constraint as the last line of defence

Even if every application check failed, `UNIQUE(show_seat_id)` on `booking_seats` makes it **physically impossible** for one seat to be in two bookings. The second insert gets `ER_DUP_ENTRY`, which the error handler turns into a 409 and the transaction rolls back. Correctness doesn't depend on every developer remembering to lock correctly.

::: say
"There are three layers. Row-level locks serialise competing requests for the same seats. Explicit status and expiry checks inside the locked section decide who wins. And a unique constraint on `booking_seats.show_seat_id` guarantees at the storage level that one seat can never belong to two bookings, even if there were a bug in the first two layers."
:::

## 10.9 Pessimistic vs optimistic locking

| | **Pessimistic** (used) | **Optimistic** |
|---|---|---|
| Idea | Lock first, then work. Assumes conflicts are likely. | Work without locks, then check nothing changed at write time. Assumes conflicts are rare. |
| Mechanism | `SELECT … FOR UPDATE` | `version` column or conditional `UPDATE … WHERE status = 'available'`, then check `affectedRows` |
| On conflict | Others **wait** | The write affects 0 rows → retry or report conflict |
| Best for | Hot rows with real contention (popular seats at release time) | Low-contention data (editing a profile) |

**An optimistic version of seat locking** would be a single atomic statement:

```sql
UPDATE show_seats
SET status = 'locked', locked_by = ?, locked_until = NOW(3) + INTERVAL 5 MINUTE
WHERE show_seat_id IN (?)
  AND status <> 'booked'
  AND (status = 'available' OR locked_until <= NOW(3) OR locked_by = ?)
  AND NOT EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.show_seat_id = show_seats.show_seat_id);
-- if affectedRows < number of seats requested → ROLLBACK and return 409
```

This is also correct, because a single UPDATE is atomic and takes row locks itself. The project uses explicit `SELECT … FOR UPDATE` because it makes it easy to report **which** seats are unavailable (`unavailable: [...]`) and keeps the logic readable.

::: tip
If asked "How would you do this at Ticketmaster scale?": put seat holds in **Redis** (`SET seat:7:101 userId NX PX 300000`, which is atomic set-if-not-exists with a 5-minute expiry), use the SQL database only for confirmed bookings, add a **virtual waiting room / queue** for big on-sales, and shard by show or event. Redis TTL replaces the sweeper. Be clear that the DB unique constraint still guards the final booking.
:::

## 10.10 The pay-vs-expiry race (tested by `tests/race-pay.js`)

A subtle race: Riya's 10-minute payment window ends at 10:15:00.000. At 10:15:00.010, two things happen at once: Riya clicks **Pay**, and Karan tries to **lock** the same seat (which now looks expired).

- Karan's `lockSeats` calls `releaseStalePendingBookings`, which finds Riya's pending booking with expired seats and locks the **booking row** `FOR UPDATE`, then **re-checks** `status = 'pending'`.
- Riya's `processPayment` also locks the **booking row** `FOR UPDATE`.

Both start by locking the same booking row, so they are serialised:

```text
Case 1: Riya's payment locks the booking first
   → payment re-checks the seats: lock_active = 0 (expired) → outcome "expired"
   → booking cancelled, seats freed → Riya gets 410 Gone
   → Karan's re-check sees status 'cancelled' → skips it → locks the seat → 200

Case 2: Karan's lock locks the booking first
   → cancels Riya's pending booking, deletes its booking_seats, locks seat for Karan
   → Riya's payment then sees status 'cancelled' → 409 "Booking is already cancelled"
```

In both orders, **exactly one** person ends up with the seat, and **nobody pays for a seat they don't get**. The critical design detail: the payment checks `lock_active` *inside* the locked section, so a payment can never succeed after the window has closed, even by milliseconds.

The test script runs this race 10 times, plus 10 simultaneous `pay` calls on one booking (only one may succeed). `tests/race.js` fires **20 concurrent lock requests** (10 per user) at one seat and passes only if exactly one user ever got a 200.

::: say
"I wrote race tests that fire concurrent requests with `Promise.all`: twenty lock attempts on one seat from two users, which must produce exactly one winner, and ten simultaneous payments on one booking, which must succeed exactly once. I also tested payment racing against expiry, which is the subtle one. Both paths lock the booking row first and re-check its status, so they serialise cleanly."
:::
