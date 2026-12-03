# 20. Interview question bank with model answers

::: lead
Cover the answer, say yours out loud, then compare. Answers are written to be spoken: short first sentence, then detail. Questions marked ★ are the most likely ones.
:::

## 20.1 Project overview

::: qa

### ★ Tell me about your project.
Use the 2-minute pitch (Start here). Lead with the problem (double booking), then the solution (transactions + row locks + expiry + unique constraint), then the supporting pieces (JWT auth, roles, validation, rate limits, admin, React frontend).

### ★ What was the hardest part?
Concurrency in the booking flow. Making seat locking race-free with `SELECT … FOR UPDATE`, then handling the subtle race where a payment arrives at the exact moment its window expires while another user tries to grab the seat. Both paths lock the booking row first and re-check its status, so they serialise, and I wrote a test that hits that boundary repeatedly.

### Why did you choose MySQL over MongoDB?
The data is highly relational (cinemas → screens → seats → shows → bookings), and the core requirement is transactional correctness: ACID transactions across several tables, row-level locks, foreign keys and unique constraints. InnoDB gives all of that natively. MongoDB has multi-document transactions now, but relational constraints like "a seat appears in at most one booking" are most naturally enforced with a SQL UNIQUE constraint.

### Why Express and not NestJS or Fastify?
Express is minimal and widely known, which kept the focus on the backend concepts rather than a framework. Express 5 also handles async errors natively. NestJS would add structure (modules, DI, DTO validation) for a larger team; Fastify would add speed and schema validation. Either would be a reasonable choice at larger scale.

### How is your code organised?
Routes → middleware → controllers → query modules → DB pool/transaction helper. Routes wire URLs, controllers handle HTTP, query modules hold validation, SQL and business rules. Utilities provide JWT, validation, the error factory and the transaction wrapper.
:::

## 20.2 HTTP and REST

::: qa

### ★ What is REST?
An architectural style where resources are identified by URLs, manipulated with standard HTTP methods, and represented as JSON. Requests are stateless and use standard status codes. My catalogue and admin CRUD follow it closely; the booking workflow uses action-style endpoints (`/lock`, `/confirm`, `/pay`) because it's a process, not a single resource.

### ★ Difference between PUT and PATCH?
PUT replaces the whole resource and is idempotent; PATCH applies a partial update. My `PUT /admin/movies/:id` requires all three fields, which is true replacement semantics.

### ★ What does idempotent mean? Which of your endpoints are?
Repeating the request leaves the same state. GET, PUT and DELETE are idempotent by definition. Release seats is effectively idempotent (releasing twice is harmless). POST confirm and POST pay aren't inherently idempotent, but duplicates are rejected by state checks under row locks: a second confirm gets 409 because the seats already have a booking, and a second pay gets 409 because the booking is already confirmed.

