# 16. Deployment, operations and scaling

::: lead
"How would you deploy this?" and "What happens with 100× the traffic?" are standard follow-ups. Answer in layers: what exists now, what breaks first, and what you'd change.
:::

## 16.1 Running it

```bash
# database
mysql -u root -p -e "CREATE DATABASE movie_booking"
mysql -u root -p movie_booking < db/schema.sql
mysql -u root -p movie_booking < db/seed.sql

# backend
cp .env.example .env        # fill DB_*, JWT_SECRET (long random), CORS_ORIGIN
npm install
npm run dev                 # nodemon: restarts on file changes
npm start                   # production: node server.js

# frontend
cd client && npm install
npm run dev                 # Vite on :5173, proxies /api → :3000
npm run build               # static files in client/dist
```

## 16.2 Production topology

```text
            Internet (HTTPS)
                  │
          ┌───────▼────────┐  TLS termination, HTTP/2, gzip,
          │ Reverse proxy  │  static files (client/dist),
          │ (Caddy / Nginx)│  /api/* → Node
          └───────┬────────┘
                  │ HTTP (localhost / private network)
        ┌─────────┴──────────┐
   ┌────▼────┐          ┌────▼────┐     process manager restarts on crash
   │ Node #1 │   …      │ Node #N │     (systemd, PM2, Docker, Kubernetes)
   └────┬────┘          └────┬────┘
        └─────────┬──────────┘
            ┌─────▼──────┐   automated backups, point-in-time recovery
            │  MySQL 8   │   (later: read replicas)
            └────────────┘
```

**Checklist when deploying:**

- `JWT_SECRET`: 32+ random bytes (`openssl rand -hex 32`), from a secret manager or env, never committed.
- HTTPS everywhere; the proxy terminates TLS.
- `app.set("trust proxy", 1)` so `req.ip` and rate limits use the real client IP (Chapter 9.5).
- `CORS_ORIGIN` set to the real frontend domain.
- DB user with least privilege.
- `NODE_ENV=production`.
- A process manager to restart on crash, plus a **graceful shutdown** handler.
- Security headers (`helmet` middleware: HSTS, `X-Content-Type-Options`, and so on).
- Logging and monitoring (16.4).

## 16.3 Graceful shutdown (an improvement to describe)

```js
process.on("SIGTERM", async () => {
  server.close();                 // stop accepting new connections, finish in-flight requests
  clearInterval(sweeperTimer);
  await pool.end();               // close DB connections cleanly
  process.exit(0);
});
```

Deploys and autoscalers send SIGTERM. Without a handler, in-flight requests are cut off. That's safe here, since uncommitted transactions roll back, but users see errors.

## 16.4 Observability

| Pillar | Now | Production |
|---|---|---|
| **Logs** | `console.log/error` | Structured JSON logs (pino), with a **request id** per request, the user id, route, status and latency |
| **Metrics** | none | Request rate, error rate, p95 latency, pool usage, lock waits, deadlocks (Prometheus/Grafana) |
| **Tracing** | none | OpenTelemetry spans across HTTP → DB |
| **Health** | `GET /health` | Separate liveness and readiness probes |
| **Alerts** | none | Error rate, latency, DB down, sweeper failures |

## 16.5 Scaling: what's already ready

- **Stateless API**: JWTs mean no server-side session, so you can run N Node instances behind a load balancer with no sticky sessions.
- **All coordination lives in the DB** (row locks, DB clock), so correctness holds with many instances.
- **The sweeper is multi-instance safe** thanks to `SKIP LOCKED`.
- Node can use all CPU cores with the cluster module or multiple processes/containers.

## 16.6 Scaling: what breaks first, and the fix

| Bottleneck | Symptom | Fix |
|---|---|---|
| Rate limiter memory store | Limits multiply per instance; reset on restart | Redis store |
| Seat-map reads for a hot show | Many identical heavy reads | Cache in Redis for 1–2 s, or push updates via **WebSockets/SSE** instead of polling |
| Catalogue reads (movies, cinemas) | Repeated identical queries | HTTP caching (`Cache-Control`, ETag), CDN, Redis cache |
| Single MySQL primary | CPU or IO saturated | **Read replicas** for catalogue and reports (writes and locking reads stay on the primary); report queries on a replica or warehouse |
| Hot-row contention (blockbuster opening night) | Lock waits on popular seats | Shorter transactions; virtual waiting room; seat holds in Redis (`SET NX PX`); queue-based booking |
| Connection limits | Too many instances × pool size > `max_connections` | Size pools per instance; a connection proxy (ProxySQL) |
| Pagination with large OFFSET | Slow admin listing | Keyset pagination |
| Reports on the OLTP database | Heavy aggregates slow bookings | Pre-aggregated tables, replicas, analytics DB |
| Very large data | Tables too big for one server | **Sharding** by show/cinema/region (booking flows touch one show, so they shard cleanly) |

::: say
"The API is stateless, so it scales horizontally behind a load balancer, and because all coordination is in the database (row locks, the DB clock, a unique constraint) correctness holds with any number of instances. The first things I'd change for scale: move rate-limit counters to Redis, cache catalogue and seat-map reads, push seat updates over WebSockets instead of polling, send reads to replicas, and for big on-sales add a waiting-room queue and Redis-based seat holds."
:::

## 16.7 Caching: where it's safe and where it isn't

- **Safe to cache**: the movie list, cinema list and show list. They change rarely; invalidate on admin writes or use a short TTL.
- **Careful**: the seat map. Briefly stale data is acceptable *for display*, because every lock re-checks in the DB under a row lock. The cache can't cause double booking, only a 409 on a seat that looked free.
- **Never cache**: the decision itself (lock, confirm, pay). These must always hit the source of truth inside a transaction.

## 16.8 Real payments (if asked "how would you integrate Razorpay or Stripe?")

1. On confirm, create the booking (pending) and a **payment intent/order** with the gateway; store its id in `payments` with status `pending`.
2. The frontend completes payment with the gateway's SDK. Card data never touches your server (PCI scope).
3. The gateway calls your **webhook** (`POST /api/payments/webhook`). **Verify the signature** (HMAC with the webhook secret), then in a transaction lock the booking, check it's still pending and in its window, and mark payment `success`, seats `booked`, booking `confirmed`.
4. Webhooks can arrive **twice or out of order**, so handle them idempotently: store the gateway event id with a UNIQUE constraint.
5. If payment succeeds *after* the window expired and the seat was resold, issue an automatic **refund** (`payments.status = 'refunded'`, which the schema already supports).
6. Never call the gateway **inside** a DB transaction: a slow network call would hold row locks and a pool connection.
