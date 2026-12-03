# 2. HTTP and REST, applied to this API

::: lead
Every backend interview checks that you understand the protocol your API speaks. This chapter covers HTTP basics, REST design, methods, status codes and idempotency, each tied to a real endpoint in Marquee.
:::

## 2.1 What actually travels over the wire

An HTTP request is plain text: a **request line**, **headers**, a blank line, and an optional **body**.

```http
POST /api/bookings/lock HTTP/1.1
Host: movies.example.com
Content-Type: application/json
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjIs…
Content-Length: 39

{"showId":7,"showSeatIds":[101,102]}
```

And the response:

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Access-Control-Allow-Origin: http://localhost:5173

{"message":"Seats locked","lockedUntil":"2026-12-04T10:15:00.123Z","seats":[101,102]}
```

| Part | In this request | Read in Express by |
|---|---|---|
| Method | `POST` | `req.method` (routing picks it for you) |
| Path | `/api/bookings/lock` | routing |
| Path parameter | `/api/movies/:id` → `5` | `req.params.id` (always a **string**) |
| Query string | `/api/shows?movie_id=5&city=Pune` | `req.query.movie_id` (strings) |
| Headers | `Authorization`, `Content-Type` | `req.headers.authorization` (lower-cased) |
| Body | JSON | `req.body` (after `express.json()`) |

::: gotcha
Path and query parameters always arrive as **strings**. `req.params.id` is `"5"`, not `5`. This is why every handler runs `parsePositiveInt(req.params.id, "id")` before using it (Chapter 8). Comparing `"5" === 5` is `false`, so a missing conversion causes silent bugs, especially in ownership checks like `booking.user_id !== uid`.
:::

## 2.2 REST in one page

**REST (Representational State Transfer)** is an architectural style for APIs:

- **Resources are nouns, identified by URLs**: `/api/movies`, `/api/movies/5`, `/api/cinemas/3/screens`.
- **HTTP methods are the verbs**: GET reads, POST creates, PUT replaces, PATCH partially updates, DELETE removes.
- **Stateless**: each request carries everything the server needs, including the JWT. The server keeps no per-client session in memory between requests. This is what lets you run several copies of the server behind a load balancer.
- **Representations**: the server sends a representation of the resource (JSON here), not the resource itself.
- **Uniform interface**: standard methods, standard status codes, standard headers.
- **Cacheable**: GET responses can be cached (not used here, but a design property).

### How Marquee follows (and bends) REST

| Endpoint | RESTful? | Comment |
|---|---|---|
| `GET /api/movies/:id` | yes | Classic resource read. |
| `GET /api/cinemas/:id/screens` | yes | Nested sub-resource: screens *of* a cinema. |
| `GET /api/shows?movie_id=5&city=Pune` | yes | Filtering a collection with query params. |
| `POST /api/admin/movies` | yes | Create in a collection → `201 Created`. |
| `PUT /api/admin/movies/:id` | yes | Full replacement: all three fields are required. |
| `POST /api/bookings/lock` | pragmatic | Models an **action** (a "lock" resource), common for workflows. |
| `DELETE /api/bookings/lock` *with a body* | pragmatic | Works, but DELETE bodies have no defined meaning in the HTTP spec and some proxies drop them. A purer design would be `DELETE /api/locks/:id` or `POST /api/bookings/release`. |
| `POST /api/payments/pay` | pragmatic | Action-style (RPC-like) endpoint, normal for payments. |

::: tip
If asked "Is your API RESTful?", say: "Mostly. Catalogue reads and admin CRUD are textbook REST. The booking workflow uses action-style endpoints like `/lock`, `/confirm` and `/pay`, because a booking is a multi-step process rather than a single resource. That's a common, pragmatic choice. If I were strict, I'd model the hold as a resource, e.g. `POST /holds` returning a hold id, then `DELETE /holds/:id`."
:::

## 2.3 HTTP methods, safety and idempotency

| Method | Meaning | Safe? (no side effects) | Idempotent? (repeat = same result) | Used in Marquee |
|---|---|---|---|---|
| GET | Read | yes | yes | all catalogue reads, reports |
| POST | Create / action | no | **no** | register, login, lock, confirm, pay, create movie/show |
| PUT | Replace whole resource | no | yes | update movie |
| PATCH | Partial update | no | not guaranteed | not used |
| DELETE | Remove | no | yes | delete movie/show, release seats |

::: def
**Idempotent** means making the same request once or N times leaves the server in the same state. `PUT /movies/5 {title:"X"}` twice still leaves title X, so it is idempotent. `POST /bookings/confirm` twice could create two bookings, so it is **not** idempotent.
:::

**How does Marquee protect non-idempotent POSTs from duplicates?**

- `POST /bookings/confirm` sent twice: the second request finds the seats already in `booking_seats` (`has_booking = 1`), so it fails with **409 "Seat lock missing, expired, or already used"**. The DB also has `UNIQUE(show_seat_id)` on `booking_seats`, so a duplicate insert cannot succeed even if the check were bypassed.
- `POST /payments/pay` sent twice at the same moment: the booking row is locked with `SELECT … FOR UPDATE`, so the second request waits, then sees `status = 'confirmed'` and gets **409 "Booking is already confirmed"**. You were never charged twice. This is exactly what `tests/race-pay.js` tests.
- `POST /bookings/lock` twice by the same user: allowed, and it just refreshes the hold (the check allows `locked_by === uid`). It is effectively idempotent.

::: tip
The industry solution for safe retries of payment-style POSTs is an **idempotency key**: the client sends a unique `Idempotency-Key` header, and the server stores the result of the first request under that key and replays it for duplicates. Stripe does this. Marquee relies on state checks plus row locks instead, which is correct for its flow. Mention idempotency keys as an improvement (Chapter 18).
:::

## 2.4 Status codes used in this project

You should be able to justify every status code your API returns.

| Code | Name | When Marquee sends it | Where |
|---|---|---|---|
| **200** | OK | Successful read/update/delete, seats locked, payment succeeded | most controllers |
| **201** | Created | New user, new movie, new show, new (pending) booking | `register`, `createMovieHandler`, `createShowHandler`, `confirmBookingHandler` |
| **400** | Bad Request | Validation failed, malformed JSON, `limit > 200`, `from > to` | `validate.js`, `errorHandler` |
| **401** | Unauthorized (really "unauthenticated") | Missing/bad/expired token; wrong email or password | `requireAuth`, `login` |
| **402** | Payment Required | Simulated payment failed, so the booking is cancelled | `paymentController` |
| **403** | Forbidden | Logged in but not allowed: non-admin on `/api/admin`, paying someone else's booking | `requireAdmin`, `processPayment` |
| **404** | Not Found | Unknown route, movie/show/cinema/booking doesn't exist, seat not in show | `notFound`, query modules |
| **409** | Conflict | Seat taken, email already registered, overlapping show, movie has shows, booking already paid, duplicate key | many |
| **410** | Gone | Payment window expired, so the booking is gone | `paymentController` |
| **429** | Too Many Requests | Rate limit exceeded on login/register | `rateLimit.js` |
| **500** | Internal Server Error | Anything unexpected (bug, DB down); details logged, not sent | `errorHandler` |

::: say
"**401 vs 403**: 401 means 'I don't know who you are': no token, or an invalid or expired one. The fix is to log in. 403 means 'I know who you are, and you're not allowed': a normal user hitting an admin route, or trying to pay another user's booking. Logging in again won't help."
:::

::: say
"**400 vs 409**: 400 means the request itself is malformed or invalid. Retrying it unchanged will always fail. 409 means the request is valid, but it conflicts with the current state of the resource: the seat was free a second ago and now someone else holds it. The same request might succeed later or with different data."
:::

::: tip
Why 402 and 410 for payments? They let the frontend tell outcomes apart **by status code alone**. In `PayPanel.jsx`: `if (e.status === 402 || e.status === 410) onDone({ ok: false, … })` means "the booking is cancelled, show the start-again screen", while any other error (e.g. a network failure) keeps the user on the pay screen to retry. Good status codes are part of the contract with the frontend.
:::

## 2.5 Request and response format conventions

- All bodies are **JSON**. The server sets `Content-Type: application/json` automatically via `res.json()`.
- **Errors always have the same shape**: `{ "error": "message" }`, plus optional extra fields: `unavailable: [ids]` for seat conflicts, `conflictingShows: [ids]` for show overlaps. A consistent error shape means the frontend has one place that reads errors (`api.js`: `data.error`).
- **Lists**: plain arrays for catalogue endpoints (`/movies`), `{count, bookings}` for paginated lists.
- **Field naming**: DB columns are `snake_case` (`show_time`), and request bodies in the booking flow are `camelCase` (`showId`, `showSeatIds`). This mix is an inconsistency worth admitting if asked. Pick one convention per API.
- **Timestamps** are ISO-8601 strings in UTC (e.g. `2026-12-04T10:15:00.123Z`), produced by JSON-serialising JavaScript `Date` objects.
- **Money** is sent as DECIMAL strings like `"350.00"`. mysql2 returns DECIMAL columns as strings on purpose, so no precision is lost (Chapter 9).

## 2.6 Pagination

`GET /api/admin/bookings?limit=50&offset=100` and `GET /api/bookings/mine?limit=20&offset=0` use **offset pagination**:

```sql
… ORDER BY b.booking_time DESC, b.booking_id DESC
LIMIT ? OFFSET ?
```

- **Defaults and caps**: limit defaults to 50, max 200 for admin and 100 for users. Without a cap, `?limit=10000000` would make the DB build and send a huge result (a cheap denial-of-service).
- **Stable ordering**: the tie-breaker `booking_id DESC` matters. Two bookings with the same timestamp could otherwise swap places between pages, so a row would appear twice or be skipped.
- **Trade-off**: `OFFSET 100000` still makes MySQL walk past 100 000 rows. For large tables use **keyset (cursor) pagination**: `WHERE (booking_time, booking_id) < (?, ?) ORDER BY … LIMIT 50`, passing the last row's values as the cursor.

## 2.7 HTTPS and where TLS ends

The Node server speaks plain HTTP on `PORT`. In production a reverse proxy (here Caddy, on the preview server) terminates **TLS**: it holds the certificate, decrypts HTTPS, and forwards plain HTTP to Node on localhost. TLS matters because the JWT and the password travel in every request. Without HTTPS, anyone on the same Wi-Fi could read them.
