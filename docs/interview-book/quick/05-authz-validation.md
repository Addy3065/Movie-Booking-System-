# 5. Authorization

## 5.1 Role-based access (vertical)

`users.role` is `user` or `admin`. Nobody can register as admin (the DB default is `user`); admins are created directly in the DB. The role travels in the JWT.

```js
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") return res.status(403).json({ error: "Admin access required" });
  next();
}
router.use(requireAuth, requireAdmin);   // top of the admin router: every admin route, including future ones
```

- **Order matters**: `requireAuth` sets `req.user` (or 401), then `requireAdmin` checks it (or 403).
- **Fails closed**: a whitelist check (`!== "admin"`), and a missing `req.user` is denied, not crashed.

## 5.2 Ownership checks (horizontal) and IDOR

**IDOR** (Insecure Direct Object Reference): changing an id in a request to reach someone else's data. It belongs to **Broken Access Control**, #1 in the OWASP Top 10.

| Operation | Rule |
|---|---|
| My bookings | `WHERE user_id = req.user.id`; no user id in the URL to tamper with |
| Lock / release / confirm | only seats where `locked_by = me` |
| Pay | `booking.user_id !== uid` → **403** |

::: say
"Identity always comes from the verified token, never from the request body or URL. Every query on user-owned data filters by `req.user.id`, and payment explicitly checks the booking's owner. Frontend checks like hiding the Admin link are only UX: the API enforces the real rules."
:::

::: tip
Hardening ideas: return 404 instead of 403 so attackers can't probe which ids exist; use UUIDs instead of sequential ids; re-check the role in the DB for admin routes, because a demoted admin's token still says `admin` until it expires.
:::

# 6. Validation, overflow and limits

## 6.1 Validate on the server, always

Frontend validation is for UX; anyone can call the API with curl. `src/utils/validate.js` has strict parsers that throw **400**:

- **`parsePositiveInt`**: accepts only real integers (rejects `"12abc"`, `"1e3"`, `1.5`, `"0x1A"`); must be ≥ 1, ≤ MySQL `INT_MAX` (2,147,483,647) and a JS **safe integer** (≤ 2^53 − 1).
- **`parsePrice`**: a plain decimal, converted to **integer paise** (rounded), > 0 and ≤ 999,999.99 (fits `DECIMAL(8,2)`).
- **`parseString`**: trimmed, max length = column size. **Email**: format + lower-cased. **Password**: 8 chars to 72 bytes.
- **Seat lists**: 1 to 10 ids, deduplicated.
- **Business rules** live next to the SQL: show exists, not started, more than 30 minutes away, show time in the future, real calendar date (no 31 February).

## 6.2 Every kind of "overflow" and its guard

| Overflow | Guard |
|---|---|
| Integer overflow (MySQL INT, JS precision) | `INT_MAX` and `Number.isSafeInteger` checks |
| Money precision | DECIMAL columns, integer paise in JS, prices sent as strings |
| Decimal column overflow | price max 999,999.99 |
| Request body | `express.json()` 100 KB limit |
| String too long | max = column size (DB `ER_DATA_TOO_LONG` → 400 as a safety net) |
| Array size | max 10 seats per request |
| Result size | pagination caps (100 user, 200 admin) |
| Request rate | rate limits on login and register → 429 |
| DB connections | pool of 10 + queue |
| Seat hoarding | 5/10-minute expiry, sweeper, 30-minute cut-off |
| Division by zero | `NULLIF(count, 0)` in occupancy |
| Event-loop blocking | bcrypt async (thread pool), no CPU-heavy loops in requests |

::: say
"I think of overflow at every layer: numbers (INT range, JS safe integers, money as integer paise), payload size (100 KB body, 10 seats, string lengths), result size (capped pagination), request rate (rate limits) and resources (a fixed connection pool, and seat holds that expire so nobody can hoard seats)."
:::
