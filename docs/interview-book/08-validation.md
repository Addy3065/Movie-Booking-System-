# 8. Input validation

::: lead
"Never trust the client" is the first rule of backend security. Marquee has a small shared validation module, `src/utils/validate.js`, used by every endpoint that accepts input. Each function either returns a clean, typed value or throws a 400.
:::

## 8.1 Why validate on the server when the form already does

The React forms have `required`, `minLength={8}` and `type="email"`. Those are **for UX only**. Anyone can bypass them with `curl`, Postman or the browser console. Server validation protects:

- **correctness**: a negative price or a show at an invalid date never reaches the DB,
- **security**: no injection or type confusion, no oversized input,
- **clear errors**: a 400 with a precise message instead of a confusing 500 from MySQL.

## 8.2 The validation functions

```js
const INT_MAX = 2147483647;           // max value of MySQL signed INT
const DIGITS  = /^\d+$/;
const DECIMAL = /^\d+(\.\d+)?$/;
const EMAIL   = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MAX_BYTES = 72;
```

| Function | Accepts | Rejects | Returns |
|---|---|---|---|
| `parsePositiveInt(v, name)` | `5`, `"5"` | `"5abc"`, `"1e3"`, `"0x10"`, `1.5`, `0`, `-1`, `"  5"`, `> 2147483647` | number |
| `parseNonNegativeInt` | same, but allows 0 (offsets) | negatives, non-digits | number |
| `parsePrice(v, name, {max})` | `350`, `"350.5"` | `"abc"`, `0`, `-5`, `> max` | string `"350.50"` |
| `parseString(v, name, {min,max})` | strings, trimmed | non-strings, too short or long after trim | trimmed string |
| `parseEmail(v)` | `" Aditya@Example.com "` | missing `@` or dot, whitespace inside | `"aditya@example.com"` |
| `parsePassword(v, {min})` | strings of min length, ≤ 72 bytes | non-strings, too short, > 72 bytes | unchanged (passwords are not trimmed) |

## 8.3 Why so strict about integers?

```js
function toInteger(value) {
  const plain =
    (typeof value === "number" && Number.isSafeInteger(value)) ||
    (typeof value === "string" && DIGITS.test(value));
  return plain ? Number(value) : NaN;
}
```

JavaScript's built-in conversions are surprisingly lenient:

| Input | `parseInt(x)` | `Number(x)` | `toInteger(x)` |
|---|---|---|---|
| `"5abc"` | 5 ❌ | NaN | NaN ✅ |
| `"1e3"` | 1 ❌ | 1000 ❌ | NaN ✅ |
| `"0x1A"` | 26 ❌ | 26 ❌ | NaN ✅ |
| `""` | NaN | 0 ❌ | NaN ✅ |
| `"  7 "` | 7 | 7 | NaN ✅ |
| `true` | NaN | 1 ❌ | NaN ✅ |
| `[5]` | 5 ❌ | 5 ❌ | NaN ✅ |
| `9007199254740993` | precision lost | precision lost | rejected (not a safe integer) ✅ |

Accepting only digit strings or safe integers means **one obvious representation per value**. Then the range check `1 ≤ n ≤ 2147483647` keeps it within MySQL `INT`. Without that check, `?showId=99999999999` would be passed to MySQL, which (depending on SQL mode) either errors with "out of range" (a confusing 500) or silently clamps it. This is **integer overflow protection** (Chapter 9).

## 8.4 Prices: validate in cents/paise

```js
function parsePrice(value, name, { max }) {
  const plain = (typeof value === "number" && Number.isFinite(value)) ||
                (typeof value === "string" && DECIMAL.test(value));
  const cents = plain ? Math.round(Number(value) * 100) : NaN;
  if (!Number.isFinite(cents) || cents < 1 || cents > Math.round(max * 100))
    throw httpError(400, `${name} must be a positive number up to ${max}`);
  return (cents / 100).toFixed(2);       // "350.50"
}
```

- Converting to integer **paise** (hundredths of a rupee) avoids float comparisons like `0.1 + 0.2 > 0.3`.
- `max` is `999999.99` for `base_price`, the largest value a `DECIMAL(8,2)` column can hold. Validation and schema agree.
- It returns a **string** with exactly two decimals, ready for the DECIMAL column.
- `Number.isFinite` rejects `Infinity` and `NaN`.

The same idea appears when computing booking totals:

```js
const totalPaise = rows.reduce((sum, r) => sum + Math.round(Number(r.price) * 100), 0);
const total = (totalPaise / 100).toFixed(2);
```

Summing integers is exact; summing floats accumulates error.

## 8.5 Strings, emails and passwords

- `parseString` **trims** first, then checks length, so `"   "` counts as empty. Max lengths match the column sizes (`name VARCHAR(100)` → `max: 100`, title 200, language 50, city 100). That way the DB never raises `ER_DATA_TOO_LONG`.
- `parseEmail` **lower-cases**, so `Aditya@Example.com` and `aditya@example.com` are the same account. The regex is intentionally simple (something@something.something); fully RFC-compliant email regexes are huge. The real proof that an email exists is a verification email.
- `parsePassword` does **not trim**, because spaces can be part of a password. It checks length in **bytes** for the bcrypt limit.

## 8.6 Domain validation (business rules)

Beyond types, each query module validates domain rules:

| Rule | Where | Response |
|---|---|---|
| `showSeatIds` is a non-empty array, ≤ 10 items, each a positive int | `parseSeatRequest` | 400 |
| Duplicate seat ids removed: `[...new Set(ids)]` | `parseSeatRequest` | — (normalised) |
| All seats belong to the given show: `rows.length !== ids.length` | `lockSeats`, `confirmBooking` | 404 |
| Show exists, hasn't started, and is > 30 min away (for lock) | `assertShowBookable` | 404 / 409 |
| `simulate` is exactly `"success"` or `"failure"` | `parsePaymentRequest` | 400 |
| Admin filter `status` in whitelist | `listBookings` | 400 |
| Date filters: `YYYY-MM-DD` **and** a real calendar date | `parseDate` | 400 |
| `from` ≤ `to` | `listBookings` | 400 |
| `show_time` format + must be in the future | `parseShow`, `createShow` | 400 |
| Show doesn't overlap another on the same screen | `createShow` | 409 |

### The real-date check

```js
const d = new Date(`${value}T00:00:00Z`);
if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value)
  throw httpError(400, `${name} is not a valid date`);
```

The regex accepts `2026-02-31`, and JavaScript would silently roll that over to March 3. Round-tripping through `toISOString()` and comparing catches it, because `"2026-03-03" !== "2026-02-31"`.

## 8.7 Validation lives next to the query

Validation functions are called inside the query modules (e.g. `parseMovie` in `adminMovies.js`), right before the SQL that needs the clean values. Benefits: the query function can't be called with unvalidated input from anywhere, including tests or the sweeper. The cost: it mixes HTTP-flavoured errors (status codes) into the data layer. A larger project might use a schema library (**Zod**, **Joi**, **express-validator**) as middleware at the route level, producing typed objects for controllers.

::: say
"I wrote a small validation module rather than pulling in a library: strict integer parsing that rejects things like `1e3` and `0x10`, range checks up to MySQL's INT max, prices validated in paise to avoid float errors, lengths that match the column sizes, and a 72-byte password limit for bcrypt. Every function returns a clean typed value or throws a 400. In a larger codebase I'd use Zod schemas at the route level."
:::
