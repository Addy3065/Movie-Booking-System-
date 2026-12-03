# 8. The booking flow, expiry and background jobs

## 8.1 State machines

```text
Seat (show_seats.status):  available ──lock──► locked ──pay success──► booked
                               ▲                  │
                               └── release / expiry / payment failed

Booking (bookings.status): pending ──pay success──► confirmed
                              └──── failure / expiry ──► cancelled
```

Every transition happens inside a transaction with the rows locked, and checks the current state first, so an invalid transition (paying a cancelled booking) gets 409.

## 8.2 The three steps

| Step | Endpoint | What happens (one transaction each) | Result |
|---|---|---|---|
| **Lock** | `POST /bookings/lock` | validate 1 to 10 seats; show bookable (> 30 min away); cancel stale expired pending bookings on these seats; `FOR UPDATE`; all seats must belong to this show (else 404); all free (else 409); set `locked`, `locked_by`, `locked_until = NOW(3) + 5 min` | 200 `{lockedUntil}` |
| **Confirm** | `POST /bookings/confirm` | lock seats; each must be locked by me, still active, not already booked; total in paise; insert `bookings` (pending) and `booking_seats` with **price snapshot**; extend hold to **10 minutes** | 201 `{booking, payBy}` |
| **Pay** | `POST /payments/pay` | booking `FOR UPDATE`; not mine → 403; not pending → 409; seats still held by me and active? | success 200 · failure **402** · expired **410** |

On success: payment `success`, seats `booked`, booking `confirmed`. On failure or expiry: seats freed, `booking_seats` deleted (frees the UNIQUE slot), booking `cancelled`.

::: gotcha
In the expired branch the code **returns** an outcome instead of throwing. Throwing would roll back the transaction and undo the cancellation. The controller maps the outcome to 410.
:::

::: tip
Why separate lock and confirm? Lock is a cheap, reversible hold while the user reviews; confirm creates the financial record and fixes the price. It mirrors real ticketing UX.
:::

## 8.3 Expiry: lazy and eager

| | Lazy | Eager (sweeper) |
|---|---|---|
| How | every decision checks `locked_until > NOW(3)` | background job resets expired rows every 60 s |
| Effect | a hold is logically free the instant it expires | rows are physically cleaned; the seat map looks right |
| Needed for correctness? | **yes** | no, only display freshness |

## 8.4 The sweeper

`setInterval` every 60 s (`unref()`, so it doesn't keep the process alive) runs one transaction:

1. Find pending bookings with expired seats `FOR UPDATE SKIP LOCKED` → cancel them, free their seats, delete their `booking_seats`.
2. Find lone expired locks (never confirmed) `FOR UPDATE SKIP LOCKED` → reset to available.

It's **safe with live traffic** (skips rows users hold), **deadlock-free** (same lock order as the API), **idempotent**, and **multi-instance safe** (instances pick disjoint rows). In production: a dedicated worker, a job queue (BullMQ), or Redis key expiry.

## 8.5 "What happens if…"

| Scenario | Outcome |
|---|---|
| Two users lock the same seat at once | row lock serialises them; second gets 409 |
| User locks and closes the tab | hold expires at 5 min; sweeper resets it within a minute |
| Double-click Confirm | second sees `has_booking` → 409 |
| Double-click Pay | booking row lock; second sees `confirmed` → 409; charged once |
| Pay someone else's booking | 403 |
| Seat ids from another show | 404 |
| 11 seats | 400 |
| Lock 20 min before the show | 409 "Booking closes 30 minutes before" |
| DB down mid-transaction | rollback, 500, nothing half-written |
| Server crashes mid-transaction | MySQL rolls back automatically when the connection drops |

# 9. Admin features

## 9.1 Movies

- `POST` (201), `PUT` (full replacement) and `DELETE /api/admin/movies/:id`, all behind `requireAuth + requireAdmin`.
- **Read-after-write**: after INSERT/UPDATE the row is read back, so the response shows what the DB stored.
- **Delete with app-level RESTRICT**: one atomic `DELETE … WHERE NOT EXISTS (shows)`; 0 rows → 404 if missing, else **409 "Movie has shows"**.

## 9.2 Shows

**Create** (one transaction):

1. Lock the **screen** row `FOR UPDATE` (serialises show creation per screen).
2. Read the movie's duration `FOR SHARE`.
3. Show time must be in the future (DB clock).
4. **Overlap check**: intervals overlap if and only if `start1 < end2 AND end1 > start2` → 409 with `conflictingShows`.
5. Insert the show, then generate seats with `INSERT INTO show_seats … SELECT … FROM seats WHERE screen_id = ?`. No seats → 409 and everything rolls back.

**Delete**: lock all its `show_seats` `FOR UPDATE`; refuse with 409 if any seat is booked, in a booking or actively held; otherwise delete (seats go by CASCADE). Locking first means a user can't grab a seat between the check and the delete.

## 9.3 Reports and city filter

- `GET /admin/bookings`: filters (status, date range), `limit` (≤ 200) and `offset`.
- `GET /admin/reports/revenue`: `SUM` of successful payments per movie (a CTE maps bookings to shows, `LEFT JOIN` keeps movies with no sales).
- `GET /admin/reports/shows`: occupancy per show, using `NULLIF` against division by zero.
- **City filter**: `GET /cinemas?movie_id=&city=` lists cinemas with upcoming shows of a movie in a city (with show count), built with a dynamic but parameterised `WHERE`.
