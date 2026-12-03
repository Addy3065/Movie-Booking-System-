# 11. The booking flow end to end

::: lead
This chapter walks through a complete booking, from seat map to confirmed ticket, showing the state of every table at each step. If you can narrate this with the state machines below, you can answer any "what happens if…" question.
:::

## 11.1 Three state machines

**Seat for a show (`show_seats.status`)**

```text
                lock (5 min)                  pay success
  available ───────────────► locked ──────────────────────► booked
      ▲                        │  │                            (final)
      │   release / expiry /   │  │ confirm: same status,
      └── payment failed  ◄────┘  └ locked_until extended +10 min
```

**Booking (`bookings.status`)**

```text
  (none) ── confirm ──► pending ── pay success ──► confirmed  (final)
                           │
                           ├── pay failure ──────► cancelled
                           ├── window expired (pay attempt, sweeper,
                           │   or another user's lock) ─► cancelled
```

**Payment (`payments.status`)**: rows are inserted as `success` or `failed`. The schema also allows `pending` and `refunded`, for a real gateway's asynchronous flow and refunds; only the seed data uses `refunded`.

::: say
"I modelled the booking as explicit state machines. A seat goes available → locked → booked, and returns to available on release, expiry or failed payment. A booking goes pending → confirmed or pending → cancelled. Every transition happens inside a transaction with the relevant rows locked, and every transition checks the current state first, so an invalid transition, like paying a cancelled booking, is rejected with a 409."
:::

## 11.2 Step 0: browse and view the seat map

```text
GET /api/movies                         → movie list
GET /api/cinemas?movie_id=3&city=Pune   → cinemas showing it in Pune (Chapter 13.5)
GET /api/shows?movie_id=3&city=Pune     → upcoming shows (show_time > NOW())
GET /api/shows/7                        → show header incl. has_started
GET /api/seatmap/7                      → every seat with status + price
```

The seat map query computes each seat's price on the fly:

```sql
SELECT ss.show_seat_id, ss.status, ss.locked_until, se.seat_number,
       st.type_name, st.price_multiplier, sh.base_price,
       ROUND(sh.base_price * st.price_multiplier, 2) AS seat_price
FROM show_seats ss
JOIN seats se      ON ss.seat_id = se.seat_id
JOIN seat_types st ON se.seat_type_id = st.seat_type_id
JOIN shows sh      ON ss.show_id = sh.show_id
WHERE ss.show_id = ?
ORDER BY se.seat_number
```

Public endpoints need no token: browsing is open, and booking requires login.

::: gotcha
The seat map returns raw `status`. A seat whose 5-minute hold expired but hasn't been swept yet still says `locked` for up to about 60 seconds, so the UI shows it as taken although `lockSeats` would let you have it. Improvement: compute the effective status in SQL, e.g. `CASE WHEN status='locked' AND locked_until <= NOW(3) THEN 'available' ELSE status END`. Also note that `ORDER BY se.seat_number` sorts as text ("A10" before "A2"), which is why the frontend re-sorts seats within each row numerically.
:::

## 11.3 Step 1: lock (hold) seats

`POST /api/bookings/lock` with `{ showId: 7, showSeatIds: [101, 102] }`.

Inside one transaction (`lockSeats`):

1. **Validate**: user id, show id, 1–10 seat ids, dedupe.
2. **`assertShowBookable(client, 7, 30)`**: the show exists (404), hasn't started (409), and starts more than 30 minutes from now (409 "Booking closes 30 minutes before the show starts"). All time maths uses the DB's `NOW()`.
3. **`releaseStalePendingBookings`**: if these seats belong to someone's *pending* booking whose payment window has expired, cancel that booking now instead of waiting for the sweeper (lock booking rows `FOR UPDATE`, re-check `status = 'pending'`, set `cancelled`, delete its `booking_seats`).
4. **`SELECT … FOR UPDATE`** on the requested `show_seats` rows, ordered by id.
5. **Ownership check**: every requested seat must belong to show 7 (`rows.length !== ids.length` → 404). This stops someone locking seat ids from another show while passing a bookable `showId`.
6. **Availability check** → 409 with `unavailable` list.
7. **Write**: `status='locked', locked_by=uid, locked_until=NOW(3)+INTERVAL 5 MINUTE`.
8. Read back `locked_until` and return it. COMMIT.

Table state after step 1:

| show_seats | status | locked_by | locked_until |
|---|---|---|---|
| 101 | locked | 2 (Aditya) | 10:05:00.123 |
| 102 | locked | 2 | 10:05:00.123 |

No booking exists yet. A lock is a lightweight hold while the user decides.

**Releasing**: `DELETE /api/bookings/lock` resets only seats that are locked **by this user** and **not part of a booking**, back to `available`. It never errors on seats you don't hold; it just returns which ones were released. That makes it safe to call twice (idempotent).

## 11.4 Step 2: confirm (create a pending booking)

`POST /api/bookings/confirm` with the same seats. Inside one transaction (`confirmBooking`):

