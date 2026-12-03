# 1. The project and the big picture

::: lead
Read this chapter first. If you only have 20 minutes, read this chapter, Chapter 7 (Concurrency) and the Q&A at the end.
:::

## 1.1 The pitch (say it out loud twice)

::: say
"I built a movie ticket booking backend in **Node.js, Express 5 and MySQL 8**. The core problem in any booking system is **double booking**: two people clicking the same seat at the same moment. I solved it in the database.

Booking has three steps. **Lock**: inside a transaction I take row locks on the seats with `SELECT … FOR UPDATE`, check they're free, and hold them for 5 minutes. **Confirm**: this creates a pending booking with a price snapshot and gives a 10-minute payment window. **Pay**: success marks the seats booked; failure or expiry cancels the booking and frees them.

Expired holds count as free the moment they expire, because every check compares `locked_until > NOW()`. A background sweeper cleans them up every minute using `SKIP LOCKED`, so it never blocks users. A `UNIQUE` constraint guarantees one seat can only ever be in one booking.

Around that there's JWT auth with bcrypt (including a timing-attack fix), role-based admin access, central validation and error handling, rate limiting, admin CRUD with overlap checks, and a React frontend."
:::

::: say
**30-second version:** "It's a booking API in Express and MySQL. The interesting part is concurrency: row-level `SELECT FOR UPDATE` inside transactions, timestamp-based expiry, a `SKIP LOCKED` sweeper, and a unique constraint so no seat is ever sold twice. Plus JWT auth, admin roles, validation, rate limiting and a React frontend."
:::

## 1.2 Numbers to memorise

| Thing | Value |
|---|---|
| Seat hold after lock | 5 minutes |
| Payment window after confirm | 10 minutes |
| Max seats per request | 10 |
| Booking closes before show | 30 minutes |
| Sweeper runs every | 60 seconds |
| bcrypt cost | 10 (2^10 rounds), password 8 chars to 72 bytes |
| JWT lifetime | 1 hour, HS256 |
| Rate limits | login 10 failed / 15 min / IP · register 10 / hour / IP |
| DB pool | 10 connections |
| Isolation level | READ COMMITTED |
| Tables | 11 |
| JSON body limit | 100 KB |

## 1.3 Architecture

```text
Browser: React 19 SPA (Vite) ── fetch('/api/...') + Authorization: Bearer <jwt>
                │ HTTPS + JSON
                ▼
Node.js / Express 5 (server.js)
   cors() → express.json() → routers → [requireAuth, requireAdmin, rate limiters]
        → controllers (HTTP only) → queries (validation + SQL + transactions)
        → notFound → errorHandler
   background: expiry sweeper (setInterval, 60 s)
                │ mysql2 connection pool (10)
                ▼
MySQL 8 / InnoDB
   cinemas → screens → seats ← seat_types
   movies → shows → show_seats ← booking_seats → bookings → users ; payments → bookings
```

**Tech choices in one line each:**

- **Node.js**: the API is I/O-bound (waiting on the DB), which suits a single-threaded, non-blocking event loop.
- **Express 5**: minimal and middleware-based. Rejected promises in async handlers go straight to the error handler, so controllers don't need `try/catch`.
- **MySQL InnoDB**: ACID transactions, row-level locks, foreign keys and unique constraints, all needed for booking.
- **mysql2/promise**: async/await, connection pool, `?` placeholders.
- **bcrypt, jsonwebtoken, express-rate-limit, cors, dotenv**: passwords, stateless auth, brute-force protection, cross-origin access, config.

## 1.4 Layered structure

| Layer | Folder | Job |
|---|---|---|
| Routes | `src/routes/` | URL + method → middleware → controller |
| Middleware | `src/middleware/` | auth, admin check, rate limits, errors |
| Controllers | `src/controllers/` | read `req`, call a query function, pick the status code, send JSON |
| Queries | `src/queries/` | validate input, run SQL, enforce business rules |
| Utils | `src/utils/` | `jwt`, `withTransaction`, `validate`, `httpError`, sweeper |

::: say
"Routes only wire URLs, controllers only deal with HTTP, and query modules hold the SQL and rules. The query layer doesn't depend on Express, so the background sweeper and tests can reuse it. In a bigger app I'd add a separate service layer for business rules."
:::

## 1.5 Endpoint map

| Area | Endpoints | Auth |
|---|---|---|
| Health | `GET /health` (runs `SELECT NOW()`) | none |
| Catalogue | `GET /api/movies`, `/movies/:id`, `/cinemas?city=&movie_id=`, `/cinemas/:id/screens`, `/shows?movie_id=&city=`, `/shows/:id`, `/seatmap/:showId` | none |
| Auth | `POST /api/auth/register`, `POST /auth/login`, `GET /auth/me` | rate limited / JWT |
| Booking | `GET /bookings/mine`, `POST /bookings/lock`, `DELETE /bookings/lock`, `POST /bookings/confirm`, `POST /payments/pay` | JWT |
| Admin | `POST/PUT/DELETE /admin/movies`, `POST/DELETE /admin/shows`, `GET /admin/bookings`, `/admin/reports/revenue`, `/admin/reports/shows` | JWT + admin |

**Startup fails fast**: `server.js` exits if `JWT_SECRET` is missing or the DB is unreachable, and only then calls `listen()` and starts the sweeper.
