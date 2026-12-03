# 1. The big picture: architecture

::: lead
Before any detail, you should be able to draw this system on a whiteboard in one minute: the browser, the API, its layers, the database, and the background job.
:::

## 1.1 System diagram

```text
┌──────────────────────────── Browser ────────────────────────────┐
│  React 19 SPA (Vite build)                                      │
│  pages/ → useFetch / api.js → fetch("/api/...")                 │
│  JWT kept in localStorage, sent as  Authorization: Bearer <jwt> │
└───────────────────────────────┬─────────────────────────────────┘
                                │  HTTPS, JSON
                                ▼
┌──────────────────── Node.js process (server.js) ─────────────────┐
│  Express 5 app                                                   │
│   1 cors()            2 express.json()                           │
│   3 routers  /api/movies /api/cinemas /api/shows /api/seatmap    │
│              /api/auth  /api/bookings /api/payments /api/admin   │
│        └─ route-level middleware: requireAuth, requireAdmin,     │
│           loginLimiter, registerLimiter                          │
│   4 controllers  (read req, call queries, shape response)        │
│   5 queries      (validation + SQL, transactions)                │
│   6 notFound → errorHandler (single place that formats errors)   │
│                                                                  │
│  Background: expiry sweeper (setInterval, every 60 s)            │
└───────────────────────────────┬──────────────────────────────────┘
                                │  mysql2 connection pool (10)
                                ▼
┌──────────────────────── MySQL 8 / InnoDB ────────────────────────┐
│ cinemas → screens → seats ← seat_types                           │
│ movies → shows → show_seats → booking_seats → bookings → users   │
│                                       payments → bookings        │
└──────────────────────────────────────────────────────────────────┘
```

## 1.2 Tech stack and why each piece

| Layer | Choice | Why (what to say) |
|---|---|---|
| Runtime | **Node.js** | Event-driven, non-blocking I/O. A booking API is I/O-bound (waiting on the DB), which Node handles well with a single thread and async/await. |
| Framework | **Express 5** | Minimal, well known, middleware-based. Express 5 adds **automatic forwarding of rejected promises** from async handlers to the error handler, so controllers don't need `try/catch`. |
| Database | **MySQL 8, InnoDB engine** | A booking system needs **ACID transactions**, **row-level locking**, **foreign keys** and **unique constraints**. InnoDB provides all of these. Relational data (movies → shows → seats → bookings) fits SQL naturally. |
| DB driver | **mysql2/promise** | Promise API (works with async/await), connection pooling, safe `?` placeholders. |
| Passwords | **bcrypt** | A slow, salted, adaptive hash designed for passwords. |
| Tokens | **jsonwebtoken (JWT)** | Stateless authentication: the server does not need a session table. |
| Abuse protection | **express-rate-limit** | Limits brute-force login and spam registration. |
| Cross-origin | **cors** | Lets the React dev server (port 5173) call the API (port 3000). |
| Config | **dotenv** | Loads secrets and settings from `.env`, keeping them out of the code. |
| Frontend | **React 19 + React Router 7 + Vite** | SPA, client-side routing, fast dev server with a proxy to the API. |

## 1.3 Folder structure

```text
movie-booking-system/
├── server.js                 ← entry point: builds the app, mounts routes, starts server
├── db/
│   ├── db.js                 ← creates the mysql2 connection pool, checkConnection()
│   ├── schema.sql            ← all 11 CREATE TABLEs, constraints, indexes
│   └── seed.sql              ← demo data (10 cinemas, 10 movies, users, bookings)
├── src/
│   ├── routes/               ← URL + HTTP method → middleware → controller
│   ├── controllers/          ← HTTP layer: read req, call query fn, send JSON
│   ├── queries/              ← data layer: validation + SQL (+ business rules)
│   ├── middleware/           ← auth, requireAdmin, rateLimit, errorHandler
│   └── utils/                ← jwt, transaction, validate, httpError, expirySweeper
├── tests/
│   ├── race.js               ← 20 concurrent lock requests on one seat
│   └── race-pay.js           ← double-pay and pay-vs-expiry races
└── client/                   ← React frontend (Vite)
    └── src/ api.js, auth.jsx, useFetch.js, App.jsx, pages/…
```

## 1.4 Layered architecture (routes → controllers → queries)

The code is split into layers. Each layer has one job and only talks to the layer directly below it.

| Layer | Job | Knows about HTTP? | Knows about SQL? | Example |
|---|---|---|---|---|
| **Route** | Map URL + method to a handler; attach middleware | yes | no | `router.post("/lock", requireAuth, lockSeatsHandler)` |
| **Middleware** | Cross-cutting checks before the handler | yes | no | `requireAuth`, `requireAdmin`, rate limiters |
| **Controller** | Pull data out of `req`, call the query layer, choose status code, send JSON | yes | no | `lockSeatsHandler` |
| **Query module** | Validate input, run SQL, enforce business rules | no | yes | `lockSeats(client, {...})` |
| **DB pool / transaction helper** | Connections, BEGIN/COMMIT/ROLLBACK | no | yes | `withTransaction`, `pool` |

::: say
"I used a layered structure: routes only wire URLs to middleware and controllers, controllers only deal with HTTP (read the request, pick a status code), and query modules hold the SQL and business rules. That separation means the query functions don't depend on Express, so I could call them from a test, a script or the background sweeper. In fact the sweeper reuses the same transaction helper."
:::

::: tip
If asked "Why not MVC?": this *is* a form of MVC for an API. The "view" is the JSON response, the controller is the controller, and the query modules act as the model or repository layer. You could also call the query layer a **repository** or **data-access layer (DAL)**. In a bigger project you'd add a separate **service layer** between controllers and queries for business rules. Here the business rules live inside the query modules, a deliberate trade-off for a project this size.
:::

