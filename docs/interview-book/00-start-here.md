# Start here

::: lead
This book explains how your movie booking backend is built and works, chapter by chapter, in the order an interviewer usually asks about it. Each chapter starts with the general concept and then shows the exact file and lines in your project that implement it.
:::

## How to use this book tonight

You have limited time, so read in this order:

1. **This chapter**: the 2-minute pitch and the 30-second version. Practise saying them out loud.
2. **Chapter 1 (Architecture)** and **Chapter 11 (Booking flow)**. These two let you draw the whole system on a whiteboard.
3. **Chapter 10 (Concurrency)**. This is the most impressive part of your project and the most likely deep-dive. If you only master one hard topic, make it this one.
4. **Chapters 6 and 7 (Authentication, Authorization)**. These are asked in almost every backend interview.
5. **Chapter 20 (Q&A bank)**. Read the questions, cover the answers, and answer them yourself.
6. **Chapter 18 (Limitations)**. Interviewers respect a candidate who knows the weak points of their own work. Knowing these turns a trap question into a strong answer.
7. Everything else, as time allows. **Chapter 21** is a one-page cheat sheet for the morning.

Callout boxes are used throughout:

::: tip
How to steer an answer, or what the interviewer is really testing.
:::

::: say
A ready-made sentence you can say almost word for word.
:::

::: gotcha
A real weakness or subtle detail in this codebase that you should know before someone else points it out.
:::

## The project in one paragraph

**Marquee** is a movie ticket booking system. Users browse movies, filter cinemas and showtimes by city, pick seats on a live seat map, hold them for 5 minutes, confirm the booking, and pay within 10 minutes. An admin can manage movies and shows and see bookings, revenue and occupancy reports. The backend is a **Node.js + Express 5 REST API** over **MySQL 8 (InnoDB)**, with **JWT authentication**, **bcrypt password hashing**, **role-based authorization**, **centralised validation and error handling**, **rate limiting**, and, most importantly, **transaction- and row-lock-based concurrency control** so that two people can never book the same seat. The frontend is a **React 19 single-page app** built with Vite, which talks to the API over JSON using `fetch`.

## The 2-minute pitch

::: say
"I built a movie ticket booking backend in Node.js with Express 5 and MySQL. The core problem in any booking system is **double booking**: two people clicking the same seat at the same moment. I solved it at the database level.

Booking is a three-step flow. First, the user **locks** seats: the server opens a transaction, takes row-level locks on those seat rows with `SELECT … FOR UPDATE`, checks they're free, and marks them locked for 5 minutes. Second, the user **confirms**, which creates a pending booking and extends the hold to a 10-minute payment window. Third, they **pay**. Payment success marks the seats booked, while failure or expiry cancels the booking and frees the seats.

Expiry is handled two ways. Every read checks `locked_until > NOW()`, so an expired hold is treated as free immediately, and a background sweeper cleans up expired rows every minute using `FOR UPDATE SKIP LOCKED`, so it never blocks live users. As a last line of defence there's a `UNIQUE` constraint so one seat can only ever belong to one booking.

Around that I built JWT auth with bcrypt, including a fix for a timing attack that leaked which emails were registered. There's role-based access with an admin guard, a central validation layer and error handler that maps MySQL errors to clean HTTP codes, and rate limiting on login and register. Admins can manage movies and shows. Show creation checks for overlapping time slots on the same screen and generates the per-show seat rows in the same transaction. I wrote race-condition test scripts that fire 20 concurrent lock requests at one seat and confirm exactly one user wins."
:::

## The 30-second version

::: say
"It's a booking API in Express and MySQL. The interesting part is concurrency: seats are locked with row-level `SELECT FOR UPDATE` inside transactions, holds expire by timestamp, a background sweeper cleans up with `SKIP LOCKED`, and a unique constraint guarantees no seat is ever sold twice. It has JWT auth, admin roles, validation, rate limiting and a React frontend."
:::

## Numbers worth memorising

| Thing | Value | Where |
|---|---|---|
| Seat hold after lock | 5 minutes | `LOCK_MINUTES` in `src/queries/bookings.js` |
| Payment window after confirm | 10 minutes | `PAYMENT_WINDOW_MINUTES` |
| Max seats per request | 10 | `MAX_SEATS_PER_REQUEST` |
| Booking cut-off before show | 30 minutes | `BOOKING_CUTOFF_MINUTES` |
| Sweeper interval | 60 seconds | `SWEEP_INTERVAL_MS` in `src/utils/expirySweeper.js` |
| bcrypt cost factor | 10 (2^10 = 1024 rounds) | `SALT_ROUNDS` in `authController.js` |
| Min password length | 8 characters | `MIN_PASSWORD_LENGTH` |
| Max password size | 72 bytes (bcrypt limit) | `PASSWORD_MAX_BYTES` in `validate.js` |
| JWT lifetime | 1 hour (default) | `JWT_EXPIRES_IN` |
| Login rate limit | 10 failed attempts / 15 min / IP | `rateLimit.js` |
| Register rate limit | 10 attempts / hour / IP | `rateLimit.js` |
| DB connection pool | 10 connections | `db/db.js` |
| Transaction isolation | READ COMMITTED | `src/utils/transaction.js` |
| Tables | 11 | `db/schema.sql` |
| Admin bookings page size | 50 default, 200 max | `adminReports.js` |
