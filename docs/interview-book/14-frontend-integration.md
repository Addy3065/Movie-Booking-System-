# 14. How the frontend connects to the backend

::: lead
The backend is only half the story. Interviewers will ask how the browser actually reaches your API, how the token gets attached, what CORS is, and how errors flow back to the UI. Here's the full path in this project.
:::

## 14.1 The big picture

```text
React component (e.g. Show.jsx)
   │ calls
   ▼
useFetch('/seatmap/7')  or  api('/bookings/lock', {method, body})      ← client/src/useFetch.js, api.js
   │ builds request: BASE + '/api' + path, JSON body, Authorization header from localStorage
   ▼
fetch()  ──────────── dev:  http://localhost:5173/api/...  → Vite proxy → http://localhost:3000/api/...
                      prod: VITE_API_URL + /api/...  (or same origin behind a reverse proxy)
   ▼
Express API → JSON response
   ▼
api(): res.ok ? return data : throw Error(data.error) with err.status, err.data
   ▼
component state: setData / setError → re-render
```

## 14.2 The API client (`client/src/api.js`)

```js
const BASE = import.meta.env.VITE_API_URL || ''

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  const token = tokenStore.get()
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetch(`${BASE}/api${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`)
    err.status = res.status
    err.data = data
    throw err
  }
  return data
}
```

Why a single wrapper:

- **One place attaches the token**: every request is automatically authenticated if the user is logged in.
- **One place handles errors**: `fetch` does **not** reject on HTTP errors (a 404 or 409 is still a "successful" fetch). The wrapper checks `res.ok` (status 200–299) and throws, so components can use `try/catch`.
- The server's consistent `{ error }` shape (Chapter 3.6) means `data.error` is always the human-readable message, and `err.data.unavailable` carries extra info.
- `res.json().catch(() => ({}))` handles empty or non-JSON bodies (e.g. a proxy's HTML error page) without crashing.
- `err.status` lets the UI branch on status codes (402/410 in `PayPanel`).

## 14.3 CORS

::: def
The **Same-Origin Policy** stops JavaScript on one origin (scheme + host + port) from reading responses from another origin. `http://localhost:5173` and `http://localhost:3000` are **different origins** (different port). **CORS (Cross-Origin Resource Sharing)** is how a server opts in, by sending `Access-Control-Allow-Origin` headers.
:::

Server setup (`server.js`):

```js
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",").map((o) => o.trim()).filter(Boolean);

app.use(cors({ origin: allowedOrigins, allowedHeaders: ["Content-Type", "Authorization"] }));
```

**Preflight requests**: a request is "non-simple" if it uses methods other than GET/HEAD/POST, a `Content-Type` other than form/text types, or custom headers like `Authorization`. Every authenticated call here sends `Content-Type: application/json` and `Authorization`, so the browser first sends an **OPTIONS preflight**:

```http
OPTIONS /api/bookings/lock
Origin: http://localhost:5173
Access-Control-Request-Method: POST
Access-Control-Request-Headers: authorization, content-type
```

The `cors` middleware answers with `Access-Control-Allow-Origin: http://localhost:5173`, the allowed methods, and `Access-Control-Allow-Headers: Content-Type, Authorization`. Only then does the browser send the real POST. That's why `Authorization` must be listed in `allowedHeaders`.

::: say
"CORS is enforced by the **browser**, not the server. The server just declares which origins may read its responses. I whitelist origins from an environment variable rather than using `*`, and allow the `Authorization` header so the preflight for authenticated requests passes. CORS isn't a security boundary for the API itself: curl ignores it. It protects users' browsers from other websites reading responses on their behalf."
:::

::: tip
Common confusion: "I get a CORS error" often means the server returned an **error without CORS headers** (e.g. it crashed before the cors middleware ran), so the browser hides the response. That's one reason `cors()` is the first middleware: even 404 and 500 responses carry the headers.
:::

## 14.4 The Vite dev proxy: avoiding CORS in development

```js
// client/vite.config.js
server: { proxy: { '/api': process.env.API_PROXY || 'http://localhost:3000' } }
```

In development, `BASE` is empty, so the app calls `/api/...` on its **own** origin (5173). Vite's dev server forwards those requests to Express on 3000. The browser only ever sees one origin, so there's no CORS and no preflight. In production you either serve the frontend and API under one domain via a reverse proxy (same trick), or set `VITE_API_URL` at build time and list the frontend's domain in the server's `CORS_ORIGIN`.

::: gotcha
`VITE_*` variables are **embedded into the JavaScript bundle at build time** and are visible to anyone. Never put secrets in them. The API URL is fine; an API key would not be.
:::

## 14.5 Authentication state in React (`client/src/auth.jsx`)

```jsx
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [ready, setReady] = useState(!tokenStore.get())

  useEffect(() => {                         // on app load: validate the stored token
    if (!tokenStore.get()) return
    api('/auth/me')
      .then((d) => setUser({ ...d.user, name: tokenStore.name() }))
      .catch(() => tokenStore.clear())      // expired/invalid → forget it
      .finally(() => setReady(true))
  }, [])

  async function authenticate(path, body) { // login + register share this
    const d = await api(path, { method: 'POST', body })
    tokenStore.set(d.token, d.user.name)
    const me = await api('/auth/me')        // get role etc. from the server
    setUser({ ...me.user, name: d.user.name })
  }
  …
}
```

- **React Context** makes `user`, `login`, `register` and `logout` available to every component via `useAuth()`, without passing props down the tree.
- **Bootstrapping**: on page load the token is in `localStorage`, but it might be expired. Calling `/auth/me` asks the server to verify it. A 401 clears it.
- **`ready` flag**: until `/auth/me` returns, the app doesn't know whether you're logged in. `RequireAuth` renders nothing while `!ready`, so a logged-in user isn't briefly bounced to `/login` on refresh.
- **Logout** = clear storage + clear state (client-side only, Chapter 6.8).

## 14.6 Protected routes (`App.jsx`)

```jsx
function RequireAuth({ children }) {
  const { user, ready } = useAuth()
  const location = useLocation()
  if (!ready) return null
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />
  return children
}
<Route path="/bookings" element={<RequireAuth><MyBookings /></RequireAuth>} />
<Route path="/admin/*"  element={<RequireAuth><Admin /></RequireAuth>} />
```

- Saves where you were going (`state.from`), and `AuthPage` sends you back there after login.
- **This is UX, not security.** The API enforces the real rules (Chapter 7.3).

## 14.7 Data fetching hook (`client/src/useFetch.js`)

```js
export function useFetch(path) {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const load = useCallback(() => {
    if (!path) return
    return api(path).then((data) => setState({ data, error: null, loading: false }))
                    .catch((error) => setState({ data: null, error, loading: false }))
  }, [path])
  useEffect(() => { load() }, [load])
  return { ...state, reload: load }
}
```

- Re-fetches automatically whenever `path` changes (e.g. picking a city changes the query string).
- Passing `null` skips the fetch (used for "screens of the selected cinema" before a cinema is chosen).
- `reload()` lets a page refresh data after an action, e.g. reloading the seat map after a lock or a 409.

::: gotcha
`useFetch` doesn't cancel in-flight requests. If `path` changes quickly, an older response could arrive last and overwrite newer data (a client-side race). The fix is an `AbortController` in the effect cleanup, or a library like TanStack Query (which also adds caching).
:::

## 14.8 The booking UI as a client-side state machine (`pages/Show.jsx`)

The page mirrors the server's flow with `step`: `select → held → pending → done`.

| UI step | User action | API call | On success | On error |
|---|---|---|---|---|
| select | tap seats (max 10, client-side) → "Hold seats" | `POST /bookings/lock` | `step='held'`, start 5-min countdown from `lockedUntil` | show `error`, **reload seat map** (someone took a seat) |
| held | "Confirm booking" | `POST /bookings/confirm` | `step='pending'`, show PayPanel with `payBy` | show error, reload map |
| held | "Release seats" | `DELETE /bookings/lock` | reset to select | — |
| held | countdown hits 0 | — | `onExpire` → reset | — |
| pending | "Pay" / "Simulate failure" | `POST /payments/pay` | `step='done'` with success | **402/410** → done-with-failure screen; other errors stay on pay screen |

- Not logged in? "Hold seats" redirects to `/login` with `from` set, then back.
- The UI caps selection at 10 to match `MAX_SEATS_PER_REQUEST`. The server still enforces it.
- After every action and every error, the seat map is reloaded, so the UI converges to the server's truth.

::: say
"The frontend never decides whether a seat is available. It only reflects the server. Every action goes to the API, which is authoritative, and after any action or error the seat map is re-fetched. The client-side limits, like the 10-seat cap and the countdown, are just there to give feedback early."
:::

## 14.9 Countdown and clock skew

`Countdown.jsx` computes `new Date(until).getTime() - Date.now()` every second. `until` is `locked_until` from the **server's** clock, but `Date.now()` is the **user's** clock. If the user's computer clock is 2 minutes fast, the countdown shows 2 minutes less than the real hold. The server remains correct either way, because it decides with `NOW(3)`. Fixes: have the server return the remaining seconds, or compute the offset from the HTTP `Date` response header.

## 14.10 The admin UI

`pages/Admin.jsx` has tabs (Movies, Shows, Bookings, Revenue) as nested routes under `/admin/*`, each calling the matching admin endpoints:

| Tab | Calls |
|---|---|
| Movies | `GET /movies`, `POST/PUT/DELETE /admin/movies` (409 "has shows" shown inline) |
| Shows | `GET /movies`, `GET /cinemas`, `GET /cinemas/:id/screens`, `GET /admin/reports/shows?movie_id=` (the list, with occupancy), `POST/DELETE /admin/shows` (409 overlap / has-bookings shown) |
| Bookings | `GET /admin/bookings?status=&from=&to=&limit=&offset=` |
| Revenue | `GET /admin/reports/revenue` |

**Timezone handling in the add-show form**: `<input type="datetime-local">` gives the admin's *local* time without a zone. The form converts it with `new Date(local).toISOString().slice(0, 19)` (UTC, no `Z`), because the server stores and compares show times in UTC. Timezones are a classic source of bugs: always decide on one storage zone (UTC) and convert only at the edges (UI input and display).

## 14.11 Full sequence: login to paid ticket

```text
Browser                         API                               MySQL
  │ POST /auth/login ──────────►│ validate, bcrypt.compare          │ SELECT user
  │◄──── 200 {token,user} ──────│ signToken                         │
  │ localStorage.set(token)     │                                   │
  │ GET /auth/me (Bearer) ─────►│ requireAuth → req.user            │
  │◄──── {user:{id,email,role}} │                                   │
  │ GET /seatmap/7 ────────────►│                                   │ SELECT … JOIN …
  │◄──── [seats] ───────────────│                                   │
  │ POST /bookings/lock ───────►│ withTransaction                   │ BEGIN; SELECT … FOR UPDATE;
  │                             │                                   │ UPDATE show_seats; COMMIT
  │◄──── 200 {lockedUntil} ─────│                                   │
  │ POST /bookings/confirm ────►│ withTransaction                   │ BEGIN; lock; INSERT bookings;
  │                             │                                   │ INSERT booking_seats; UPDATE; COMMIT
  │◄──── 201 {booking,payBy} ───│                                   │
  │ POST /payments/pay ────────►│ withTransaction                   │ BEGIN; booking FOR UPDATE; seats FOR UPDATE;
  │                             │                                   │ INSERT payments; UPDATE seats/booking; COMMIT
  │◄──── 200 confirmed ─────────│                                   │
  │ GET /bookings/mine ────────►│                                   │ SELECT … GROUP_CONCAT …
```
