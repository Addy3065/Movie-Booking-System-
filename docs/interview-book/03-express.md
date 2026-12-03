# 3. Express internals: middleware, routing, errors

::: lead
Express is a pipeline of functions. If you can explain the pipeline (what runs, in what order, and how errors jump to the end), you can answer almost any Express question.
:::

## 3.1 Middleware: the core idea

A middleware is a function `(req, res, next)`. It can:

1. read or modify `req` / `res` (e.g. add `req.user`),
2. **end the request** by sending a response (`res.status(401).json(…)`), or
3. call `next()` to pass control to the next function, or `next(err)` to jump straight to the error handler.

Express runs middleware **in the order it was registered**. The order in `server.js`:

```js
app.use(cors({ origin: allowedOrigins, allowedHeaders: ["Content-Type","Authorization"] })); // 1
app.use(express.json());                                                                      // 2
app.get("/health", …);                                                                        // 3
app.use("/api/movies", movieRoutes);                                                          // 4 … routers
…
app.use("/api/admin", adminRoutes);
app.use(notFound);                                                                            // 5
app.use(errorHandler);                                                                        // 6
```

```text
request ─► cors ─► express.json ─► router match? ─► route middleware ─► controller ─► response
                                        │ no match                         │ throw / reject
                                        ▼                                  ▼
                                    notFound (404)  ─────────────►   errorHandler (4 args)
```

**Why this order matters:**

- `cors` is first so that even error responses carry CORS headers. Otherwise the browser hides the real error from the frontend and shows an opaque "CORS error".
- `express.json()` must run before routes, or `req.body` would be `undefined`.
- `notFound` sits after all routers: it only runs if nothing matched.
- `errorHandler` is last and has **four parameters** `(err, req, res, next)`. Express recognises error-handling middleware by its arity (number of declared parameters). If you wrote it with three parameters it would be treated as a normal middleware and never receive errors.

## 3.2 Routers and route-level middleware

`express.Router()` is a mini-app mounted at a prefix. In `src/routes/bookings.js`:

```js
router.get("/mine",    requireAuth, listMyBookingsHandler);
router.post("/lock",   requireAuth, lockSeatsHandler);
router.post("/confirm",requireAuth, confirmBookingHandler);
router.delete("/lock", requireAuth, releaseSeatsHandler);
```

Mounted with `app.use("/api/bookings", …)`, so `POST /api/bookings/lock` runs `requireAuth` and then `lockSeatsHandler`. Notice that the same path `/lock` maps to different handlers for POST and DELETE.

In `src/routes/admin.js`, middleware is applied to **every** route in the router at once:

```js
router.use(requireAuth, requireAdmin);   // guards everything below
router.post("/movies", createMovieHandler);
…
```

::: say
"For the admin router I used `router.use(requireAuth, requireAdmin)` once, at the top, instead of repeating the guards on each route. That's safer: when someone adds a new admin route later, it's protected by default. You can't forget the check."
:::

In `src/routes/auth.js`, middleware differs per route: `register` gets `registerLimiter`, `login` gets `loginLimiter`, and `/me` gets `requireAuth`.

### Route ordering gotcha

In `cinemaRoutes.js`, `/:id` and `/:id/screens` coexist without trouble because their segment counts differ. But if you ever added `router.get("/search", …)` **after** `router.get("/:id", …)`, then `/search` would match `/:id` with `id = "search"`. Register specific paths before parameterised ones. (Here `parsePositiveInt("search")` would return a 400, so the bug would at least be loud.)

## 3.3 `express.json()` and body parsing

- Reads the raw request stream, and **only if** `Content-Type` is `application/json` parses it into `req.body`.
- Default size limit: **100 KB**. Larger bodies get `413 Payload Too Large`. This protects memory (Chapter 9).
- Malformed JSON throws an error with `err.type === "entity.parse.failed"`. The error handler turns it into `400 "Malformed JSON body"` rather than a 500.
- If there's no body, `req.body` is `undefined` in Express 5. That's why controllers write `req.body || {}` before destructuring: `const { showId } = undefined` would crash with a TypeError.

## 3.4 Express 5: async errors are caught for you

This is the key Express 5 feature this project relies on. Look at a controller:

```js
async function showMovie(req, res) {
  const id = parsePositiveInt(req.params.id, "id");   // may throw httpError(400)
  const movie = await getMovieById(id);                // may reject (DB down)
  if (!movie) throw httpError(404, "Movie not found");
  res.json(movie);
}
```

There's no `try/catch` and no `next(err)`. In **Express 4**, a thrown error inside an `async` function becomes a rejected promise that Express ignores. The request hangs forever, and Node logs an "unhandled promise rejection". In **Express 5**, the router sees the returned promise, and if it rejects, calls `next(err)` automatically.

::: say
"I'm on Express 5, which forwards rejected promises from async handlers to the error middleware. So my controllers just `throw httpError(404, …)` and the central error handler formats the response. In Express 4 I'd have needed a wrapper like `asyncHandler(fn)` that does `fn(req,res,next).catch(next)`, or the `express-async-errors` package."
:::

