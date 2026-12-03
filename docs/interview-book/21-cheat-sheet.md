# 21. Cheat sheet and glossary

## 21.1 One-page cheat sheet (read this in the morning)

**Pitch keywords**: Express 5 · MySQL 8 InnoDB · layered (routes → controllers → queries) · JWT + bcrypt · RBAC + ownership · validation + central errors · rate limiting · **transactions, `FOR UPDATE`, READ COMMITTED, lock ordering, `SKIP LOCKED`, UNIQUE(show_seat_id)** · lazy + eager expiry · race tests · React SPA.

**Booking flow**: lock (5 min, `FOR UPDATE`) → confirm (pending booking, price snapshot, 10-min window) → pay (booking `FOR UPDATE`; success → booked/confirmed · failure → 402 · expired → 410).

**Three layers against double booking**: row locks → state checks inside the lock → UNIQUE constraint.

**Why READ COMMITTED**: fresh reads after lock waits; no gap locks, so fewer deadlocks; phantoms irrelevant (locking existing rows by id).

**Deadlock prevention**: `ORDER BY show_seat_id … FOR UPDATE`; bookings always before show_seats; short transactions. Missing: retry on 1213.

**Auth**: bcrypt cost 10, salt in hash, 72-byte cap, dummy-hash timing fix · JWT HS256 {userId, email, role}, 1 h · Bearer header · `requireAuth` → `req.user`.

**Authz**: `router.use(requireAuth, requireAdmin)` · 401 vs 403 · identity only from the token · `booking.user_id !== uid` → 403 (IDOR).

**Status codes**: 200 · 201 · 400 · 401 · 402 · 403 · 404 · 409 · 410 · 429 · 500.

**Overflow and limits**: INT_MAX 2,147,483,647 · safe integer 2^53 − 1 · DECIMAL(8,2) max 999,999.99 · paise arithmetic · 100 KB body · 10 seats · page caps 100/200 · 10 login fails / 15 min · pool 10 · NULLIF.

**Expiry**: lazy (`locked_until > NOW(3)` on every decision) + sweeper every 60 s with `SKIP LOCKED`, `unref()`.

**Admin**: app-level RESTRICT (`DELETE … WHERE NOT EXISTS`) · show overlap `s1 < e2 AND e1 > s2` with the screen `FOR UPDATE` and the movie `FOR SHARE` · `INSERT … SELECT` seat generation · delete show locks its seats first.

**Frontend link**: `api()` wrapper (Bearer, `res.ok`, `err.status`) · CORS whitelist + preflight · Vite proxy in dev · AuthContext + `/auth/me` bootstrap · RequireAuth is UX only · seat map reloaded after every action.

**Top weaknesses**: no deadlock retry · token in localStorage with no revocation · role in token · no trust proxy / in-memory rate store · movie FK CASCADE · `lower(email)` kills the index · seat map shows raw status · no automated test suite.

## 21.2 Glossary

| Term | Meaning |
|---|---|
| **ACID** | Atomicity, Consistency, Isolation, Durability: transaction guarantees |
| **Atomicity** | All statements in a transaction happen, or none do |
| **B+ tree** | The sorted tree structure InnoDB uses for indexes |
| **Bearer token** | A token that grants access to whoever presents it; sent as `Authorization: Bearer …` |
| **bcrypt** | Slow, salted, adaptive password-hashing function |
| **Check-then-act race** | Checking a condition, then acting on it, while another request changes it in between |
| **Clustered index** | InnoDB stores rows in primary-key order inside the PK index |
| **Connection pool** | A reusable set of open DB connections |
| **CORS** | Browser mechanism letting servers allow cross-origin reads |
| **CSRF** | Tricking a browser into sending authenticated requests (a cookie-based risk) |
| **CTE** | `WITH name AS (…)`: a named subquery |
| **Deadlock** | Two transactions waiting on each other's locks |
| **Defence in depth** | Multiple independent safeguards (app checks + DB constraints) |
| **Denormalisation** | Deliberately storing derived or duplicated data (e.g. price snapshots) |
| **Event loop** | Node's single-threaded scheduler for async callbacks |
| **Exclusive (X) lock** | Blocks other locks on the row; taken by `FOR UPDATE`, UPDATE, DELETE |
| **Fail closed** | On doubt, deny access |
| **Fail fast** | Exit or error immediately on a bad state (missing secret, DB down at startup) |
| **Foreign key** | Column that must match a key in another table |
| **Gap lock / next-key lock** | InnoDB locks on index ranges (REPEATABLE READ) to prevent phantoms |
| **HMAC** | Keyed hash used to sign JWTs (HS256) |
| **Horizontal scaling** | Adding more server instances |
| **IDOR** | Accessing others' objects by changing ids, due to missing ownership checks |
| **Idempotent** | Repeating the request yields the same state |
| **Idempotency key** | Client-supplied key so the server can de-duplicate retries |
| **Isolation level** | How much concurrent transactions see of each other |
| **JWT** | Signed JSON token: header.payload.signature |
| **Keyset pagination** | Paginating with `WHERE (sort_key) < last_seen` instead of OFFSET |
| **Lazy expiry** | Treating expired data as expired at read time, without a cleanup job |
| **Leftmost-prefix rule** | A composite index (a, b) can serve queries on a alone |
| **Middleware** | `(req, res, next)` function in the Express pipeline |
| **MVCC** | Multi-version concurrency control: readers see snapshots, writers don't block them |
| **N+1 problem** | One query for a list plus one per item |
| **Optimistic locking** | Detect conflicts at write time (version / conditional update) |
| **Outbox pattern** | Write events to a table in the same transaction; publish them asynchronously |
| **Parameterised query** | SQL with `?` placeholders; values are sent or escaped separately |
| **Pessimistic locking** | Lock rows before working on them (`FOR UPDATE`) |
| **Phantom read** | New rows appear in a repeated range query |
| **Preflight** | OPTIONS request the browser sends before a non-simple CORS request |
| **Race condition** | Result depends on the timing of concurrent operations |
| **Rainbow table** | Precomputed hash → password lookup; defeated by salts |
| **Rate limiting** | Capping requests per client per time window |
| **RBAC** | Role-based access control |
| **Read replica** | A read-only copy of the DB for scaling reads |
| **REST** | Resource-oriented HTTP API style |
| **Salt** | Random per-password value mixed into the hash |
| **Shared (S) lock** | Allows other readers' S locks, blocks writers; `FOR SHARE` |
| **Sharding** | Splitting data across databases by a key |
| **SKIP LOCKED** | Locking read that skips rows already locked by others |
| **SQL injection** | Input that changes the structure of a SQL query |
| **Stateless** | No per-client server memory between requests |
| **Sweeper** | Background job cleaning expired holds and bookings |
| **Timing attack** | Inferring secrets from response-time differences |
| **TLS** | Encryption layer of HTTPS |
| **Transaction** | Group of statements committed or rolled back together |
| **User enumeration** | Discovering which accounts exist |
| **XSS** | Injecting script into a page; can steal localStorage tokens |
