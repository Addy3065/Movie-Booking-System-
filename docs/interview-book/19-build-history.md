# 19. How the project was built, step by step

::: lead
Interviewers often ask "Walk me through how you built it." Your git history tells a clean story of incremental backend development. Each phase added one capability on top of a working base.
:::

| Phase | Commit message (abridged) | What was added | Concepts to mention |
|---|---|---|---|
| 0 | `chore: initial project structure` | Folders, package.json, Express | Project layout, layering |
| 1 | `Created Schema and added Seed data` | 11 tables, constraints, indexes, demo data | ER modelling, normalisation, FKs, `show_seats` design |
| 2 | `Established Connection between database and server` | mysql2 pool, `checkConnection`, `/health` | Connection pooling, fail-fast startup |
| 3 | (catalogue) | Movies, cinemas, shows, seat map routes/controllers/queries | REST reads, JOINs, path/query params |
| 4 | `Phase 4: JWT authentication` | register, login, `requireAuth` | bcrypt, JWT, middleware, 401 |
| 5 | `feat: seat locking, booking confirm and release with row-level locking` | lock / confirm / release in transactions | Race conditions, `SELECT … FOR UPDATE`, ACID, lock ordering |
| 6 | `Phase 6: mock payments, pay-vs-stale race fix, expiry sweeper, race-pay test` | Payments, sweeper, race tests | State machines, `SKIP LOCKED`, lazy vs eager expiry, concurrency testing |
| 7a | `phase 7a: user role and requireAdmin guard` | `role` column, admin middleware | RBAC, 403 |
| 7b | `Phase 7b: admin movie CRUD` | create, update, delete movie | Validation, guarded delete |
| 7c | `Phase 7c: admin create show with seat generation` | Overlap check, `INSERT … SELECT` | Interval overlap, `FOR UPDATE` on the parent row, `FOR SHARE` |
| 7d | `Phase 7d: admin delete show with booking and lock guards` | Safe show deletion | Locking children before delete |
| 7e | `Phase 7e: admin bookings list and reports` | Admin listing, revenue, occupancy | Aggregation, CTEs, pagination |
| 8 | `feat(phase-8): shared validation, central error handler, auth rate limiting` | `validate.js`, `errorHandler`, rate limits | Defence in depth, DRY, consistent errors, brute-force protection |
| 9 | `added CORS and my booking endpoint` | CORS whitelist, `/bookings/mine` | Cross-origin, ownership filter |
| 10 | `added past bookings rejection and a 30minutes cut off before booking` | `assertShowBookable` | Business rules, DB clock |
| 11 | Frontend | React SPA, auth context, booking UI | API integration |
| 12 | `fixed admin view :frontend` | City filter API + UI, admin UI for movies, shows, reports | Backward-compatible query params |

::: say
"I built it in phases, each one working end to end before the next. Schema first, because everything depends on the data model; then DB connectivity and read-only catalogue endpoints; then auth. Then the hard part, seat locking with transactions, followed by payments, expiry and race tests. Then the admin role and admin features, then a hardening phase: shared validation, a central error handler and rate limiting. Finally the frontend. Doing hardening as its own phase let me remove duplicated checks across controllers and make errors consistent."
:::

## 19.1 The steps of building any backend (general framework)

Use this order if asked how you'd approach a new backend:

1. **Requirements**: users, actions, invariants ("a seat can't be sold twice").
2. **Data model**: entities, relationships, constraints, indexes. Put invariants in the DB.
3. **API design**: resources, endpoints, request/response shapes, status codes, auth per endpoint.
4. **Skeleton**: server, config, DB pool, health check, error handler, logging.
5. **Read endpoints**: easiest to verify, and they exercise the schema.
6. **Authentication**: register/login, password hashing, tokens, middleware.
7. **Core write flows**: transactions, concurrency, state machines.
8. **Authorization**: roles, ownership checks.
9. **Validation and hardening**: input limits, rate limits, security headers, CORS.
10. **Background work**: schedulers, queues.
11. **Testing**: unit, integration, concurrency, load.
12. **Frontend integration**: CORS/proxy, token handling, error contract.
13. **Deployment and operations**: env config, TLS, process management, monitoring, backups.