## 3.5 Throwing HTTP errors: `httpError`

`src/utils/httpError.js`:

```js
function httpError(status, message, extra) {
  const err = new Error(message);
  err.status = status;
  if (extra) Object.assign(err, extra);   // e.g. { unavailable: [101] }
  return err;
}
```

Anywhere in the code (validation, query layer, controller) you can write `throw httpError(409, "Seat taken", { unavailable: [101] })`. Because the query layer runs inside `withTransaction`, the throw also triggers a **ROLLBACK** before the error reaches Express. Business-rule failures therefore undo any partial writes automatically.

## 3.6 The central error handler

`src/middleware/errorHandler.js` decides what the client sees for *every* error:

```js
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);                       // (a)

  if (err.type === "entity.parse.failed")                      // (b)
    return res.status(400).json({ error: "Malformed JSON body" });

  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {   // (c)
    const body = { error: err.message };
    for (const field of EXTRA_FIELDS) if (err[field]) body[field] = err[field];
    return res.status(err.status).json(body);
  }

  const dbError = typeof err.code === "string" ? DB_ERRORS[err.code] : undefined; // (d)
  if (dbError) return res.status(dbError[0]).json({ error: dbError[1] });

  console.error(err);                                          // (e)
  return res.status(500).json({ error: "Internal server error" });
}
```

| Step | What it handles | Why |
|---|---|---|
| (a) | Response already started | You can't send a second response. Delegate to Express's default handler, which closes the connection. |
| (b) | Bad JSON from client | It's the client's fault, so 400, not 500. |
| (c) | Our own `httpError`s (4xx) | Safe to show the message: we wrote it. Copy only **whitelisted** extra fields (`unavailable`, `conflictingShows`). |
| (d) | Known MySQL error codes | e.g. `ER_DUP_ENTRY` → 409 "Record already exists", `ER_ROW_IS_REFERENCED_2` → 409, `ER_DATA_TOO_LONG` → 400. These act as a safety net if validation missed something. |
| (e) | Everything else | Log full details on the server, but send only a generic message to the client. |

::: say
"Error handling is centralised. Code throws errors carrying a status. The handler shows 4xx messages, which are written by me and safe, maps known MySQL error codes to proper HTTP statuses, and for anything unexpected logs the stack trace server-side while returning a generic 500. That way I never leak SQL, table names or stack traces to the client, which would help an attacker."
:::

::: gotcha
Why only whitelist `EXTRA_FIELDS`? If the handler copied *all* properties of the error object, a MySQL error's `sql` and `sqlMessage` properties could leak the query text. Whitelisting is the secure default.
:::

## 3.7 The 404 handler

```js
function notFound(req, res) { res.status(404).json({ error: "Route not found" }); }
```

Without it, Express's default 404 is an HTML page ("Cannot GET /x"), which breaks a JSON client that calls `res.json()` on it. Returning JSON for everything keeps the API contract consistent.

## 3.8 Configuration with environment variables

`require("dotenv").config()` loads `.env` into `process.env`. Settings in `.env.example`:

| Variable | Used for |
|---|---|
| `DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME` | connection pool |
| `PORT` | HTTP port (default 3000) |
| `JWT_SECRET` | HMAC key for signing tokens (**required**; server refuses to start without it) |
| `JWT_EXPIRES_IN` | token lifetime, default `1h` |
| `CORS_ORIGIN` | comma-separated allowed origins |
| `LOGIN_RATE_LIMIT_MAX`, `REGISTER_RATE_LIMIT_MAX` | rate limits |
| `SWEEP_INTERVAL_MS` | sweeper frequency |

This follows the **Twelve-Factor App** rule "store config in the environment": the same code runs in dev, test and production with different `.env` files, and **secrets never go into git** (`.env` is in `.gitignore`; only `.env.example` with placeholder values is committed).

## 3.9 Node's event loop: why one thread is enough

Node runs your JavaScript on **one thread**, with an **event loop**. When a handler does `await pool.query(…)`, the query is sent to MySQL and the thread is **free** to handle other requests while waiting. When the result arrives, the callback is queued and resumes. So one Node process can serve thousands of concurrent requests that mostly wait on I/O.

Two consequences in this project:

- **CPU-heavy work blocks everyone.** bcrypt is CPU-heavy, so the `bcrypt` package runs hashing on libuv's **thread pool** (4 threads by default) when you use the async `bcrypt.hash` / `bcrypt.compare`, not on the main thread. The one synchronous call, `bcrypt.hashSync` for `DUMMY_HASH`, runs **once at startup**, so that's fine.
- **"Single-threaded" doesn't mean "no race conditions".** Two requests can interleave at every `await`. Request A checks a seat is free, awaits, request B checks the same seat, then both write. That's why concurrency must be solved in the **database** with transactions and locks, not with JavaScript variables (Chapter 10).
