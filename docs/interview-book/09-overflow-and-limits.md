# 9. Overflow, limits and abuse protection

::: lead
"Overflow" shows up in backend interviews in several forms: numbers that exceed their type, money that loses precision, requests that are too big, too many, or too frequent, and resources (connections, memory, threads) that run out. This chapter covers every limit in Marquee and the overflow each one prevents.
:::

## 9.1 Integer overflow

**What it is**: a value exceeds the maximum its type can store.

| Type | Range |
|---|---|
| MySQL `INT` (signed) | −2,147,483,648 … **2,147,483,647** (2^31 − 1) |
| MySQL `INT UNSIGNED` | 0 … 4,294,967,295 |
| MySQL `BIGINT` | about ±9.22 × 10^18 |
| JavaScript `Number` safe integers | ±**9,007,199,254,740,991** (2^53 − 1) |

**Where it's handled in Marquee:**

1. **Request ids.** `parsePositiveInt` rejects anything above `INT_MAX = 2147483647`. Without it, `GET /api/movies/99999999999` would send an out-of-range value to MySQL. In strict SQL mode that's an error (`ER_WARN_DATA_OUT_OF_RANGE`, mapped to 400 by the error handler as a backup); in non-strict mode it's silently clamped to 2147483647, which could match the wrong row.
2. **JavaScript precision.** `Number.isSafeInteger` rejects numbers beyond 2^53 − 1, where JS can no longer represent every integer: `9007199254740993` silently becomes `…992`. An id could otherwise turn into a *different* id.
3. **AUTO_INCREMENT exhaustion.** An `INT` primary key can hold about 2.1 billion rows. After that, inserts fail with `ER_AUTOINC_READ_FAILED` / duplicate key. A cinema system won't hit that, but a high-volume table (logs, events, show_seats at a national chain) should use `BIGINT UNSIGNED`. Note that mysql2 returns BIGINT as a string or number depending on options, because of the JS 2^53 limit.

::: say
"I validate every id against MySQL's signed INT max, 2,147,483,647, and require safe JavaScript integers, so an oversized id is a clean 400 rather than an out-of-range DB error or a silently clamped value. For tables that could grow past two billion rows, I'd use BIGINT keys."
:::

## 9.2 Decimal and money overflow / precision

- **Column overflow**: `DECIMAL(8,2)` holds at most `999999.99`. `parsePrice` uses exactly that as `MAX_PRICE`, so the DB never sees a value it can't store (`ER_WARN_DATA_OUT_OF_RANGE`).
- **Totals**: `bookings.total_amount` is `DECIMAL(10,2)` (max 99,999,999.99), wider than a single price, because a total is a sum of up to 10 seats. **Wider type for aggregates** is the general rule.
- **Float precision**: money is never added up as floats. Totals are computed in integer paise (`Math.round(price * 100)`), then formatted with `toFixed(2)`. DECIMAL values come back from mysql2 as strings, so the API returns `"350.00"` rather than an approximate float.
- **Rounding rule**: per-seat price is `ROUND(base_price * price_multiplier, 2)` in SQL. Each seat is rounded first, then summed, so the receipt lines always add up to the total.

## 9.3 Payload size: body overflow

`express.json()` rejects bodies larger than **100 KB** (default `limit`) with **413 Payload Too Large**, before parsing. Without a limit, an attacker could send a 2 GB JSON body and the server would try to buffer and parse it, exhausting memory and blocking the event loop (JSON parsing is synchronous).

Other size limits on input:

| Limit | Value | Prevents |
|---|---|---|
| Seats per request | 10 (`MAX_SEATS_PER_REQUEST`) | One user grabbing a whole hall; huge `IN (…)` lists; long lock times |
| Password | 72 bytes | bcrypt truncation + CPU waste on enormous inputs |
| Name / title / language / city / email | 100 / 200 / 50 / 100 / 150 chars | `ER_DATA_TOO_LONG`, storage abuse |
| Duplicate seat ids | removed with `new Set` | Inflated counts; `rows.length !== ids.length` false negatives |

::: tip
Why dedupe seat ids? Without it, `[101, 101]` would make `ids.length = 2` but the query returns 1 row, so the "all seats belong to this show" check would wrongly fail. Worse, a bulk insert could try to insert the same seat twice. Normalising input before using it avoids that whole class of bugs.
:::

## 9.4 Result-size overflow: pagination caps

| Endpoint | Default | Max | Over max |
|---|---|---|---|
| `GET /api/admin/bookings` | 50 | 200 | 400 "limit cannot exceed 200" |
| `GET /api/bookings/mine` | 50 | 100 | 400 |

An uncapped `limit` is a denial-of-service vector: one request for a million rows makes MySQL sort them, Node hold them in memory, and `JSON.stringify` block the event loop. Catalogue endpoints (`/movies`, `/cinemas`) are unpaginated because they're small, bounded lists. If they grew, they'd need pagination too.

## 9.5 Request-rate overflow: rate limiting

