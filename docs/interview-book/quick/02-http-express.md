# 2. HTTP, REST and Express

## 2.1 REST and HTTP methods

REST means **resources as URLs** (`/movies/5`), **HTTP methods as verbs**, JSON representations and **stateless** requests (each request carries its own auth).

| Method | Use | Idempotent? | In Marquee |
|---|---|---|---|
| GET | read | yes | catalogue, reports |
| POST | create / action | **no** | register, login, lock, confirm, pay, create movie/show |
| PUT | replace whole resource | yes | update movie |
| DELETE | remove | yes | delete movie/show, release seats |

::: def
**Idempotent**: doing it once or ten times leaves the same server state. Marquee protects its non-idempotent POSTs with state checks and row locks: a second `confirm` finds the seats already booked (409); a double `pay` waits on the booking row lock, then sees `confirmed` (409). The industry extra is an **Idempotency-Key** header (Stripe-style).
:::

## 2.2 Status codes you must justify

| Code | When |
|---|---|
| 200 / 201 | OK / created (user, movie, show, pending booking) |
| 400 | validation failed, malformed JSON |
| 401 | no token, bad or expired token, wrong password |
| 402 | simulated payment failed, so the booking is cancelled |
| 403 | logged in but not allowed (non-admin, someone else's booking) |
| 404 | route or resource not found, seat not in this show |
| 409 | conflict with current state: seat taken, email exists, show overlap, movie has shows, already paid |
| 410 | payment window expired |
| 429 | rate limit hit |
| 500 | anything unexpected; details logged, never sent |

::: say
"**401** means 'I don't know who you are', so log in. **403** means 'I know who you are, and you're not allowed'. **400** means the request is invalid and will always fail; **409** means it's valid but conflicts with the current state, like a seat someone just took."
:::

## 2.3 Express middleware

Middleware is a function `(req, res, next)` in a pipeline. It can end the request (`res.json`) or pass it on (`next()`). Order matters:

```js
app.use(cors({ origin: allowedOrigins, allowedHeaders: ["Content-Type", "Authorization"] }));
app.use(express.json());                 // parses body, 100 KB limit
app.use("/api/bookings", bookingsRouter); // router.post("/lock", requireAuth, lockSeatsHandler)
app.use("/api/admin", adminRouter);       // router.use(requireAuth, requireAdmin)
app.use(notFound);                        // JSON 404, not Express's HTML page
app.use(errorHandler);                    // 4 args = error middleware
```

## 2.4 Central error handling

Code anywhere throws `httpError(409, "Some seats are no longer available", { unavailable })`. Express 5 forwards rejected promises to one handler:

```js
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Malformed JSON body" });
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message, ...whitelistedExtras });
  const db = DB_ERRORS[err.code];        // ER_DUP_ENTRY → 409, ER_DATA_TOO_LONG → 400, ER_ROW_IS_REFERENCED_2 → 409
  if (db) return res.status(db[0]).json({ error: db[1] });
  console.error(err);
  return res.status(500).json({ error: "Internal server error" });
}
```

::: say
"Errors are handled in one place. My own 4xx messages are shown, known MySQL error codes become proper HTTP codes, and anything unexpected is logged on the server and returned as a generic 500, so SQL or stack traces never leak. Extra fields are whitelisted, so a MySQL error's `sql` property can't leak."
:::

## 2.5 Node's event loop

Node runs JavaScript on **one thread**. When code `await`s a DB query, the thread is free to handle other requests until the result comes back. That's why one process handles many concurrent requests, as long as nothing blocks the CPU (bcrypt runs in libuv's thread pool for that reason). Important for concurrency: **every `await` is a point where another request can run**, so "Node is single-threaded" does not prevent race conditions.

## 2.6 Configuration

Secrets and settings live in `.env` (loaded by dotenv): `DB_*`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `CORS_ORIGIN`, `PORT`. They are never committed, and they differ per environment (12-factor app).
