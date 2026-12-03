# 6. Authentication: passwords, bcrypt, JWT

::: lead
Authentication answers "who are you?". This chapter covers how passwords are stored, how login works, what a JWT is and how it's verified on every request, plus the security details interviewers love: salting, timing attacks, user enumeration, token storage and revocation.
:::

## 6.1 Authentication vs authorization

::: def
**Authentication (authn)**: proving identity, i.e. *who are you?* Done at login and checked on every request by `requireAuth`. Failure → **401**.

**Authorization (authz)**: deciding permissions, i.e. *what are you allowed to do?* Done by `requireAdmin` and ownership checks. Failure → **403**.
:::

## 6.2 The full flow

```text
REGISTER  POST /api/auth/register {name,email,password}
  registerLimiter ─► validate (name ≤100, email format, password 8–72 bytes)
  ─► SELECT user by email ─► exists? 409
  ─► bcrypt.hash(password, 10) ─► INSERT users ─► (race: ER_DUP_ENTRY → 409)
  ─► signToken({userId, email, role}) ─► 201 {user, token}

LOGIN     POST /api/auth/login {email,password}
  loginLimiter ─► validate ─► SELECT user by email
  ─► bcrypt.compare(password, user ? user.hash : DUMMY_HASH)   ← always runs
  ─► no user or no match? 401 "Invalid credentials"
  ─► signToken(...) ─► 200 {user, token}

EVERY PROTECTED REQUEST
  Authorization: Bearer <token>
  requireAuth ─► jwt.verify(token, JWT_SECRET) ─► req.user = {id, email, role} ─► next()
             └─ missing / bad signature / expired ─► 401
```

## 6.3 Password storage: hashing, not encryption

::: def
**Hashing** is one-way: you can't get the password back from the hash. **Encryption** is two-way: anyone with the key can decrypt. Passwords must be **hashed**, so that even the server (or an attacker who steals the database) cannot recover them. At login you hash the attempt and compare.
:::

Why not SHA-256? It's designed to be **fast**. A modern GPU computes billions of SHA-256 hashes per second, so an attacker with a stolen DB can try every common password almost instantly. Password hashes must be **deliberately slow** and **salted**.

### bcrypt in this project

```js
const SALT_ROUNDS = 10;
const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);   // register
const match = await bcrypt.compare(password, user.password_hash); // login
```

A bcrypt hash looks like this:

```text
$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy
 │   │  └──────── 22-char salt ───────┘└──────── 31-char hash ────────┘
 │   └─ cost factor 10 → 2^10 = 1,024 rounds of key expansion
 └─ algorithm version
```

| Property | What it means | Why it matters |
|---|---|---|
| **Salt** | A random 16-byte value generated per password and stored *inside* the hash string | Two users with password `password123` get different hashes. Precomputed **rainbow tables** become useless, and an attacker must crack each user separately. |
| **Cost factor** | Work = 2^cost. Cost 10 takes roughly 50–100 ms per hash | Slow for attackers (millions of guesses take years), barely noticeable for one login. Raise it as hardware gets faster: **adaptive**. |
| **Self-describing** | Algorithm, cost and salt are inside the string | `bcrypt.compare` needs only the password and the stored hash. No separate salt column. |

::: say
"Passwords are hashed with bcrypt at cost 10. bcrypt generates a unique random salt per password and stores it inside the hash, so identical passwords produce different hashes and rainbow tables don't work. It's intentionally slow, about 2^10 iterations, so brute-forcing a stolen database is impractical, and the cost can be raised later. The plain password is never stored or logged."
:::

### The 72-byte limit

bcrypt only uses the **first 72 bytes** of the input; the rest is silently ignored. So `"A"*72 + "anything"` and `"A"*72 + "different"` would hash the same. `validate.js` therefore rejects passwords over 72 bytes:

```js
if (Buffer.byteLength(value, "utf8") > PASSWORD_MAX_BYTES)   // 72
  throw httpError(400, `password is too long (max 72 bytes)`);
```

It counts **bytes, not characters**: an emoji is 4 bytes in UTF-8, so `value.length` would undercount. A max length also stops attackers sending a 10 MB "password" to burn CPU.

::: tip
Modern recommendation: **Argon2id** (winner of the Password Hashing Competition). It's memory-hard, so GPU and ASIC attacks are expensive. bcrypt is still widely accepted. Mentioning Argon2 shows depth.
:::

## 6.4 The timing attack fix (a great story to tell)

The original login code was:

```js
const user = await findUserByEmail(email);
if (!user) throw httpError(401, "Invalid credentials");           // fast path ~6 ms
const match = await bcrypt.compare(password, user.password_hash); // slow ~69 ms
```

