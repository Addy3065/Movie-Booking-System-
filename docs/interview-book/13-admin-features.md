# 13. Admin features and the city filter

::: lead
The admin API shows CRUD done carefully: validation, guarded deletes, time-overlap detection, generating related rows in one transaction, and reporting queries. The city filter shows how to extend an existing endpoint without breaking it.
:::

## 13.1 Movie CRUD (`src/queries/adminMovies.js`)

| Endpoint | Behaviour |
|---|---|
| `POST /api/admin/movies` | `parseMovie` validates title (1–200), `duration_min` (positive int), language (1–50) → INSERT → read back by `insertId` → **201** |
| `PUT /api/admin/movies/:id` | Full replacement: all fields required → UPDATE → read back → 404 if no row |
| `DELETE /api/admin/movies/:id` | Conditional delete (below) → 200, 404 or 409 |

**Read-after-write**: after `INSERT`, the code `SELECT`s the row back by `insertId`. The response then contains exactly what the DB stored (defaults applied, values trimmed), not just what the client sent.

**Why does update return 404 by re-reading instead of checking `affectedRows`?** In MySQL, `affectedRows` for an UPDATE that sets values identical to the current ones can be 0 (`changedRows` = 0, while `affectedRows` counts *matched* rows by default in mysql2). Reading the row back sidesteps that ambiguity: no row means 404.

### Delete with application-level RESTRICT

```sql
DELETE FROM movies
WHERE movie_id = ?
  AND NOT EXISTS (SELECT 1 FROM shows WHERE shows.movie_id = ?)
```

- **One atomic statement**: the existence check and the delete happen together. There's no gap where a show could be inserted between "check" and "delete" from this side, and `createShow` holds a `FOR SHARE` lock on the movie, so a concurrent show creation and delete are serialised.
- If `affectedRows = 0`, a second query decides: movie doesn't exist → **404**; it exists, so it must have shows → **409 "Movie has shows; remove or cancel them first"**.
- Why in code? The schema's FK is `ON DELETE CASCADE`, which would silently wipe all shows and seat rows. The requirement was "on delete restrict" without changing the schema (Chapter 4.5).

## 13.2 Creating a show (`createShow`, one transaction)

`POST /api/admin/shows` with `{ movie_id, screen_id, show_time: "2027-01-15T18:00:00", base_price: "250" }`.

1. **Validate**: ids, a `show_time` format regex, price (max 999,999.99).
2. **`SELECT … FROM screens WHERE screen_id = ? FOR UPDATE`**: 404 if missing. The **exclusive lock on the screen row serialises all show creation for that screen**. Two admins adding overlapping shows to Screen 1 at the same instant: the second waits, then sees the first's show in its overlap check.
3. **`SELECT duration_min FROM movies … FOR SHARE`**: 404 if missing. The shared lock prevents the movie being deleted or its duration changed mid-transaction.
4. **Must be in the future**: `SELECT CAST(? AS DATETIME) > NOW()`, using the DB clock again.
5. **Overlap check** (below) → **409** with `conflictingShows: [id]`.
6. `INSERT INTO shows …`.
7. **Generate seats**: `INSERT INTO show_seats (show_id, seat_id) SELECT ?, seat_id FROM seats WHERE screen_id = ?`. If 0 rows were inserted, the screen has no seats → **409**, and the whole transaction (including the show insert) rolls back.
8. **201** with the show and `seatsCreated`.

### The interval-overlap condition

Two time intervals [s1, e1) and [s2, e2) overlap **if and only if** `s1 < e2 AND e1 > s2`.

```sql
SELECT s.show_id FROM shows s
JOIN movies m ON m.movie_id = s.movie_id
WHERE s.screen_id = ?
  AND s.show_time < CAST(? AS DATETIME) + INTERVAL ? MINUTE         -- existing start < new end
  AND s.show_time + INTERVAL m.duration_min MINUTE > CAST(? AS DATETIME)   -- existing end > new start
LIMIT 1
```

```text
existing  |=====18:00────────20:28=====|
new 1                    |==20:00────22:30==|      overlaps (20:00 < 20:28)
new 2                                 |==20:28────23:00==|  OK (touching is not overlapping)
new 3  |==15:00──17:30==|                        OK
```

::: say
"The `UNIQUE(screen_id, show_time)` constraint only blocks two shows starting at *exactly* the same minute. Real clashes are overlaps, so I check the standard interval-overlap condition, existing start before new end and existing end after new start, using each movie's duration. To make that check race-free, I lock the screen row with `FOR UPDATE` first, so concurrent show creation for the same screen is serialised."
:::

::: gotcha
Edge cases worth knowing: there's no buffer for cleaning or ads between shows (a common real requirement: add `+ INTERVAL 15 MINUTE`). And updating a movie's `duration_min` later is not re-checked against existing shows, so a longer duration could create overlaps after the fact.
:::

## 13.3 Deleting a show (`deleteShow`, one transaction)

