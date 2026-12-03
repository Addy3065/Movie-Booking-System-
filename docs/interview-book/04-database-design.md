# 4. Database design

::: lead
The schema is where most of the correctness of a booking system lives. Interviewers will ask you to draw the tables, justify relationships, explain constraints, and say why each index exists.
:::

## 4.1 Entity-relationship diagram

```text
 cinemas 1───* screens 1───* seats *───1 seat_types
                  │1                │1
                  │*                │*
 movies 1───* shows 1─────────* show_seats  (one row per seat per show)
                                    │1       locked_by *───1 users
                                    │0..1
 users 1───* bookings 1───* booking_seats
                │1
                │*
             payments
```

Read it as sentences:

- A **cinema** has many **screens**. A screen has many physical **seats**. Each seat has a **seat type** (Regular, Premium, Recliner…) with a price multiplier.
- A **show** is one **movie** playing on one **screen** at one time, with a base price.
- **show_seats** is the heart of the system: for each show there is one row per physical seat, holding *that seat's status for that show* (available / locked / booked).
- A **booking** belongs to a **user** and contains one or more **booking_seats**, each pointing to one show_seat with the price paid.
- A booking can have several **payments** (e.g. one failed, then a later refund).

## 4.2 Why `show_seats` exists (the key modelling decision)

A naïve design puts a `status` column on `seats`. But a seat is *physical*: seat A5 in Screen 1 exists for every show on that screen. Its availability is different for the 6 pm show and the 9 pm show. So availability belongs to the **(show, seat)** pair, and that pair is `show_seats`:

```sql
CREATE TABLE show_seats (
    show_seat_id   INT AUTO_INCREMENT PRIMARY KEY,
    show_id        INT NOT NULL,
    seat_id        INT NOT NULL,
    status         VARCHAR(20) NOT NULL DEFAULT 'available'
                   CHECK (status IN ('available', 'locked', 'booked')),
    locked_until   DATETIME(3),
    locked_by      INT,
    UNIQUE (show_id, seat_id),
    FOREIGN KEY (show_id)  REFERENCES shows(show_id)  ON DELETE CASCADE,
    FOREIGN KEY (seat_id)  REFERENCES seats(seat_id)  ON DELETE CASCADE,
    FOREIGN KEY (locked_by) REFERENCES users(user_id) ON DELETE SET NULL
);
```

When an admin creates a show, the server inserts one `show_seats` row per seat in that screen (`INSERT … SELECT`, Chapter 13). Rows are **pre-created**, which has a big advantage for concurrency: there is always an existing row to lock with `SELECT … FOR UPDATE`. You can't row-lock a row that doesn't exist yet.

::: say
"I separated the physical seat from its per-show availability. `seats` is the physical layout, and `show_seats` holds status for one show. Pre-creating those rows when the show is created means every booking operation locks *existing* rows, which makes row-level locking simple and reliable."
:::

## 4.3 All 11 tables at a glance

| Table | Purpose | Notable constraints |
|---|---|---|
| `cinemas` | Name, city | — |
| `screens` | Belongs to cinema; `total_seats` | `UNIQUE(cinema_id, screen_name)`, `CHECK(total_seats > 0)`, FK CASCADE |
| `seat_types` | Lookup: type name + `price_multiplier` | `UNIQUE(type_name)`, `CHECK(price_multiplier > 0)` |
| `seats` | Physical seat in a screen | `UNIQUE(screen_id, seat_number)`; FK to seat_types **RESTRICT** |
| `movies` | Title, `duration_min`, language | `CHECK(duration_min > 0)` |
| `users` | name, email, `password_hash`, role | `UNIQUE(email)`, `CHECK(role IN ('user','admin'))` |
| `shows` | movie + screen + time + base_price | `UNIQUE(screen_id, show_time)`, `CHECK(base_price > 0)` |
| `show_seats` | per-show seat status | `UNIQUE(show_id, seat_id)`, status CHECK, `locked_by` SET NULL |
| `bookings` | user, time, status, total | status CHECK (`pending/confirmed/cancelled`), `CHECK(total_amount >= 0)` |
| `booking_seats` | which show_seats are in a booking + price | **`UNIQUE(show_seat_id)`**, FK to show_seats **RESTRICT** |
| `payments` | booking, amount, status | status CHECK (`pending/success/failed/refunded`) |

## 4.4 Keys and constraints, and why they're in the database

