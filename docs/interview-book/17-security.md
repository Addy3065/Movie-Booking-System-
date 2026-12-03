# 17. Security review: OWASP Top 10 mapped to Marquee

::: lead
A compact security pass you can use when an interviewer asks "How did you secure this API?". It maps each OWASP Top 10 (2021) category to what the project does and what's missing.
:::

| OWASP category | What Marquee does | Gap / improvement |
|---|---|---|
| **A01 Broken Access Control** | `requireAuth` on all writes; `requireAdmin` on the whole admin router; ownership checks (`user_id = req.user.id`, 403 on others' bookings); identity only from the token | Sequential ids allow probing; consider 404 instead of 403 and UUIDs; re-check admin role from the DB |
| **A02 Cryptographic Failures** | bcrypt (salted, cost 10); JWT signed with HMAC-SHA256; secrets in `.env`; HTTPS via proxy | Enforce `algorithms: ["HS256"]`; strong secret rotation plan; HSTS header |
| **A03 Injection** | 100% parameterised queries; dynamic SQL only from constant fragments; whitelists for enums | Use a least-privilege DB user |
| **A04 Insecure Design** | Hold/confirm/pay state machine; expiry; seat cap; booking cut-off; DB constraints as invariants | Per-user hold limits, rate limiting on booking endpoints |
| **A05 Security Misconfiguration** | CORS whitelist (not `*`); generic 500s with no stack traces; fail-fast on missing `JWT_SECRET` | `helmet` security headers; `trust proxy`; disable `X-Powered-By` (`app.disable("x-powered-by")`) |
| **A06 Vulnerable Components** | Current major versions (Express 5, jsonwebtoken 9, bcrypt 6, mysql2 3) | `npm audit` in CI, Dependabot |
| **A07 Identification & Authentication Failures** | Rate-limited login (failures only); timing-safe login (dummy hash); 8-char minimum; 72-byte max; generic "Invalid credentials" | No refresh/revocation; token in localStorage; no account lockout or 2FA; register reveals existing emails |
| **A08 Software & Data Integrity Failures** | Signed tokens can't be tampered with | Webhook signature verification once real payments are added |
| **A09 Logging & Monitoring Failures** | Unexpected errors logged server-side | No structured or audit logging of admin actions or failed logins; no alerts |
| **A10 Server-Side Request Forgery** | The server makes no outbound requests from user input | — |

## 17.1 Other attacks to be ready for

- **XSS (Cross-Site Scripting)**: React escapes values rendered with `{}` by default, and the project never uses `dangerouslySetInnerHTML`. Risk remains because the token is in localStorage. Add a Content-Security-Policy.
- **CSRF (Cross-Site Request Forgery)**: not applicable with the current design. Browsers send cookies automatically to their site, but the JWT is in a header that only *our* JavaScript adds, so a malicious site can't make an authenticated request. If you move the token to cookies, you must add CSRF protection (SameSite + a token).
- **Brute force / credential stuffing**: the login rate limit, and slow bcrypt.
- **User enumeration**: login is timing-safe and message-safe; register reveals existence (accepted trade-off).
- **Mass assignment**: controllers never pass `req.body` straight into SQL. `parseMovie` picks exactly `title`, `duration_min`, `language`, so a client can't sneak in `movie_id`, and registration can't set `role: "admin"`.
- **Denial of service**: body-size limit, pagination caps, seat caps, rate limits, linear regexes (Chapter 9).
- **Replay of a stolen token**: valid until expiry. Mitigated by HTTPS and a short lifetime; fixed properly by refresh rotation and revocation.

::: say
"For security, the big ones are covered: parameterised SQL everywhere, bcrypt with a timing-safe login, signed short-lived JWTs, server-side authorization with both role and ownership checks, input validation with strict types and limits, rate limiting on auth, a CORS whitelist, and an error handler that never leaks internals. The gaps I'd close next are token storage and revocation, helmet headers, trust-proxy for rate limiting, and audit logging."
:::