```js
rateLimit({
  windowMs,                    // 15 min for login, 60 min for register
  limit,                       // 10 by default (env-configurable)
  skipSuccessfulRequests,      // login: only failures count
  standardHeaders: "draft-7",  // RateLimit header tells the client its quota
  legacyHeaders: false,
  handler: (req, res, next) => next(httpError(429, "Too many attempts; please try again later")),
});
```

**Algorithm**: express-rate-limit's default is a **fixed window** counter per key (the client IP). Each request increments the counter; when it passes `limit`, requests get 429 until the window resets.

| Algorithm | Idea | Pros / cons |
|---|---|---|
| **Fixed window** (used) | Count per clock window | Simple. A burst at the window edge can allow up to 2× the limit. |
| Sliding window | Count over the last N minutes | Smoother, a bit more state |
| **Token bucket** | Tokens refill at a rate; each request spends one | Allows short bursts, enforces an average rate. Used by most API gateways. |
| Leaky bucket | Requests drain at a fixed rate | Smooths traffic to a constant rate |

::: gotcha
**Two production issues with the current rate limiter:**

1. **In-memory store.** Counters live in the Node process. With 3 server instances, an attacker gets 3× the attempts, and a restart resets all counters. Fix: a shared store such as **Redis** (`rate-limit-redis`).
2. **Behind a reverse proxy, every request comes from the proxy's IP.** The app doesn't set `app.set("trust proxy", 1)`, so `req.ip` is the proxy's address (e.g. 127.0.0.1). All users then share **one** counter: 10 failed logins by anyone lock out everyone, and per-attacker limiting doesn't work. Fix: `app.set("trust proxy", 1)`, so Express reads the client IP from `X-Forwarded-For`, set by the trusted proxy only.
:::

**What's not rate limited:** booking endpoints. A logged-in script could lock and release seats in a loop. Mitigations: per-user rate limits on `/bookings/lock`, a maximum number of simultaneously held seats per user, and CAPTCHA for suspicious patterns. These are good "how would you harden it" answers.

## 9.6 Connection-pool overflow

The pool has **10** connections. Request number 11 waits in mysql2's queue (unbounded by default, `queueLimit: 0`) until one frees up.

- **Why not 1000 connections?** Each MySQL connection uses server memory and a thread. MySQL's `max_connections` defaults to 151, so with several app instances the total must stay under it. More connections than CPU cores also leads to contention. Throughput often *drops* past a certain pool size.
- **Danger**: long transactions hold connections. The booking transactions are short (a handful of indexed queries, no network calls inside), so connections are returned in milliseconds.
- **Unbounded queue risk**: under extreme load, the queue grows and latency climbs without limit. Production options: set `queueLimit`, plus a request timeout, so the server sheds load with 503s instead of degrading for everyone.

## 9.7 Lock and time limits: preventing "seat hoarding"

Holds are themselves a limited resource. Without expiry, a user (or a bot) could lock every seat and never pay.

| Limit | Value | Purpose |
|---|---|---|
| Lock duration | 5 min | Time to review seats and confirm |
| Payment window | 10 min after confirm | Time to pay |
| Max seats per request | 10 | Caps how much one request can hold |
| Booking cut-off | 30 min before show | Stops last-minute holds that would leave seats unsold |
| Sweeper | every 60 s | Physically frees expired holds |

## 9.8 Stack overflow and event-loop blocking

- **Stack overflow** (`RangeError: Maximum call stack size exceeded`) comes from unbounded recursion. There's no recursion in this backend. Worth knowing: deeply nested JSON could trigger it in naïve recursive parsers, which is one more reason to cap body size.
- **Event-loop blocking** is Node's version of "overflow": one slow synchronous task freezes *all* requests. Risks and mitigations here:
  - bcrypt runs async on the libuv thread pool (4 threads by default). Under a login flood, those 4 threads saturate and logins queue, but other requests still flow. The login rate limit also caps this.
  - Large `JSON.stringify` of big result sets is prevented by pagination caps.
  - `bcrypt.hashSync` runs only once at startup.
- **Regex DoS (ReDoS)**: catastrophic backtracking on a malicious string can freeze the event loop. The project's regexes (`^\d+$`, `^[^\s@]+@[^\s@]+\.[^\s@]+$`) are linear, with no nested quantifiers. Combined with max lengths, they're safe.

## 9.9 Summary table

| Overflow type | Guard in Marquee |
|---|---|
| Integer overflow (MySQL INT) | `INT_MAX` check in `parsePositiveInt` |
| JS precision overflow | `Number.isSafeInteger` |
| Decimal column overflow | `parsePrice` max = 999,999.99; wider DECIMAL(10,2) for totals |
| Float precision | integer-paise arithmetic, DECIMAL columns, string transport |
| Body size | `express.json()` 100 KB limit |
| String length / data too long | `parseString` max = column size |
| bcrypt input | 72-byte max |
| Array size | ≤ 10 seats, deduped |
| Result size | pagination limit caps 100/200 |
| Request rate | express-rate-limit on login/register |
| Connection count | pool of 10 + queue |
| Seat hoarding | 5/10-minute expiry, sweeper, 30-min cut-off |
| Division by zero | `NULLIF(count, 0)` in occupancy report |
| `GROUP_CONCAT` truncation | bounded by the 10-seat cap (1024-byte default limit) |