| Concept | Meaning | Example here |
|---|---|---|
| **Primary key** | Unique, non-null row identifier | `movie_id INT AUTO_INCREMENT PRIMARY KEY` (surrogate key) |
| **Foreign key** | Column must match a row in another table | `shows.movie_id → movies.movie_id` |
| **UNIQUE** | No two rows share the value(s) | `users.email`, `booking_seats.show_seat_id` |
| **Composite UNIQUE** | Combination must be unique | `(screen_id, show_time)`, `(show_id, seat_id)` |
| **NOT NULL** | Value required | almost every column |
| **CHECK** | Row must satisfy a condition (MySQL 8.0.16+ enforces it) | `status IN (…)`, `base_price > 0` |
| **DEFAULT** | Value used when omitted | `role DEFAULT 'user'`, `booking_time DEFAULT CURRENT_TIMESTAMP(3)` |

::: say
"I put rules in the database, not only in JavaScript, because the database is the one place every write must pass through. Application checks can have bugs or race conditions; a constraint can't be bypassed. For example, even if two requests both passed the application's 'is this seat free?' check at the same instant, `UNIQUE(show_seat_id)` on `booking_seats` would make the second insert fail. It's **defence in depth**."
:::

### The constraint that prevents double booking

```sql
CREATE TABLE booking_seats (
    …
    show_seat_id INT NOT NULL,
    UNIQUE (show_seat_id),   -- a show_seat can be in at most ONE booking, ever
    FOREIGN KEY (show_seat_id) REFERENCES show_seats(show_seat_id) ON DELETE RESTRICT
);
```

Because of this, when a booking is **cancelled** the code **deletes** its `booking_seats` rows (`DELETE FROM booking_seats WHERE booking_id = ?`), freeing the seat so it can be booked again.

::: gotcha
Trade-off: deleting `booking_seats` on cancellation means a cancelled booking loses the record of *which seats* it had (the `bookings` row and `total_amount` remain). Alternatives: keep the rows with an `active` flag and enforce uniqueness only for active rows, e.g. a generated column `active_seat = IF(active, show_seat_id, NULL)` with a UNIQUE index (MySQL allows many NULLs in a UNIQUE index). Good to mention as an improvement.
:::

## 4.5 Foreign key actions: CASCADE, RESTRICT, SET NULL

What happens to children when a parent row is deleted:

| Action | Behaviour | Used on | Reasoning |
|---|---|---|---|
| `ON DELETE CASCADE` | Delete the children too | screens→cinema, seats→screen, shows→movie/screen, show_seats→show, bookings→user, booking_seats→booking, payments→booking | Children have no meaning without the parent. |
| `ON DELETE RESTRICT` | Refuse the parent delete while children exist | seats→seat_types, booking_seats→show_seats | You must not delete a seat type that seats use, or a show_seat that has been sold. |
| `ON DELETE SET NULL` | Set the child's FK to NULL | show_seats.locked_by → users | If a user is deleted, their lock simply disappears; the seat row must stay. |

::: gotcha
**`shows.movie_id` is `ON DELETE CASCADE` in the schema**, so deleting a movie at the SQL level would silently delete all its shows (and through them, show_seats). That's dangerous. The application therefore enforces **RESTRICT behaviour in code** (`src/queries/adminMovies.js`):

```sql
DELETE FROM movies
WHERE movie_id = ?
  AND NOT EXISTS (SELECT 1 FROM shows WHERE shows.movie_id = ?)
```

