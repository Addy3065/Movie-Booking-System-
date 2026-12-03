# 7. Authorization: roles and ownership

::: lead
Once the server knows who you are, it decides what you may do. Marquee uses two kinds of authorization: **role-based** (admin vs user) and **ownership-based** (you can only touch your own bookings, seats and payments).
:::

## 7.1 Role-based access control (RBAC)

The `users.role` column is `'user'` or `'admin'` (enforced by a CHECK constraint, default `'user'`). Nobody can register as an admin: `createUser` never sets the role, so the DB default `'user'` applies. Admins are created directly in the database (the seed creates `admin@example.com`).

The role is put into the JWT at login, and `requireAdmin` checks it:

```js
// src/middleware/requireAdmin.js
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: "Admin access required" });
  }
  next();
}
```

Applied to the whole admin router:

```js
router.use(requireAuth, requireAdmin);
```

**Order matters**: `requireAuth` first sets `req.user` (or returns 401), then `requireAdmin` reads it (or returns 403). The `!req.user` check is **defensive**: if someone ever mounted `requireAdmin` without `requireAuth`, it fails closed (403) instead of crashing or letting the request through.

::: say
"Authorization is middleware-based. `requireAuth` authenticates and attaches `req.user`; `requireAdmin` checks the role and returns 403 otherwise. I attach both once at the top of the admin router, so every admin endpoint, including future ones, is protected by default. It fails closed: if anything is missing, access is denied."
:::

::: tip
**Fail closed vs fail open**: a secure check denies access when something unexpected happens (missing user, unknown role). The check `role !== "admin"` is a whitelist, so any value other than exactly `"admin"` is denied. A blacklist like `role === "user" → deny` would wrongly let through a typo such as `"Admin"` or a future role.
:::

## 7.2 Ownership checks (horizontal authorization)

Role checks are **vertical** (user vs admin). Equally important are **horizontal** checks: one normal user must not access another normal user's data. Missing them is the vulnerability called **IDOR (Insecure Direct Object Reference)**, which is in the OWASP Top 10 under *Broken Access Control*, the #1 category.

Every place in Marquee where it matters:

| Operation | Ownership rule | How it's enforced |
|---|---|---|
| List my bookings | Only my rows | `WHERE b.user_id = ?` with `req.user.id`; there's no user id in the URL to tamper with |
| Lock seats | Can't steal a seat another user holds | Seat unavailable if `locked_by !== uid` while the lock is active → 409 |
| Release seats | Can only release *my* locks | `WHERE … AND ss.locked_by = ?` (uid); other users' seats are silently skipped |
| Confirm booking | Only seats *I* locked | `notHeld` if `r.locked_by !== uid` → 409 |
| Pay | Only *my* booking | `if (booking.user_id !== uid) throw httpError(403, "This booking does not belong to you")` |

Example: user A tries to pay user B's booking 42.

```text
POST /api/payments/pay {bookingId: 42, simulate: "success"}  with A's token
→ requireAuth: req.user.id = A
→ processPayment: SELECT … FROM bookings WHERE booking_id = 42 FOR UPDATE → user_id = B
→ B !== A → 403 "This booking does not belong to you"
```

::: say
"The user's identity always comes from the verified token (`req.user.id`), never from the request body or URL. Every query that touches user-owned data filters by it, and payment explicitly checks `booking.user_id === uid` and returns 403 otherwise. That prevents IDOR, where you change an id in the request and get someone else's data."
:::

::: gotcha
**403 vs 404 for someone else's resource.** Returning 403 "doesn't belong to you" confirms that booking 42 *exists*. Some APIs return **404** instead, so attackers can't probe which ids exist. Sequential integer ids make probing easy (try 1, 2, 3…); **UUIDs** or random public ids make enumeration impractical. Mention both as hardening options.
:::

## 7.3 Frontend checks are cosmetic

The React app hides admin features from non-admins:

```jsx
{user?.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}       // App.jsx
if (user?.role !== 'admin') return <p className="alert">Admin access required.</p>  // Admin.jsx
<Route path="/admin/*" element={<RequireAuth><Admin /></RequireAuth>} />
```

This is **only for user experience**. Anyone can open the browser console, edit JavaScript, or call the API with `curl`. The real enforcement is `requireAdmin` on the server. If the frontend check were removed, a normal user would see an admin page full of 403 errors and nothing more.

::: say
"Frontend role checks are just UX: they hide buttons the user can't use. Security is enforced on the server, because the client is fully under the user's control. Every admin endpoint independently verifies the token and role."
:::

## 7.4 Principle of least privilege, applied

- New users get the lowest role by default (`DEFAULT 'user'`). There's no API to become admin.
- Public endpoints are read-only catalogue data. Everything that writes requires a token.
- Normal users can read only their own bookings. Only admins can list everyone's bookings, and the admin listing includes emails, so it's admin-only.
- The DB user in `.env` should ideally have only `SELECT/INSERT/UPDATE/DELETE` on this schema, not `DROP` or `GRANT`, so even a SQL-injection bug couldn't drop tables.

## 7.5 Beyond simple roles

If asked how you'd scale authorization:

- **Permission-based RBAC**: roles map to permissions (`movies:write`, `reports:read`), and middleware checks permissions instead of role names, e.g. `requirePermission("movies:write")`. Lets you add a "cinema manager" role without changing code.
- **Resource-scoped roles**: a manager may only manage shows at *their* cinema (`WHERE cinema_id IN (user's cinemas)`).
- **ABAC (attribute-based)**: rules on attributes, e.g. "can cancel if booking.user_id = user.id AND show_time > now + 2h".
- **Re-checking the role from the DB** for sensitive admin actions, to handle demotion before token expiry (Chapter 6.8).