1. Validate; `assertShowBookable(client, 7, 0)`: confirming is allowed right up to show start (cut-off 0), because the seats are already held.
2. Lock only the `show_seats` rows (`FOR UPDATE`).
3. Read seat details plus price: `ROUND(base_price * price_multiplier, 2)`.
4. **Every seat must be**: `status = 'locked'`, `locked_by = me`, `lock_active`, and **not** already in a booking. Otherwise 409 "Seat lock missing, expired, or already used". This stops confirming without locking, confirming after expiry, or confirming twice.
5. Total in paise → `"700.00"`.
6. `INSERT INTO bookings (user_id, status, total_amount) VALUES (?, 'pending', ?)`.
7. Bulk `INSERT INTO booking_seats … VALUES ?` with the **price snapshot** per seat.
8. Extend `locked_until = NOW(3) + INTERVAL 10 MINUTE`: the **payment window**.
9. Return booking, seats and `payBy`. COMMIT → **201 Created**.

State after step 2:

| bookings | user | status | total |
|---|---|---|---|
| 12 | 2 | pending | 700.00 |

| booking_seats | booking | show_seat | price |
|---|---|---|---|
| 31 | 12 | 101 | 350.00 |
| 32 | 12 | 102 | 350.00 |

Seats 101 and 102 are still `locked`, now until 10:15.

::: tip
Why separate **lock** and **confirm**? Lock is cheap and reversible (holding seats while the user looks at the price summary); confirm creates the financial record and fixes the price. It mirrors real ticketing UX, and keeps abandoned selections from creating bookings. A simpler design could merge them; mention it as a trade-off.
:::

## 11.5 Step 3: pay

`POST /api/payments/pay` with `{ bookingId: 12, simulate: "success" | "failure" }`. Payments are **simulated**: there's no real gateway, and the client chooses the outcome for testing.

Inside one transaction (`processPayment`):

1. Validate `bookingId` and `simulate`.
2. `SELECT … FROM bookings WHERE booking_id = ? FOR UPDATE`: lock the booking row (serialises double-clicks and the expiry race).
3. Not found → 404. **Not mine → 403.** Not `pending` → 409 "Booking is already confirmed/cancelled".
4. Lock the booking's seat rows `FOR UPDATE` and check **all** are still `locked` by me **and** `lock_active`.
5. Branch:

| Situation | Writes | Response |
|---|---|---|
| Window expired | free seats, delete booking_seats, booking → cancelled | **410 Gone** |
| `simulate: "failure"` | insert payment `failed`; free seats, delete booking_seats, booking → cancelled | **402 Payment Required** |
| `simulate: "success"` | insert payment `success`; seats → `booked` (clear lock fields); booking → `confirmed` | **200** |

::: gotcha
Note what happens in the **expired** branch: the code writes (cancels the booking) and then *returns* normally instead of throwing, so the transaction **commits** the cancellation. If it threw a 410, the rollback would undo the cleanup. Returning an outcome object and letting the controller pick the status code is a deliberate design choice. Remember it: interviewers like this kind of detail.
:::

Final state (success):

| show_seats | status | locked_by | locked_until |
|---|---|---|---|
| 101 | **booked** | NULL | NULL |
| 102 | **booked** | NULL | NULL |

`bookings.12.status = confirmed`, `payments: (booking 12, 700.00, success)`.

## 11.6 Expiry: lazy and eager

A hold must disappear after its time, even if the user closes the tab. Marquee uses **two complementary mechanisms**:

| | **Lazy expiry** | **Eager expiry (sweeper)** |
|---|---|---|
| How | Every check computes `locked_until > NOW(3)` at read time | A background job flips expired rows back to `available` every 60 s |
| Effect | An expired hold is *logically* free the instant it expires | Rows are *physically* cleaned up; the seat map shows them free |
| Where | `lockSeats`, `confirmBooking`, `processPayment`, occupancy report | `src/queries/sweeper.js` |
| If it fails | — | Correctness is unaffected; only display freshness suffers |

::: say
"Expiry doesn't depend on the background job for correctness. Every decision computes `locked_until > NOW()` at the moment it's made, so a hold expires exactly on time. The sweeper is housekeeping: it resets expired rows so the seat map is accurate and abandoned pending bookings get cancelled. If the sweeper crashed, nobody could double-book; the map would just look a little stale."
:::

## 11.7 "What happens if…" drill

| Scenario | Outcome |
|---|---|
| Two users lock the same seat at the same instant | Row lock serialises them; second gets 409 with `unavailable` |
| User locks, closes the tab | Hold expires at 5 min (lazy); the sweeper resets the row within a minute |
| User confirms after 6 minutes | 409 "Seat lock missing, expired, or already used" |
| User double-clicks Confirm | First creates booking; second sees `has_booking` → 409 |
| User confirms, never pays | At 10 min the sweeper cancels the booking (or the next locker cancels it) |
| User double-clicks Pay | Booking row lock; second sees `confirmed` → 409. Paid once. |
| User pays at the exact expiry moment while another user locks | Serialised on the booking row; exactly one wins (Chapter 10.10) |
| User tries to pay someone else's booking | 403 |
| User sends seat ids from a different show | 404 "One or more seats do not belong to this show" |
| User sends 11 seats | 400 |
| User sends `[101, 101]` | Deduped to `[101]` |
| Lock attempt 20 min before the show | 409 "Booking closes 30 minutes before the show starts" |
| Show started | 409 "Show has already started; booking is closed" |
| Admin tries to delete a show with bookings or active holds | 409 with `unavailable` seat ids |
| DB goes down mid-transaction | Query rejects → rollback attempt → 500 "Internal server error"; nothing half-written |
| Server crashes mid-transaction | MySQL rolls back the uncommitted transaction automatically when the connection drops |