The error *message* was the same for "no such email" and "wrong password", but the **response time** was not: an unknown email returned in about 6 ms, a known email with a wrong password in about 69 ms, because only the second case ran bcrypt. An attacker could time responses to discover **which emails have accounts** (**user enumeration**), then target those accounts with phishing or password stuffing.

The fix in `authController.js`:

```js
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", SALT_ROUNDS);  // computed once at startup
…
const user = await findUserByEmail(email);
const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
if (!user || !match) throw httpError(401, "Invalid credentials");
```

bcrypt now runs in both cases, so both take about 69 ms and the timing leaks nothing.

::: say
"I found and fixed a timing side-channel in login. Even though the error message was generic, unknown emails returned about ten times faster because bcrypt was skipped. That let an attacker enumerate registered emails. Now login always runs `bcrypt.compare`, against a dummy hash if the user doesn't exist, so both paths take the same time."
:::

::: gotcha
**Register still reveals existence**: it returns `409 "Email already registered"`. That's a common, accepted trade-off for usability; the registration rate limit (10/hour/IP) limits how fast it can be abused. The fully private approach is "we've sent you an email", with the same response either way, which requires email verification.
:::

## 6.5 JWT: what it is

A **JSON Web Token** is a compact, signed string with three base64url parts separated by dots:

```text
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 . eyJ1c2VySWQiOjIsImVtYWlsIjoiYWRpdHlhQGV4YW1wbGUuY29tIiwicm9sZSI6InVzZXIiLCJpYXQiOjE3NjQ3NjAwMDAsImV4cCI6MTc2NDc2MzYwMH0 . 4Hb0X…signature
          HEADER                                             PAYLOAD                                                                                                  SIGNATURE
```

```json
// header
{ "alg": "HS256", "typ": "JWT" }
// payload (the "claims")
{ "userId": 2, "email": "aditya@example.com", "role": "user",
  "iat": 1764760000,          // issued at  (added by jsonwebtoken)
  "exp": 1764763600 }         // expires at (iat + 1h, from expiresIn)
```

**Signature** = `HMAC-SHA256( base64url(header) + "." + base64url(payload), JWT_SECRET )`.

::: def
The payload is **encoded, not encrypted**. Anyone can paste the token into jwt.io and read it. Never put secrets (passwords, card numbers) in a JWT. The **signature** guarantees **integrity**: if anyone changes `"role":"user"` to `"role":"admin"`, the signature no longer matches, and without the secret they can't compute a new valid one.
:::

### Signing and verifying (`src/utils/jwt.js`)

```js
function signToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "1h",
  });
}
function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);   // throws if bad signature or expired
}
```

`jwt.verify` recomputes the signature with the secret and compares it, then checks `exp` against the current time. It throws `JsonWebTokenError` (tampered or malformed) or `TokenExpiredError`.

### HS256 vs RS256

| | HS256 (used here) | RS256 |
|---|---|---|
| Key | One shared **secret** signs and verifies | **Private** key signs, **public** key verifies |
| Good for | One service that both issues and checks tokens | Many services verifying tokens issued by a central auth server (they only need the public key) |

::: gotcha
**Algorithm confusion attacks**: older libraries accepted `"alg":"none"` (no signature at all), or could be tricked into using an RS256 public key as an HS256 secret. Modern `jsonwebtoken` (v9, used here) rejects `none` by default. Hardening: pass `{ algorithms: ["HS256"] }` to `jwt.verify` explicitly. Also, `JWT_SECRET` must be long and random (32+ bytes); a short secret can be brute-forced offline from a single captured token.
:::

## 6.6 The `requireAuth` middleware

```js
function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer "))
    return res.status(401).json({ error: "Missing or malformed Authorization header" });

  const token = header.split(" ")[1];
  try {
    const decoded = verifyToken(token);
    req.user = { id: decoded.userId, email: decoded.email, role: decoded.role };
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}
```

Points to explain:

- **Bearer scheme**: "whoever bears (holds) this token is authenticated". Standard header format: `Authorization: Bearer <token>` (RFC 6750).
- **`req.user`** is how middleware passes identity to controllers. Controllers then use `req.user.id`, **never** a user id sent in the body. Otherwise anyone could act as anyone else.
- **No database lookup per request.** The token is self-contained. That's fast and stateless, but it has consequences (next section).
- A `try/catch` is needed here because `jwt.verify` is synchronous and throws.

## 6.7 Stateless JWT vs server sessions

