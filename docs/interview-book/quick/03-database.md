# 3. Database design and SQL

## 3.1 The 11 tables

| Table | Holds | Key constraint |
|---|---|---|
| `cinemas`, `screens`, `seats`, `seat_types` | physical venues; seat type sets the price multiplier | `UNIQUE(screen_id, seat_number)` |
| `movies` | title, `duration_min`, language | `CHECK(duration_min > 0)` |
| `shows` | movie + screen + time + `base_price` | `UNIQUE(screen_id, show_time)` |
| `show_seats` | **one row per seat per show**: status, `locked_by`, `locked_until` | `UNIQUE(show_id, seat_id)` |
| `users` | name, email, `password_hash`, role | `UNIQUE(email)`, role in (`user`, `admin`) |
| `bookings` | user, status (`pending/confirmed/cancelled`), total | `CHECK(total_amount >= 0)` |
| `booking_seats` | which show seats a booking has, with price snapshot | **`UNIQUE(show_seat_id)`** |
| `payments` | booking, amount, status | status CHECK |

::: say
"The key modelling decision is `show_seats`. A physical seat exists once, but its availability is per show. So when a show is created I generate one `show_seats` row per seat, and that row is what gets locked and booked. Locking is then a row lock on a small, specific row."
:::

## 3.2 Constraints: rules in the database

Primary keys, foreign keys, `UNIQUE`, `NOT NULL`, `CHECK` and `DEFAULT` are all used. **Why in the DB and not only in JS?** Every write passes through the database; app code can have bugs or races. `UNIQUE(show_seat_id)` on `booking_seats` makes double booking physically impossible: the second insert fails with `ER_DUP_ENTRY`. This is **defence in depth**.

**Foreign key actions:**

| Action | Effect | Used on |
|---|---|---|
| CASCADE | delete the children too | screens→cinema, show_seats→show, bookings→user… |
| RESTRICT | refuse the delete while children exist | booking_seats→show_seats, seats→seat_types |
| SET NULL | clear the reference | `show_seats.locked_by` → users |

::: gotcha
`shows.movie_id` is `ON DELETE CASCADE` in the schema. The admin delete therefore enforces RESTRICT **in code**: `DELETE FROM movies WHERE movie_id = ? AND NOT EXISTS (SELECT 1 FROM shows WHERE movie_id = ?)` → 409 "Movie has shows". The cleaner fix is a migration to `ON DELETE RESTRICT`.
:::

## 3.3 Normalisation and data types

- Tables are in **3NF**: no repeated groups, each fact stored once (city on cinema, price multiplier on seat type).
- **Deliberate denormalisation**: `booking_seats.price` and `bookings.total_amount` are **snapshots**, so a later price change doesn't rewrite history.
- Money is `DECIMAL(8,2)` / `DECIMAL(10,2)`, never `FLOAT` (0.1 + 0.2 ≠ 0.3). Totals are summed in **integer paise** in JS.
- Times are `DATETIME(3)` (milliseconds) so lock expiry is precise. All time logic uses the **DB clock** (`NOW(3)`), so servers with different clocks agree.

## 3.4 Indexes

An index is a **B+ tree** that finds rows in O(log n) instead of a full scan. Primary keys (the **clustered index**: rows are stored in PK order), UNIQUE constraints and FK columns are indexed automatically. Extra indexes cover what is filtered or sorted: `shows(movie_id)`, `shows(show_time)`, `show_seats(show_id)`, `show_seats(status)` for the sweeper, `bookings(user_id)`.

- **Leftmost-prefix rule**: `UNIQUE(show_id, seat_id)` also serves `WHERE show_id = ?`.
- **Cost**: every index slows writes and uses memory. Check with `EXPLAIN` (`type: ref/range` is good, `ALL` is a full scan).

::: gotcha
Login runs `WHERE lower(email) = ?`. A function on the column **prevents index use**, so every login scans `users`. Emails are already stored lower-cased, so `WHERE email = ?` would be correct and indexed.
:::

## 3.5 The driver: pool and parameterised queries

- **Connection pool (10)**: opening a MySQL connection costs a TCP + auth handshake, so connections are reused. When all 10 are busy, requests queue instead of overloading MySQL.
- **SQL injection** happens when input is concatenated into SQL. Every query uses `?` placeholders, so values are escaped and can never become SQL syntax:

```js
pool.query("SELECT * FROM movies WHERE movie_id = ?", [movieId]);   // safe
pool.query(`SELECT * FROM users WHERE email = '${email}'`);         // NEVER: ' OR '1'='1
```

## 3.6 SQL patterns in the project

- **JOINs**: the seat map joins `show_seats → seats → seat_types → shows` and computes `ROUND(base_price * price_multiplier, 2)`.
- **Avoiding N+1**: "my bookings" uses one query with `GROUP_CONCAT` for seat numbers, not one query per booking.
- **Aggregates**: revenue per movie uses `SUM … GROUP BY`; occupancy uses `COUNT(CASE …) / NULLIF(total, 0)` to avoid division by zero.
- **`INSERT … SELECT`**: one statement generates all seat rows for a new show.
- **Pagination**: `LIMIT ? OFFSET ?` with capped limits (100 / 200). At scale, use **keyset pagination** (`WHERE id < last_seen`).