### ★ 401 vs 403?
401: not authenticated (no, invalid or expired token). 403: authenticated but not permitted (a user on an admin route, or paying someone else's booking).

### Why 409 for a taken seat and not 400?
The request is well-formed; it conflicts with the current state of the resource. The same request could succeed for another seat or later. 400 is for malformed or invalid input.

### Why do you use 402 and 410?
So the client can tell outcomes apart by status alone: 402 means payment failed, 410 means the payment window expired. In both cases the booking was cancelled, and the UI shows a "choose seats again" screen; other errors keep the user on the pay screen.

### How do you paginate?
`LIMIT ? OFFSET ?` with a default of 50 and a cap of 100/200, and a deterministic order with a tie-breaker (`booking_time DESC, booking_id DESC`). For large tables I'd switch to keyset pagination.

### What's the difference between path and query parameters?
Path params identify a resource (`/movies/5`); query params filter, sort or paginate a collection (`/shows?movie_id=5&city=Pune`). Both arrive as strings, so I parse and validate them.
:::

## 20.3 Express and Node

::: qa

### ★ What is middleware?
A function `(req, res, next)` in the request pipeline that can read or modify the request, end it with a response, or pass control on with `next()` (or `next(err)` to jump to the error handler). Mine include cors, json parsing, `requireAuth`, `requireAdmin`, the rate limiters, notFound and errorHandler.

### ★ How does error handling work in your app?
Code throws `httpError(status, message)`. Express 5 forwards rejected promises from async handlers to my four-argument error middleware, which returns the message for 4xx errors, maps known MySQL codes (duplicate entry → 409, FK violation → 409, data too long → 400), and for anything else logs the stack trace and returns a generic 500, so nothing internal leaks.

### What changed in Express 5 that matters to you?
Async handlers that throw or reject are passed to the error handler automatically. In Express 4 the request would hang with an unhandled rejection unless you wrapped every handler.

### How does Node handle many requests on one thread?
The event loop: I/O like database queries is non-blocking, so while one request awaits MySQL, the thread serves others. CPU-heavy work (bcrypt) runs on libuv's thread pool via the async API.

### If Node is single-threaded, how can you have race conditions?
Every `await` yields, so two requests interleave between their check and their write. And multiple processes or servers run truly in parallel. That's why I solve races in the database with locks, not in JavaScript.

### Why is the order of `app.use` important?
Middleware runs in registration order. CORS first, so every response, including errors, has CORS headers. Body parsing before routes, so `req.body` exists. 404 after all routes. The error handler last.
:::

## 20.4 Database and SQL

::: qa

### ★ Walk me through your schema.
Cinemas have screens; screens have seats with a seat type (price multiplier). A show is a movie on a screen at a time with a base price. `show_seats` has one row per seat per show with its status: that's where locking happens. Bookings belong to users and contain booking_seats (with a price snapshot), and payments belong to bookings. Eleven tables in 3NF.

### ★ Why a separate `show_seats` table?
A physical seat exists for every show, but its availability differs per show. Status belongs to the (show, seat) pair. Pre-creating those rows at show creation also gives the booking flow existing rows to lock.

### ★ How do you prevent double booking at the database level?
`UNIQUE(show_seat_id)` on `booking_seats`: one show_seat can be in at most one booking. Even if application logic failed, the second insert would fail with a duplicate-key error.

### ★ What indexes did you add and why?
On foreign keys used in joins and filters (`shows.movie_id`, `shows.screen_id`, `show_seats.show_id`, `bookings.user_id`, `booking_seats.booking_id`, `payments.booking_id`), on `shows.show_time` for upcoming-show queries, and on `show_seats.status` for the sweeper. Composite UNIQUE constraints double as indexes via the leftmost-prefix rule.

### Why DECIMAL for money?
It's exact. Floats are binary approximations (0.1 + 0.2 ≠ 0.3). I also do sums in integer paise in JavaScript, and mysql2 returns DECIMAL as strings to preserve precision.

### Why do you store the price in `booking_seats`?
It's a historical snapshot. If the admin changes prices later, past bookings must still show what was paid.

### What's the difference between CASCADE, RESTRICT and SET NULL?
On parent delete: CASCADE deletes the children, RESTRICT refuses the delete, SET NULL nulls the child's foreign key. I use CASCADE for dependent rows, RESTRICT for sold seats and seat types, and SET NULL for `locked_by` when a user is deleted.

### ★ What is SQL injection and how do you prevent it?
Injecting SQL syntax through input that's concatenated into a query. I use `?` placeholders everywhere, so values are escaped by the driver. Dynamic WHERE clauses are built only from constant fragments, with values in the params array; enum-like inputs are whitelisted.

### INNER JOIN vs LEFT JOIN, with an example from your code?
INNER keeps only matched rows (show list: every show has a movie and a screen). LEFT keeps all left rows (revenue report: movies with no sales still appear with `COALESCE(SUM(…), 0)`; booking lists: cancelled bookings with no seat rows still appear).

### What's the N+1 problem? Did you have it?
Fetching a list, then one query per item. I avoided it by fetching bookings with their seats in one query using JOINs and `GROUP_CONCAT`, then splitting the string into an array.

### What's a CTE? Where did you use one?
A named subquery (`WITH … AS`). In the revenue report, I first collapse booking_seats to one row per booking and show, so joining payments doesn't multiply amounts by the number of seats (join fan-out).

### Why does `lower(email) = ?` hurt performance?
Applying a function to the column prevents normal index use, so it's a full scan. Since the input is already lower-cased and the collation is case-insensitive, `email = ?` is correct and indexed, or I could add a functional index.

### What's a connection pool and why 10?
A set of reusable open connections, which avoids per-request connection setup and protects MySQL's connection limit. 10 is a sensible default for one instance; total connections across instances must stay under `max_connections`. Extra requests queue.
:::

## 20.5 Transactions and concurrency ★★★

::: qa

### ★ What is a transaction? Explain ACID.
A unit of work that commits or rolls back entirely. Atomicity: all or nothing. Consistency: constraints hold. Isolation: concurrent transactions don't see partial work. Durability: committed data survives crashes. My `confirmBooking` inserts a booking and its seats and extends the locks atomically.

### ★ How exactly do you stop two users booking the same seat?
Inside a transaction, `SELECT … FOR UPDATE` on the seat rows takes exclusive row locks. A second transaction requesting the same rows waits until the first commits, then reads the updated status, sees the seat is held by someone else, and returns 409. The UNIQUE constraint on booking_seats is the final guarantee.

### ★ What does SELECT … FOR UPDATE do?
It reads the latest committed version of the rows and places exclusive locks on them until the transaction ends. Other locking reads and writes on those rows wait; plain non-locking SELECTs still read a snapshot without waiting (MVCC).

### ★ What isolation level do you use, and why?
READ COMMITTED. Correctness comes from explicit row locks, not snapshots. READ COMMITTED ensures any plain read after waiting on a lock sees the latest committed data rather than a snapshot taken earlier in the transaction, and it avoids gap locks, so there are fewer deadlocks. Phantoms don't matter because I only lock existing rows by id.

### What are dirty reads, non-repeatable reads and phantoms?
Dirty: reading uncommitted data. Non-repeatable: the same row read twice gives different values. Phantom: the same range query returns new rows. READ COMMITTED prevents dirty reads only; REPEATABLE READ (the MySQL default) also prevents non-repeatable reads; SERIALIZABLE prevents all three.

### ★ What is a deadlock and how do you avoid it?
Two transactions each wait for a lock the other holds. I avoid them with consistent lock ordering: seats are always locked in ascending `show_seat_id` order (`ORDER BY … FOR UPDATE`), and bookings are always locked before seats across all code paths. Transactions are short. InnoDB would detect a deadlock and abort one transaction; I'd add an automatic retry for that.

### ★ Pessimistic vs optimistic locking. Which did you use, and why?
Pessimistic: lock first with `FOR UPDATE`, because popular seats have real contention, and it lets me report exactly which seats are unavailable. Optimistic would be a conditional `UPDATE … WHERE status = 'available'` (or a version column) and checking `affectedRows`. That's better when conflicts are rare.

### What does SKIP LOCKED do and where do you use it?
It skips rows locked by other transactions instead of waiting. The sweeper uses it so it never blocks or interferes with a user mid-payment, and so multiple sweepers split the work instead of colliding.

### What is FOR SHARE and where do you use it?
A shared lock: others can read-lock but not modify or delete until commit. When creating a show I take it on the movie row, so the movie can't be deleted or its duration changed while I run the overlap check and insert.

### ★ How do seat holds expire?
Lazily and eagerly. Every decision computes `locked_until > NOW(3)`, so an expired hold counts as free immediately. A sweeper running every minute also physically resets expired holds and cancels unpaid bookings. Correctness doesn't depend on the sweeper.

### Why compare times in SQL instead of JavaScript?
One clock. If several app servers had slightly different clocks, decisions would be inconsistent. Using the database's `NOW()` gives a single source of truth.

### What happens if a payment arrives exactly when the window expires?
Payment and the competing lock both lock the booking row first, so they serialise. If payment goes first, it sees the seats' locks have expired, cancels the booking and returns 410. If the other user's lock goes first, it cancels the stale booking and takes the seat, and the payment then sees "already cancelled" and returns 409. Either way exactly one user gets the seat and nobody pays for nothing.

### What happens if the server crashes mid-transaction?
The transaction never committed, so when the connection drops MySQL rolls it back automatically. No partial booking can exist.

### How did you test concurrency?
Scripts that fire concurrent requests with `Promise.all`: 20 lock attempts on one seat from two users (exactly one winner), 10 simultaneous payments on one booking (exactly one success), and 10 rounds of pay-vs-expiry at the boundary, asserting the final DB state directly.

### Why not use a JavaScript mutex or in-memory lock?
It only works inside one process. With multiple instances or a restart it fails. The database is the only component every request shares.

### How would you handle this at much bigger scale?
Seat holds in Redis with `SET NX PX` (atomic, auto-expiring), the SQL DB for confirmed bookings with the unique constraint still guarding them, a virtual waiting room for big on-sales, WebSocket updates for seat maps, and sharding by show or region.
:::

## 20.6 Authentication

::: qa

### ★ How does login work?
Validate the input, find the user by email, and always run `bcrypt.compare` (against a dummy hash if the user doesn't exist, to keep timing constant). On success, sign a JWT containing userId, email and role with a one-hour expiry and return it. On failure, return a generic 401 "Invalid credentials".

### ★ How are passwords stored?
As bcrypt hashes with cost 10. Each has a unique random salt stored inside the hash string. Plain passwords are never stored or logged.

### ★ What is salting and why?
A random value mixed into each password before hashing, so identical passwords get different hashes. It defeats rainbow tables and forces attackers to crack each hash separately.

### Why bcrypt over SHA-256?
SHA-256 is fast, so billions of guesses per second on a GPU. bcrypt is deliberately slow and adaptive: the cost can increase over time. Argon2id is the modern alternative.

### Why limit passwords to 72 bytes?
bcrypt ignores everything after 72 bytes, so longer passwords would be silently truncated. I reject them explicitly, measuring bytes, not characters, since UTF-8 characters can be up to 4 bytes.

### ★ What timing attack did you fix?
Login skipped bcrypt for unknown emails, so they returned about 10× faster than wrong passwords for real accounts, revealing which emails were registered. Now bcrypt always runs, against a precomputed dummy hash if needed.

### ★ What is a JWT? Is it encrypted?
A signed token with three base64url parts: header, payload (claims) and signature. It's not encrypted: anyone can read the payload. The HMAC signature prevents tampering. Changing the role invalidates the signature.

### ★ JWT vs sessions?
Sessions store state on the server (easy revocation, but they need a shared store). JWTs are stateless (scale easily, no lookup), but they're hard to revoke before expiry, and role changes don't apply until a new token is issued.

### How do you log out a user with JWT?
Currently the client deletes the token; the server can't revoke it, so it remains valid up to an hour. Proper solutions: short-lived access tokens with refresh-token rotation stored in the DB, or a denylist of token ids in Redis.

### Where do you store the token on the client? Is that safe?
In localStorage. It's simple, but readable by any script, so XSS could steal it. React escaping reduces XSS risk. Production: an httpOnly, Secure, SameSite cookie, plus CSRF protection.

### How do you protect login from brute force?
express-rate-limit: 10 failed attempts per 15 minutes per IP (successful logins don't count), plus bcrypt's slowness. Improvements: a Redis store, trust proxy for correct IPs, per-account throttling or lockout, and CAPTCHA.

### What happens if two people register the same email at the same time?
Both may pass the existence check, but `UNIQUE(email)` makes the second insert fail with ER_DUP_ENTRY, which I catch and return as 409. The constraint is the real guarantee.
:::

## 20.7 Authorization

::: qa

### ★ How do you implement admin-only routes?
`router.use(requireAuth, requireAdmin)` at the top of the admin router: authenticate, then check `req.user.role === "admin"`, else 403. New admin routes are protected by default.

### ★ How do you stop a user accessing another user's booking?
Identity comes only from the verified token. Queries filter by `req.user.id`, and payment checks `booking.user_id === uid` and returns 403. This prevents IDOR.

### What is IDOR?
Insecure Direct Object Reference: changing an id in a request to access someone else's object, because the server doesn't check ownership. It's in the OWASP Top 10's #1 category, broken access control.

### Is hiding the admin link in React enough?
No, it's only UX. The client is fully controlled by the user. Every admin endpoint enforces the role on the server.

### What if an admin is demoted while logged in?
Their token still says admin until it expires (up to an hour). Fix: re-check the role from the DB on admin routes, use shorter tokens, or add a token version.

### Can a user make themselves admin at registration?
No. Registration only inserts name, email and password hash; the role defaults to 'user' in the DB. Extra body fields are ignored, so there's no mass assignment.
:::

## 20.8 Validation, errors, overflow and limits

::: qa

### ★ How do you validate input?
A shared module: strict integer parsing (digit strings or safe integers, range 1..INT_MAX), prices validated in paise up to the column maximum, trimmed strings with max lengths matching the columns, lower-cased emails, password length in bytes. Each returns a clean value or throws a 400.

### Why not just use parseInt?
It's too lenient: `parseInt("5abc")` is 5, `parseInt("1e3")` is 1, and `Number("")` is 0. I accept only one unambiguous representation.

### ★ How do you handle integer overflow?
Ids are rejected above MySQL INT's max (2,147,483,647), and numbers must be safe JS integers (≤ 2^53 − 1). Prices are capped at DECIMAL(8,2)'s maximum, and totals use a wider DECIMAL(10,2).

### What limits protect the server from abuse?
Body size (100 KB), max 10 seats per request with dedupe, pagination caps, string length caps, the 72-byte password cap, rate limits on auth, the pool size of 10 with queuing, hold expiry, and the booking cut-off. Plus `NULLIF` against division by zero in reports.

### What happens with malformed JSON?
`express.json()` throws `entity.parse.failed`, and the error handler returns 400 "Malformed JSON body".

### Why not send the real error message for 500s?
It could leak SQL, table names or stack traces that help attackers. I log details server-side and return a generic message.
:::

## 20.9 Frontend integration

::: qa

### ★ How does the frontend talk to the backend?
A single `api()` wrapper around `fetch` that prefixes `/api`, sends JSON, attaches `Authorization: Bearer <token>` from localStorage, and throws an Error with the server's message and status for non-2xx responses. A `useFetch` hook handles loading, error and data state.

### ★ What is CORS?
A browser mechanism that lets a server allow cross-origin JavaScript to read its responses, via `Access-Control-Allow-*` headers. I whitelist origins from an env var and allow the Authorization header. Authenticated requests trigger an OPTIONS preflight.

### How do you avoid CORS in development?
Vite's dev server proxies `/api` to Express, so the browser sees one origin.

### How does the app remember you after a refresh?
The token is in localStorage. On load, AuthProvider calls `/auth/me`; a valid token restores the user, a 401 clears it. A `ready` flag prevents redirecting to login before that check finishes.

### Who decides if a seat is available, the client or the server?
Always the server. The UI only reflects it and re-fetches the seat map after every action or error.

### How does the UI handle a seat being taken by someone else?
The lock request returns 409 with an `unavailable` list. The UI shows the error and reloads the seat map.
:::

## 20.10 Design and scaling

::: qa

### ★ How would you scale this?
The API is stateless, so add instances behind a load balancer. Move rate-limit state to Redis, cache catalogue and seat-map reads, push seat changes via WebSockets, use read replicas for reads and reports, and for huge on-sales add a waiting room and Redis seat holds. Shard by show or region if needed.

### What would break first under load?
The rate limiter's in-memory store (wrong with multiple instances), hot-row contention on popular shows, repeated seat-map reads, and the DB connection limit as instances multiply.

### How would you integrate a real payment gateway?
Create a pending payment and a gateway order at confirm, let the client pay via the gateway SDK, then confirm through a signature-verified, idempotent webhook that locks the booking and checks the window. Refund if the payment lands after expiry. Never call the gateway inside a DB transaction.

### How would you send booking confirmation emails?
Asynchronously: after commit, enqueue a job (BullMQ/SQS). A worker sends the email with retries. Never send email inside the transaction or block the response on it. For reliability, use the **outbox pattern**: insert an outbox row in the same transaction, and a worker publishes it.

### How would you add a real-time seat map?
WebSockets (Socket.IO) or Server-Sent Events: after each lock, release or booking commits, publish the change (via Redis pub/sub across instances) to clients viewing that show.

### ★ What would you improve?
Deadlock retry in the transaction helper; JWT in an httpOnly cookie with refresh rotation; trust proxy plus a Redis-backed rate limiter; a Supertest integration suite in CI; FK `RESTRICT` for movies; effective seat status in the seat-map query; graceful shutdown; helmet; OpenAPI docs.
:::

## 20.11 Rapid-fire definitions

::: qa

### Stateless?
The server keeps no client session between requests; each request carries its credentials.

### Horizontal vs vertical scaling?
More machines vs a bigger machine.

### Race condition?
The outcome depends on the timing of concurrent operations.

### Atomic operation?
Indivisible: it fully happens or doesn't, with no observable intermediate state.

### Primary vs foreign key?
A unique row identifier, vs a reference to another table's key.

### Normalisation?
Structuring tables to remove redundancy and update anomalies (1NF/2NF/3NF).

### Index trade-off?
Faster reads, slower writes, more storage.

### Hashing vs encryption?
One-way vs reversible with a key.

### Authentication vs authorization?
Who you are vs what you may do.

### CORS preflight?
The OPTIONS request a browser sends before a non-simple cross-origin request.

### Environment variables?
Configuration outside the code, for secrets and per-environment settings (Twelve-Factor).

### Event loop?
Node's mechanism for running callbacks when I/O completes, letting one thread serve many concurrent requests.
:::