| | **Session (cookie + server store)** | **JWT (this project)** |
|---|---|---|
| Server state | Session table/Redis: `sessionId → userId` | None. The token *is* the proof. |
| Per-request cost | Look up the session | Verify an HMAC (CPU only) |
| Horizontal scaling | All servers need the shared session store | Any server with the secret can verify |
| Logout / revoke | Delete the session, effective immediately | **Hard**: a token stays valid until `exp` |
| Role/permission change | Takes effect immediately | Old token still carries the old role until expiry |
| Size | Small cookie (id) | Larger (claims + signature) on every request |

::: say
"I chose JWTs because they keep the API stateless: any server instance can verify a token with just the secret, with no session store. The trade-off is revocation. Logging out only deletes the token in the browser, and a stolen token works until it expires. I mitigate that with a short one-hour lifetime. In production I'd add short-lived access tokens with refresh tokens, or a denylist in Redis keyed by the token's `jti` for forced logout."
:::

## 6.8 Weak points of this auth design (know them cold)

::: gotcha
1. **Logout is client-side only.** `logout()` in `auth.jsx` just removes the token from `localStorage`. The token remains valid on the server for up to an hour.
2. **Role is baked into the token.** If an admin is demoted, their existing token still says `role: "admin"` until it expires, because `requireAdmin` trusts `req.user.role` from the token. Fixes: re-check the role in the DB for admin routes, keep tokens short-lived, or add a `token_version` column to users that's included in the token and compared on each request.
3. **`/auth/me` returns the token's claims, not fresh DB data**, which is why the frontend stores the user's `name` separately in `localStorage`.
4. **No refresh tokens.** After an hour the user must log in again.
5. **Token in `localStorage`** is readable by any JavaScript on the page, so an **XSS** bug could steal it (Section 6.9).
:::

## 6.9 Where to store the token on the client

| Storage | XSS can steal it? | CSRF risk? | Notes |
|---|---|---|---|
| **localStorage** (this project, key `marquee_token`) | **Yes**: any injected script can read it | No: it must be added to requests manually | Simple; survives reloads |
| **httpOnly, Secure, SameSite cookie** | **No**: JavaScript can't read it | Yes, mitigated by `SameSite=Lax/Strict` or a CSRF token | Generally recommended for browser apps |
| In-memory variable | Harder to steal | No | Lost on reload, so it needs a refresh-token cookie |

::: say
"The token is in localStorage, which is simple but means an XSS vulnerability could steal it. React escapes output by default, which lowers XSS risk. For production I'd move to an httpOnly, Secure, SameSite cookie, which JavaScript can't read, and handle CSRF with SameSite plus a CSRF token for state-changing requests."
:::

## 6.10 Refresh tokens (the production pattern)

```text
login  ─► access token (JWT, 15 min, in memory)  +  refresh token (random, 7–30 days, httpOnly cookie, stored hashed in DB)
API calls use the access token.
On 401 (expired) ─► POST /auth/refresh with cookie ─► server checks DB ─► new access token (+ rotate refresh token)
Logout ─► delete refresh token row ─► user is fully logged out within 15 min at most
```

**Rotation**: each refresh issues a new refresh token and invalidates the old one. If an old one is ever reused, that signals theft, so all of the user's sessions are revoked.

## 6.11 Rate limiting on auth endpoints

```js
const loginLimiter = limiter({ windowMs: 15 * 60 * 1000, limit: LOGIN_MAX,  skipSuccessfulRequests: true });
const registerLimiter = limiter({ windowMs: 60 * 60 * 1000, limit: REGISTER_MAX, skipSuccessfulRequests: false });
```

- **Login**: 10 attempts per 15 minutes per IP. `skipSuccessfulRequests: true` means **only failed logins count**, so a real user logging in normally never gets blocked, while a password-guessing script is stopped after 10 failures.
- **Register**: 10 per hour per IP, counting all requests, to stop mass account creation.
- When exceeded, the custom handler calls `next(httpError(429, "Too many attempts; please try again later"))`, so the response goes through the central error handler and has the standard `{error}` shape.
- `standardHeaders: "draft-7"` sends a `RateLimit` header telling clients their remaining quota, and `legacyHeaders: false` drops the old `X-RateLimit-*` headers.

More in Chapter 9 (rate limiting behind a proxy, distributed stores).

## 6.12 Registration race: check-then-insert

```js
const existing = await findUserByEmail(email);
if (existing) throw httpError(409, "Email already registered");
…
try { user = await createUser(…); }
catch (err) {
  if (err.code === "ER_DUP_ENTRY") throw httpError(409, "Email already registered");
  throw err;
}
```

Why both? The `SELECT` gives a fast, friendly answer in the common case. But two simultaneous registrations with the same email can **both** pass the SELECT (a **check-then-act race**). The `UNIQUE(email)` constraint makes the second INSERT fail with `ER_DUP_ENTRY`, which is caught and turned into the same 409. **The database constraint is the real guarantee**; the SELECT is an optimisation.