## 1.5 The life of one request, end to end

Example: a logged-in user locks seats 101 and 102 for show 7.

```text
Browser (Show.jsx)  holdSeats()
  └─ api('/bookings/lock', {method:'POST', body:{showId:7, showSeatIds:[101,102]}})
       └─ fetch('/api/bookings/lock', headers: Content-Type: application/json,
                                              Authorization: Bearer eyJhbGci…)
            │
            ▼ (dev: Vite proxy forwards /api → localhost:3000)
Express app (server.js)
  1 cors()          – adds Access-Control-Allow-Origin if origin is allowed
  2 express.json()  – parses body string → req.body = {showId:7, showSeatIds:[101,102]}
  3 app.use('/api/bookings', bookingsRouter)
       router.post('/lock', requireAuth, lockSeatsHandler)
  4 requireAuth     – reads header, jwt.verify → req.user = {id, email, role}
  5 lockSeatsHandler (controller)
       withTransaction(client => lockSeats(client, {showId, showSeatIds, userId:req.user.id}))
  6 withTransaction – gets a pooled connection, SET ISOLATION READ COMMITTED, BEGIN
  7 lockSeats (query)
       parseSeatRequest → validate ids, dedupe, max 10
       assertShowBookable → show exists, not started, > 30 min away
       releaseStalePendingBookings → cancel abandoned pending bookings on these seats
       SELECT … FOR UPDATE  (row locks on the 2 show_seats rows)
       check none are booked / held by someone else → else throw 409
       UPDATE show_seats SET status='locked', locked_by=?, locked_until=NOW(3)+5 min
  8 COMMIT → locks released, connection returned to pool
  9 res.status(200).json({message, lockedUntil, seats:[101,102]})
            │
            ▼
Browser: setHold(lockedUntil), setStep('held'), seatMap.reload(), Countdown starts
```

If anything throws at any step (a validation error, a 409, a DB error), the transaction helper **rolls back**, Express 5 catches the rejected promise and passes it to `errorHandler`, and the browser gets a clean JSON error like `{ "error": "Some seats are no longer available", "unavailable": [102] }`.

## 1.6 Complete endpoint map

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Server + DB liveness (`SELECT NOW()`) |
| GET | `/api/movies` | none | List all movies |
| GET | `/api/movies/:id` | none | One movie |
| GET | `/api/cinemas` | none | All cinemas; `?city=`; `?movie_id=` (cinemas showing it, with `show_count`); both combined |
| GET | `/api/cinemas/:id` | none | One cinema |
| GET | `/api/cinemas/:id/screens` | none | Screens of a cinema (used by admin add-show form) |
| GET | `/api/shows` | none | Upcoming shows; `?movie_id=`, `?city=` |
| GET | `/api/shows/:id` | none | One show with movie, cinema, `has_started` |
| GET | `/api/seatmap/:showId` | none | Every seat for the show with status and price |
| POST | `/api/auth/register` | rate limited | Create account → JWT |
| POST | `/api/auth/login` | rate limited | Check password → JWT |
| GET | `/api/auth/me` | JWT | Who am I (decoded token) |
| GET | `/api/bookings/mine` | JWT | My bookings (paginated) |
| POST | `/api/bookings/lock` | JWT | Hold seats for 5 min |
| DELETE | `/api/bookings/lock` | JWT | Release my held seats |
| POST | `/api/bookings/confirm` | JWT | Create pending booking, 10-min pay window |
| POST | `/api/payments/pay` | JWT | Simulated payment (`simulate: success/failure`) |
| POST | `/api/admin/movies` | JWT + admin | Create movie |
| PUT | `/api/admin/movies/:id` | JWT + admin | Replace movie fields |
| DELETE | `/api/admin/movies/:id` | JWT + admin | Delete movie (refused if it has shows) |
| POST | `/api/admin/shows` | JWT + admin | Create show + generate its seat rows |
| DELETE | `/api/admin/shows/:id` | JWT + admin | Delete show (refused if booked/held) |
| GET | `/api/admin/bookings` | JWT + admin | Filterable, paginated booking list |
| GET | `/api/admin/reports/revenue` | JWT + admin | Revenue per movie |
| GET | `/api/admin/reports/shows` | JWT + admin | Occupancy per show |

## 1.7 Startup sequence (`server.js`)

```js
async function start() {
  if (!process.env.JWT_SECRET) {          // 1. fail fast on missing secret
    console.error("❌ JWT_SECRET is not set");
    process.exit(-1);
  }
  try {
    await checkConnection();             // 2. fail fast if DB unreachable
  } catch (err) { … process.exit(-1); }

  app.listen(PORT, () => {               // 3. only now accept traffic
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    startExpirySweeper();                // 4. start background job
  });
}
```

::: say
"The server **fails fast**. If the JWT secret is missing or the database is unreachable, it exits at startup instead of starting and then failing on every request. A missing secret is especially dangerous: `jwt.sign` with an undefined secret would throw on every login, or with a weak default you'd be issuing forgeable tokens."
:::

## 1.8 Health check

`GET /health` runs `SELECT NOW()`. If it works the response is `{status:"ok", db_time}`; otherwise 500. Load balancers, Docker, Kubernetes and uptime monitors call an endpoint like this to decide whether the instance is healthy. It checks **liveness** (the process answers) and **readiness** (its dependency, the DB, answers) in one go. In a larger system you'd separate the two: liveness shouldn't depend on the DB, otherwise a DB blip makes the orchestrator restart every app instance.
