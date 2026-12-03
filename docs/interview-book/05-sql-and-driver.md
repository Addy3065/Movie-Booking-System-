# 5. Talking to MySQL: pool, queries, SQL injection, joins

::: lead
How the Node process gets a connection, how it sends SQL safely, and how the main queries work. Expect questions on connection pools, SQL injection, JOINs and aggregation.
:::

## 5.1 The connection pool (`db/db.js`)

```js
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  connectionLimit: 10,
});
```

**Why a pool?** Opening a MySQL connection is expensive: a TCP handshake, authentication and session setup, around 5–50 ms. Doing that per request would be slow and could exhaust MySQL's `max_connections`. A **pool** keeps up to 10 connections open and lends them out:

- `pool.query(sql, params)` borrows a connection, runs **one** statement, and returns it automatically. Used for simple reads.
- `pool.getConnection()` gives you a connection to keep for several statements, which **transactions** need: all of BEGIN … COMMIT must run on the **same** connection. You must `release()` it afterwards.

When all 10 are busy, extra requests **wait in a queue** (mysql2's default `waitForConnections: true`, `queueLimit: 0` = unlimited) until a connection is free.

::: say
"I use a mysql2 connection pool with 10 connections. Simple reads use `pool.query`, which borrows and returns a connection automatically. Transactions use `pool.getConnection()`, because every statement in a transaction has to run on the same connection, and my `withTransaction` helper guarantees it's released in a `finally` block."
:::

::: gotcha
**Pool exhaustion.** If code took a connection and forgot to release it, after 10 leaks every request would hang waiting for a connection. `withTransaction` prevents this with `finally { client.release() }`. Also: holding a connection while doing slow non-DB work (such as calling a real payment gateway inside a transaction) would starve the pool.
:::

## 5.2 Parameterised queries and SQL injection

**SQL injection** happens when user input is concatenated into SQL text and changes the query's meaning:

```js
// ❌ NEVER
pool.query(`SELECT * FROM users WHERE email = '${email}'`);
// email = "' OR '1'='1"  →  WHERE email = '' OR '1'='1'  → returns every user
```

Every query in this project uses **placeholders**:

```js
// ✅ the value is sent separately and escaped by the driver
pool.query("SELECT * FROM movies WHERE movie_id = ?", [movieId]);
```

The `?` is replaced by a **safely escaped literal**: strings are quoted and special characters escaped, numbers are inserted as numbers. User input can never become SQL syntax.

### `query` vs `execute` in mysql2

| | `pool.query(sql, params)` (used here) | `pool.execute(sql, params)` |
|---|---|---|
| How params are applied | **Client-side**: driver escapes values and builds the final SQL string | **Server-side prepared statement**: SQL and values are sent separately |
| Injection-safe? | Yes, if you use `?` | Yes |
| Supports `IN (?)` with an array | **Yes**, expands `[1,2,3]` → `1, 2, 3` | No, you'd need one `?` per element |
| Supports bulk `VALUES ?` | **Yes** | No |

This project uses `query` partly *because* it relies on array expansion: `WHERE show_seat_id IN (?)` with `[ids]`, and bulk inserts `INSERT INTO booking_seats (…) VALUES ?` with an array of arrays.

### Dynamic WHERE clauses done safely

Admin booking filters build SQL dynamically (`src/queries/adminReports.js`):

```js
const conditions = [];
const params = [];
if (query.status !== undefined) {
  if (!STATUSES.includes(query.status)) throw httpError(400, "…");   // whitelist
  params.push(query.status);
  conditions.push("b.status = ?");
}
…
const where = conditions.length > 0 ? "WHERE " + conditions.join(" AND ") : "";
pool.query(`SELECT … FROM bookings b … ${where} … LIMIT ? OFFSET ?`, params);
```

The `${where}` interpolation is safe because it only ever contains **fixed strings written by the developer** (`"b.status = ?"`). User values go only into `params`. Rule: **interpolate structure, parameterise values.** Things that can't be parameterised (column names, sort direction) must come from a whitelist, never from raw input.

::: say
"All queries use `?` placeholders, so user input is always escaped and never becomes SQL. Where I build WHERE clauses dynamically, the SQL fragments are constants from my code and only values go into the params array. Things that can't be parameterised, like the status filter, are checked against a whitelist first."
:::

## 5.3 The result shapes from mysql2

```js
const [rows] = await pool.query("SELECT …");     // rows: array of objects
const [result] = await pool.query("INSERT …");   // result: { insertId, affectedRows, … }
```

- `const [rows] = …` uses array destructuring: mysql2 returns `[rows, fields]`, and we only want the rows.
- `rows[0]` is `undefined` if there are no rows. `getMovieById` returns that, and the controller turns it into a 404.
- `result.insertId` is the new AUTO_INCREMENT id, used to read back the created movie, show or booking.
- `result.affectedRows` tells you how many rows changed. `deleteMovie` uses it to know whether the conditional delete happened.
- `DECIMAL` columns come back as **strings** (`"350.00"`), to avoid float rounding.
- `DATETIME` columns come back as JS `Date` objects.
- Boolean expressions (`show_time > NOW() AS not_started`) come back as `1`/`0`. That's why `getShowById` does `Boolean(rows[0].has_started)`.

## 5.4 JOINs used in the project

The show list (`src/queries/showQueries.js`) joins four tables:

```sql
SELECT s.show_id, s.show_time, s.base_price,
       m.movie_id, m.title AS movie_title, m.duration_min,
       sc.screen_id, sc.screen_name,
       c.cinema_id, c.name AS cinema_name, c.city
FROM shows s
JOIN movies  m  ON s.movie_id  = m.movie_id
JOIN screens sc ON s.screen_id = sc.screen_id
JOIN cinemas c  ON sc.cinema_id = c.cinema_id
WHERE s.show_time > NOW() AND s.movie_id = ? AND c.city LIKE ?
ORDER BY s.show_time
```

| JOIN type | Returns | Used where |
|---|---|---|
| `INNER JOIN` (`JOIN`) | Only rows with a match on both sides | Show list, seat map, cinemas-for-movie: a show always has a movie and a screen |
| `LEFT JOIN` | All rows from the left + matches or NULLs | My bookings and admin bookings (a cancelled booking has no booking_seats any more but must still be listed); revenue report (movies with zero sales must still appear) |

::: tip
"Why LEFT JOIN in the revenue report?" Because with an INNER JOIN, a movie with no paid bookings would disappear from the report entirely. With a LEFT JOIN it shows up with `revenue = 0`, thanks to `COALESCE(SUM(p.amount), 0)`. SUM over no rows returns NULL; COALESCE turns NULL into 0.
:::

## 5.5 Avoiding the N+1 query problem

**N+1** means running 1 query to get a list, then 1 more query **per item** to fetch details. 50 bookings would mean 51 round-trips. The project avoids it by fetching everything in one query with JOINs and aggregating seats with `GROUP_CONCAT`:

```sql
SELECT b.booking_id, b.status, b.total_amount, m.title AS movie_title, …,
       GROUP_CONCAT(se.seat_number ORDER BY se.seat_number) AS seats   -- "A1,A2,A3"
FROM bookings b
LEFT JOIN booking_seats bs ON bs.booking_id = b.booking_id
LEFT JOIN show_seats ss    ON ss.show_seat_id = bs.show_seat_id
LEFT JOIN seats se         ON se.seat_id = ss.seat_id
…
WHERE b.user_id = ?
GROUP BY b.booking_id, sh.show_id, m.movie_id, c.cinema_id, sc.screen_id
```

Then in JavaScript: `seats: row.seats ? row.seats.split(",") : []` turns the string into an array.

::: gotcha
`GROUP_CONCAT` output is truncated at `group_concat_max_len` (default **1024 bytes**). With at most 10 seats per booking that's never hit here, but know the limit exists. Alternative in MySQL 8: `JSON_ARRAYAGG(se.seat_number)`.
:::

## 5.6 Aggregation: GROUP BY, COUNT, SUM, CASE

The occupancy report (`showOccupancy`) is a good showcase:

```sql
SELECT sh.show_id, m.title AS movie_title, …,
       COUNT(ss.show_seat_id)                                   AS total_seats,
       COUNT(CASE WHEN ss.status = 'booked' THEN 1 END)         AS booked_seats,
       COUNT(CASE WHEN ss.status = 'locked'
                   AND ss.locked_until > NOW(3) THEN 1 END)     AS held_seats,
       ROUND(100.0 * COUNT(CASE WHEN ss.status='booked' THEN 1 END)
             / NULLIF(COUNT(ss.show_seat_id), 0), 1)            AS occupancy_pct,
       COALESCE(SUM(CASE WHEN ss.status = 'booked' THEN bs.price END), 0) AS seat_revenue
FROM shows sh
JOIN movies m … JOIN screens sc … JOIN cinemas c …
LEFT JOIN show_seats ss    ON ss.show_id = sh.show_id
LEFT JOIN booking_seats bs ON bs.show_seat_id = ss.show_seat_id
GROUP BY sh.show_id, m.movie_id, c.cinema_id, sc.screen_id
ORDER BY sh.show_time, sh.show_id
```

| Technique | What it does |
|---|---|
| `COUNT(col)` | Counts non-NULL values. `COUNT(*)` counts rows. |
| `COUNT(CASE WHEN cond THEN 1 END)` | **Conditional count**: CASE yields NULL when false, and COUNT skips NULLs. Counting several categories in one pass is called *pivoting*. |
| `NULLIF(x, 0)` | Returns NULL if x = 0, so a show with zero seats gives `NULL` instead of a **division-by-zero** error. |
| `COALESCE(x, 0)` | First non-NULL argument: turns "no rows" into 0. |
| `held_seats` uses `locked_until > NOW(3)` | Only *active* holds count. An expired lock still says `status='locked'` until the sweeper runs, but it isn't really held. |

## 5.7 CTEs (WITH) and subqueries

The revenue report uses a **Common Table Expression** (a named temporary result, MySQL 8+):

```sql
WITH booking_show AS (
  SELECT DISTINCT bs.booking_id, ss.show_id
  FROM booking_seats bs
  JOIN show_seats ss ON ss.show_seat_id = bs.show_seat_id
)
SELECT m.movie_id, m.title,
       COUNT(DISTINCT p.booking_id) AS paid_bookings,
       COALESCE(SUM(p.amount), 0)   AS revenue
FROM movies m
LEFT JOIN shows sh         ON sh.movie_id = m.movie_id
LEFT JOIN booking_show bsh ON bsh.show_id = sh.show_id
LEFT JOIN payments p       ON p.booking_id = bsh.booking_id AND p.status = 'success'
GROUP BY m.movie_id, m.title
ORDER BY revenue DESC, m.title
```

**Why `DISTINCT` in the CTE?** A booking with 3 seats has 3 `booking_seats` rows. Joining payments directly would repeat the payment 3 times, and `SUM(p.amount)` would **triple-count** revenue. Collapsing to one row per (booking, show) first fixes this **join fan-out** problem. That's a classic aggregation bug to mention.

**Correlated subquery** for the latest payment status per booking:

```sql
(SELECT p.status FROM payments p
 WHERE p.booking_id = b.booking_id      -- refers to the outer row
 ORDER BY p.payment_id DESC LIMIT 1) AS payment_status
```

It runs once per outer row, and is fast because of `idx_payments_booking_id`.

**`EXISTS` subquery** (used in many places):

```sql
EXISTS (SELECT 1 FROM booking_seats bs WHERE bs.show_seat_id = ss.show_seat_id) AS has_booking
```

`EXISTS` stops at the first match, so it's cheaper than `COUNT(*) > 0`.

## 5.8 `INSERT … SELECT` and bulk inserts

Generating seat rows for a new show in **one statement**, instead of looping in JS:

```sql
INSERT INTO show_seats (show_id, seat_id)
SELECT ?, seat_id FROM seats WHERE screen_id = ?
```

Bulk insert of booking seats with mysql2's nested-array syntax:

```js
await client.query(
  `INSERT INTO booking_seats (booking_id, show_seat_id, price) VALUES ?`,
  [rows.map((r) => [booking.booking_id, r.show_seat_id, r.price])],
);
// → VALUES (12, 101, '350.00'), (12, 102, '350.00')
```

One round-trip instead of N, and one statement is atomic.

## 5.9 Date arithmetic in SQL

```sql
locked_until = NOW(3) + INTERVAL ? MINUTE                      -- hold expiry
show_time > NOW() + INTERVAL ? MINUTE                          -- booking cut-off
b.booking_time < CAST(? AS DATE) + INTERVAL 1 DAY              -- inclusive 'to' date
s.show_time + INTERVAL m.duration_min MINUTE > CAST(? AS DATETIME)   -- show end time
```

::: say
"All time comparisons happen inside MySQL using `NOW()`, never with JavaScript's `Date.now()`. That gives one single clock for the whole system. If I ran three Node servers whose clocks drifted by a few seconds, lock expiry would still be consistent, because only the database clock decides."
:::

The `to` filter uses `< to + 1 day` instead of `<= to` because `booking_time` has a time part. `<= '2026-12-03'` means `<= 2026-12-03 00:00:00` and would miss everything later that day. A half-open interval `[from, to+1)` is the correct pattern.