If nothing was deleted, a follow-up query decides between 404 (movie doesn't exist) and **409 "Movie has shows; remove or cancel them first"**. If asked, explain that the cleaner fix is changing the FK to `ON DELETE RESTRICT` in a migration. The requirement here was not to change the schema, so the check lives in the query.
:::

The CASCADE chain for deleting a show: `DELETE FROM shows` → show_seats rows CASCADE-deleted → but if any of those show_seats are in `booking_seats`, the **RESTRICT** on `booking_seats.show_seat_id` blocks the whole delete with `ER_ROW_IS_REFERENCED_2`. The admin delete-show code checks this up front and gives a friendly 409 (Chapter 13), with the FK as a safety net.

## 4.6 Normalisation

**Normalisation** means organising tables to avoid redundancy and update anomalies.

- **1NF**: atomic values, no repeating groups. Seats are rows, not a comma-separated list in `screens`.
- **2NF**: every non-key column depends on the *whole* key. In `show_seats`, `status` depends on (show, seat) together.
- **3NF**: no column depends on another non-key column. A movie's `duration_min` lives in `movies`, not copied into `shows`. A seat's price multiplier lives in `seat_types`, not copied into every seat.

**Deliberate denormalisation:**

- `booking_seats.price` stores the price **at the time of booking**, although it could be computed from `base_price × multiplier`. That's correct: if the admin later changes the price, past bookings must still show what the customer actually paid. This is a **snapshot** of a historical fact.
- `bookings.total_amount` is also a snapshot, the sum of the seat prices.
- `screens.total_seats` duplicates `COUNT(seats)`. It's convenient, but could drift out of sync. Reports compute the real count from `show_seats` instead.

::: say
"The schema is in third normal form, with intentional snapshots: the price per seat and the booking total are stored at booking time, because those are historical facts. If the base price changes tomorrow, yesterday's receipt must not change."
:::

## 4.7 Data types, and why each

| Column | Type | Why |
|---|---|---|
| Money: `base_price`, `price`, `total_amount`, `amount` | `DECIMAL(8,2)` / `DECIMAL(10,2)` | **Exact** decimal arithmetic. `FLOAT`/`DOUBLE` are binary approximations: `0.1 + 0.2 = 0.30000000000000004`. Never store money in floats. |
| `price_multiplier` | `DECIMAL(4,2)` | e.g. 1.50 for premium; max 99.99 |
| `show_time` | `DATETIME` | Wall-clock time with no timezone conversion. `TIMESTAMP` converts to and from UTC using the session time zone and only covers years 1970–2038. |
| `locked_until`, `booking_time` | `DATETIME(3)` | **Millisecond precision.** Lock expiry is compared with `NOW(3)`. Second precision would make a seat look "expired" or "active" for up to a second too long. |
| `status` columns | `VARCHAR(20)` + `CHECK` | Readable, and extendable without `ALTER TABLE … ENUM`. CHECK gives ENUM-like safety. |
| `role` | `VARCHAR(10)` + `CHECK (role IN ('user','admin'))` | Same idea. |
| `password_hash` | `VARCHAR(255)` | A bcrypt hash is 60 chars; 255 leaves room to switch algorithms (argon2 hashes are longer). |
| IDs | `INT AUTO_INCREMENT` | Simple, compact, fast. Max ≈ 2.1 billion (see overflow, Chapter 9). |

## 4.8 Indexes

An **index** is a separate sorted data structure (in InnoDB, a **B+ tree**) that lets MySQL find rows by a column without scanning the whole table: O(log n) instead of O(n).

**Indexes you get automatically**: every PRIMARY KEY (the **clustered index**: InnoDB stores the row data itself in primary-key order) and every UNIQUE constraint. InnoDB also requires an index on each foreign-key column and creates one if missing.

**Indexes declared in `schema.sql`, and the query each serves:**

| Index | Serves |
|---|---|
| `idx_screens_cinema_id` | `GET /cinemas/:id/screens`; joining screens → cinemas |
| `idx_seats_screen_id` | Generating show_seats: `SELECT seat_id FROM seats WHERE screen_id = ?` |
| `idx_shows_movie_id` | `GET /shows?movie_id=5`, cinemas-for-movie, delete-movie `NOT EXISTS` check |
| `idx_shows_screen_id` | Overlap check when creating a show (`WHERE s.screen_id = ?`) |
| `idx_shows_show_time` | `WHERE show_time > NOW()` (upcoming shows) and `ORDER BY show_time` |
| `idx_show_seats_show_id` | Seat map: `WHERE ss.show_id = ?` |
| `idx_show_seats_status` | Sweeper: `WHERE status = 'locked' AND locked_until <= NOW(3)` |
| `idx_bookings_user_id` | My bookings: `WHERE b.user_id = ?` |
| `idx_booking_seats_booking_id` | Joining a booking to its seats; cancel by booking_id |
| `idx_payments_booking_id` | Latest payment status per booking |

**Composite UNIQUE indexes double as lookup indexes.** `UNIQUE(show_id, seat_id)` can serve any query filtering on `show_id` alone (the **leftmost-prefix rule**), so `idx_show_seats_show_id` is technically redundant. The same goes for `idx_screens_cinema_id`, covered by `UNIQUE(cinema_id, screen_name)`. That's a nice detail to point out.

::: gotcha
`findUserByEmail` runs `WHERE lower(email) = ?`. Wrapping a column in a function **prevents MySQL from using the index** on `email`, so every login scans the whole `users` table. Since `parseEmail` already lowercases the input, and emails are stored lower-cased at registration, `WHERE email = ?` would be correct and indexed. With MySQL's default case-insensitive collation (`utf8mb4_0900_ai_ci`), comparisons are case-insensitive anyway. Alternatives: a functional index `CREATE INDEX … ((lower(email)))` (MySQL 8.0.13+). This is a great "what would you improve" answer.
:::

**Indexes are not free**: each one slows INSERT/UPDATE/DELETE (the B-tree must be updated too) and uses disk and memory. Index the columns you filter, join and sort on. Check with `EXPLAIN SELECT …` that the query uses them (look at `type: ref/range` vs `ALL`, and `rows`).

## 4.9 The InnoDB engine

`ENGINE=InnoDB` is MySQL's default and the only sensible choice here because it supports:

- **ACID transactions** (MyISAM does not),
- **row-level locking** (MyISAM locks whole tables),
- **foreign keys** (MyISAM ignores them),
- **crash recovery** via the redo log,
- **MVCC** (multi-version concurrency control): readers see a consistent snapshot without blocking writers.
