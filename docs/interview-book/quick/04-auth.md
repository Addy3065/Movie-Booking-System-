# 4. Authentication

::: def
**Authentication** answers *who are you?* (failure → **401**). **Authorization** answers *what may you do?* (failure → **403**).
:::

## 4.1 The flow

```text
REGISTER  validate → email exists? 409 → bcrypt.hash(pw, 10)
          → INSERT (ER_DUP_ENTRY → 409) → sign JWT → 201
LOGIN     validate → SELECT user → bcrypt.compare(pw, user ? hash : DUMMY_HASH)
          → fail? 401 → sign JWT → 200
REQUEST   Authorization: Bearer <jwt> → requireAuth → jwt.verify
          → req.user = {id, email, role} → next()
```

## 4.2 Password hashing with bcrypt

- **Hashing is one-way**, encryption is two-way. Passwords are hashed so even a stolen database doesn't reveal them.
- **Not SHA-256**: it's fast, and GPUs try billions per second. bcrypt is **deliberately slow** (cost 10 ≈ 1,024 rounds, ~70 ms) and **adaptive** (raise the cost later).
- **Salt**: a random value per password, stored inside the hash string (`$2b$10$<salt><hash>`). Same password, different hashes, so **rainbow tables** are useless.
- **72-byte limit**: bcrypt ignores bytes after 72, so the validator rejects longer passwords, counting **bytes, not characters**.
- Modern alternative: **Argon2id** (memory-hard).

## 4.3 The timing-attack fix (tell this story)

Originally, an unknown email returned in about **6 ms** (bcrypt was skipped) and a known email with a wrong password in about **69 ms**. Same error message, but the timing revealed which emails were registered (**user enumeration**). The fix: always run bcrypt, against a dummy hash when the user doesn't exist.

```js
const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
if (!user || !match) throw httpError(401, "Invalid credentials");
```

## 4.4 JWT

A JSON Web Token is `header.payload.signature`, each part base64url-encoded.

- **Payload** here: `{ userId, email, role, iat, exp }`. It is **encoded, not encrypted**: anyone can read it, so never put secrets in it.
- **Signature** = `HMAC-SHA256(header.payload, JWT_SECRET)`. Changing `role: "user"` to `"admin"` breaks the signature, and nobody can re-sign without the secret.
- `jwt.verify` checks the signature and `exp`; it throws on tampering or expiry → 401.
- **HS256** (one shared secret) suits one service. **RS256** (private key signs, public key verifies) suits many services.

```js
function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return res.status(401).json({ error: "Missing or malformed Authorization header" });
  try {
    const d = verifyToken(header.split(" ")[1]);
    req.user = { id: d.userId, email: d.email, role: d.role };
    next();
  } catch { return res.status(401).json({ error: "Invalid or expired token" }); }
}
```

## 4.5 JWT vs sessions

| | Session (cookie + store) | JWT (used) |
|---|---|---|
| Server state | session table / Redis | none |
| Scaling | needs a shared store | any instance with the secret |
| Logout / revoke | instant | **hard**: valid until `exp` |
| Role change | instant | old token keeps old role |

::: say
"JWTs keep the API stateless, so any instance can verify a token with no session lookup. The trade-off is revocation: logout only deletes the token in the browser. I limit that with a one-hour expiry. In production I'd use short-lived access tokens plus rotating refresh tokens stored in the DB, or a `jti` denylist in Redis."
:::

## 4.6 Token storage and refresh tokens

| Where | XSS can steal it? | CSRF risk? |
|---|---|---|
| **localStorage** (this project) | yes | no |
| httpOnly Secure SameSite cookie | no | yes, mitigated by SameSite + CSRF token |

**Refresh pattern**: access token (15 min) + refresh token (random, long-lived, httpOnly cookie, stored **hashed** in the DB). On 401, call `/auth/refresh` to get a new pair and invalidate the old refresh token (**rotation**). Reuse of an old refresh token signals theft, so revoke all sessions.

## 4.7 Rate limiting and registration race

- Login: **10 failed attempts / 15 min / IP** (`skipSuccessfulRequests: true`, so real users never get blocked). Register: 10 / hour / IP. Over the limit → **429** through the central error handler.
- Registration does a `SELECT` first for a friendly message, but two simultaneous sign-ups could both pass it. `UNIQUE(email)` is the real guarantee: `ER_DUP_ENTRY` → 409.
