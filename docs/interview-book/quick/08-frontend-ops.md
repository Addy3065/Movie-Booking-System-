# 10. How the frontend connects

## 10.1 The request path

```text
React page → useFetch('/seatmap/7') or api('/bookings/lock', {method, body})
  → fetch(BASE + '/api' + path)  with JSON body and Authorization: Bearer <token from localStorage>
  → dev: Vite proxy forwards /api to :3000   ·   prod: same origin or VITE_API_URL + CORS
  → Express → JSON
  → api(): res.ok ? data : throw Error(data.error) with err.status and err.data
  → component state → re-render
```

## 10.2 One API wrapper (`client/src/api.js`)

- Attaches the token to every request in one place.
- `fetch` does **not** reject on 4xx/5xx, so the wrapper checks `res.ok` and throws, letting components use `try/catch`.
- The server's consistent `{ error }` shape gives the message; `err.data.unavailable` carries the taken seat ids; `err.status` lets the pay screen tell 402/410 (booking gone) from a network error (retry).

## 10.3 CORS

The browser's **Same-Origin Policy** blocks JS on `localhost:5173` from reading responses from `localhost:3000` (different port, different origin). The server opts in with `Access-Control-Allow-Origin`. Requests with `Authorization` or JSON bodies trigger an **OPTIONS preflight** first, which is why `Authorization` is in `allowedHeaders`.

::: say
"CORS is enforced by the browser, not the server. The server whitelists allowed origins from an env variable instead of `*`. It isn't API security: curl ignores it. It stops other websites reading responses in a user's browser. In development the Vite proxy makes everything same-origin, so there's no CORS at all."
:::

## 10.4 Auth state in React

- **AuthContext** provides `user`, `login`, `register`, `logout` to every component.
- On page load, a stored token is checked with `GET /auth/me`; a 401 clears it. A `ready` flag stops logged-in users being bounced to `/login` on refresh.
- `RequireAuth` redirects to `/login` and back. **It is UX only**; the API enforces the rules.
- Logout clears localStorage (client-side only).

## 10.5 The booking page

The page mirrors the server flow: `select → held → pending → done`. After **every** action and every error the seat map is reloaded, so the UI converges to the server's truth. The 10-seat cap and the countdown are just early feedback; the server decides. (The countdown uses the user's clock, so clock skew can make it slightly off; the server is still right because it uses `NOW(3)`.)

# 11. Testing, deployment, scaling and security

## 11.1 Testing

- **What exists**: race scripts (`tests/race.js`, `tests/race-pay.js`) that fire concurrent requests with `Promise.all` and assert exactly one winner.
- **What I'd add**: unit tests for validators (Jest), integration tests per endpoint (Supertest against a real MySQL container), run in CI (GitHub Actions). Split `app.js` from `server.js` so tests can import the app without listening.
- **Time-based logic**: shorten the windows via config, or set `locked_until` in the past directly in the test DB.

## 11.2 Deployment

Production topology: **reverse proxy** (Caddy/Nginx, terminates TLS) → Node instances (PM2 or containers) → MySQL. Built React files are static. Add: graceful shutdown on SIGTERM (`server.close()`, stop sweeper, `pool.end()`), structured logs, `/health` for the load balancer, and monitoring (error rate, latency, lock waits).

## 11.3 Scaling

- **Ready**: the API is **stateless** (JWT), and all coordination (locks, clock, constraints) is in the DB, so N instances behind a load balancer stay correct. The sweeper is multi-instance safe.
- **First bottlenecks and fixes**: in-memory rate limiter → Redis store; hot seat-map reads → short cache or WebSockets/SSE push; catalogue → HTTP caching / CDN; single DB → **read replicas** for catalogue and reports; blockbuster on-sales → waiting room + Redis holds; huge data → **shard by show/region**.
- **Caching rule**: cache the catalogue freely, the seat map briefly (display only), and **never** the lock/confirm/pay decision.
- **Real payments**: create an order with the gateway, verify its **signed webhook** on the server, make the handler **idempotent**, and never trust the client's "success".

## 11.4 Security checklist

| Threat | Defence in Marquee |
|---|---|
| SQL injection | `?` placeholders everywhere |
| Password theft | bcrypt with salt, cost 10 |
| Brute force | login rate limit (10 failures / 15 min) |
| User enumeration | dummy-hash timing fix |
| Token forgery | HMAC signature, secret required at startup |
| IDOR | ownership checks from `req.user.id` |
| Info leaks | generic 500, whitelisted error fields |
| Big payloads | 100 KB body, length caps |
| XSS | React escapes output (token in localStorage is still a risk) |
| CSRF | not applicable to Bearer headers (would matter with cookies) |
| Missing | `helmet()` headers, `trust proxy`, pinned JWT algorithm, HTTPS-only |