1. Show exists? Else 404.
2. Lock **all** its `show_seats` rows `FOR UPDATE` (ordered), computing `lock_active` and `has_booking`.
3. Blocked if any seat is booked, in a booking (pending or confirmed), or **actively held**: 409 "Show has bookings or seats currently held; it cannot be deleted", with `unavailable: [ids]`.
4. Otherwise `DELETE FROM shows`. `show_seats` rows go by CASCADE.

**Why lock the seats first?** Without the lock, a user could lock or book a seat between the check and the delete, and the delete would then wipe out an active hold. With the lock held, any concurrent `lockSeats` on those seats **waits**, then finds the rows gone and gets a 404. Expired holds don't block deletion. The FK RESTRICT on `booking_seats` remains a safety net.

## 13.4 Admin reports (`src/queries/adminReports.js`)

| Endpoint | Returns | Key SQL techniques |
|---|---|---|
| `GET /api/admin/bookings` | Every booking with user, show, movie, cinema, seats, latest payment status | Dynamic WHERE (status, user_id, show_id, from, to), whitelist, LEFT JOINs, `GROUP_CONCAT`, correlated subquery, `LIMIT/OFFSET` with caps |
| `GET /api/admin/reports/revenue` | Per movie: paid bookings, revenue | CTE with `DISTINCT` to avoid fan-out double counting, LEFT JOIN so zero-revenue movies appear, `COALESCE` |
| `GET /api/admin/reports/shows` | Per show: total, booked, held seats, occupancy %, seat revenue | Conditional `COUNT(CASE…)`, `NULLIF` against divide-by-zero, active-hold check with `NOW(3)` |

Details of each query are in Chapter 5. Two subtle points:

- **Revenue counts only `payments.status = 'success'`**, and that condition is in the `ON` clause of the LEFT JOIN, not in `WHERE`. In `WHERE`, it would turn the LEFT JOIN into an INNER JOIN, and movies with no payments would vanish. *ON filters the joined rows; WHERE filters the result.*
- **Date filters use half-open ranges**: `booking_time >= from AND booking_time < to + 1 day`.

## 13.5 The city filter feature

**Goal**: on a movie page, filter cinemas and showtimes by city.

**API design**: extend the existing collection endpoint with optional query parameters rather than adding new routes. Old clients that call `GET /api/cinemas` with no parameters get exactly the same response as before (**backward compatible**).

```js
// src/controllers/cinemaController.js
const listCinemas = async (req, res) => {
  const { movie_id, city } = req.query;
  const movieId    = movie_id === undefined ? undefined : parsePositiveInt(movie_id, "movie_id");
  const cityFilter = city === undefined ? undefined : parseString(city, "city", { max: 100 });

  let cinemas;
  if (movieId)         cinemas = await getCinemasForMovie(movieId, cityFilter);
  else if (cityFilter) cinemas = await getCinemasByCity(cityFilter);
  else                 cinemas = await getAllCinemas();
  res.json(cinemas);
};
```

| Request | Result |
|---|---|
| `GET /api/cinemas` | All cinemas, ordered by city, name (unchanged behaviour) |
| `GET /api/cinemas?city=Mumbai` | All cinemas in Mumbai |
| `GET /api/cinemas?movie_id=1` | Cinemas with **upcoming** shows of movie 1, with `show_count` |
| `GET /api/cinemas?movie_id=1&city=Pune` | Same, Pune only |
| `GET /api/cinemas/:id/screens` | Screens of a cinema (added for the admin add-show form) |

The movie query builds its conditions the safe way (Chapter 5.2):

```sql
SELECT c.cinema_id, c.name, c.city, COUNT(*) AS show_count
FROM cinemas c
JOIN screens sc ON sc.cinema_id = c.cinema_id
JOIN shows s    ON s.screen_id  = sc.screen_id
WHERE s.movie_id = ? AND s.show_time > NOW() [AND c.city = ?]
GROUP BY c.cinema_id, c.name, c.city
ORDER BY c.city, c.name
```

- INNER JOINs mean cinemas without upcoming shows of the movie are excluded, which is the point of the filter.
- `COUNT(*)` after GROUP BY counts that cinema's matching shows.
- Validation: a non-numeric `movie_id` → 400; an empty or too-long `city` → 400.

**Frontend**: `CityFilter.jsx` shows city buttons on the movie page, built from `GET /cinemas?movie_id=…`. Picking a city fetches `/cinemas?movie_id=…&city=…` (with `encodeURIComponent` on the city) to list that city's cinemas, and hands that city's `cinema_id`s to the movie page, which narrows the showtimes it already loaded from `/shows?movie_id=…` to those cinemas. While the new city's response is loading, the component ignores the previous city's result (it checks every returned cinema matches the picked city), which avoids a stale-response race.

::: gotcha
**Inconsistency to know**: `getAllShows` filters with `c.city LIKE ?`, while `cinemaQueries` uses `c.city = ?`. Without `%` wildcards, LIKE acts as an equality test, but a user could send `city=%` and match every city, or `M%` for prefix matching. That's harmless here, but `=` is the precise operator. Both are case-insensitive under MySQL's default collation. For a real product you'd normalise cities into a `cities` table and filter by `city_id`.
:::
