# PulsePass — Concert Seat Booking System

A concurrency-safe concert seat booking system with time-limited seat holds, a live interactive seat map, and idempotent simulated payment. It runs as one FastAPI server that serves both the REST API and the frontend.

| Layer | Technology |
|---|---|
| Backend | Python 3.10+ · FastAPI |
| Database | SQLite via the standard-library `sqlite3` module (WAL mode) |
| Frontend | HTML5 · CSS3 · Vanilla JavaScript |
| API docs | Swagger UI (`/docs`) and ReDoc (`/redoc`) |
| Payment | Simulated |

---

## Quick start

```bash
cd concert-seat-booking
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.main:app --reload
```

Then open:

- App: http://127.0.0.1:8000
- Swagger UI: http://127.0.0.1:8000/docs

The database `data/booking.db` is created and seeded automatically on first start. Delete the file to reset all bookings.

### Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `HOLD_SECONDS` | `120` | Seat hold duration in seconds |
| `BOOKING_DB_PATH` | `data/booking.db` | SQLite database location |

Tip: run with `HOLD_SECONDS=15` to watch an expiry happen quickly.

### Run the tests

```bash
python -m pytest tests -v
```

Each test uses a fresh temporary database.

---

## Project structure

```text
concert-seat-booking/
├── backend/
│   ├── main.py                 # App, lifespan (DB init + expiry sweeper), error handler, static mount
│   ├── database.py             # Connections, BEGIN IMMEDIATE transactions, schema init, seed data
│   ├── models.py               # Status enums + SQL schema (tables, constraints, indexes)
│   ├── schemas.py              # Pydantic request/response models (drive Swagger docs)
│   ├── routes/
│   │   ├── concerts.py         # GET /api/concerts, GET /api/concerts/{id}
│   │   ├── seats.py            # GET /api/concerts/{id}/seats
│   │   └── bookings.py         # hold / confirm / get / cancel
│   └── services/
│       ├── booking_service.py  # All booking rules and transactions
│       └── expiry_service.py   # Hold expiry (lazy + background sweeper)
├── frontend/                   # index.html, css/style.css, js/api.js, js/app.js, img/ (concert banners)
├── tests/test_booking.py       # 16 automated tests
├── data/booking.db             # Auto-created at runtime
└── requirements.txt
```

---

## Data model

| Table | Purpose | Key constraints |
|---|---|---|
| `concerts` | Event details | `UNIQUE(name, starts_at)` |
| `seat_categories` | VIP / PREMIUM / STANDARD price per concert | FK → concerts, `UNIQUE(concert_id, name)`, `CHECK price > 0` |
| `seats` | One row per physical seat with live status | FK → concerts, seat_categories, bookings; `UNIQUE(concert_id, row_label, seat_number)`; `CHECK status IN (AVAILABLE, HELD, SOLD)`; a `CHECK` that a non-available seat always has a booking |
| `bookings` | A hold or purchase | `status IN (HELD, CONFIRMED, EXPIRED, CANCELLED)`, `expires_at` timestamp |
| `booking_seats` | Booking ↔ seat link with price snapshot | `PRIMARY KEY(booking_id, seat_id)` |
| `payments` | Simulated payment transactions | `UNIQUE(booking_id)` (one payment per booking, ever), `UNIQUE(reference)` |

Indexes: `seats(concert_id, status)`, `seats(status, hold_expires_at)`, `seats(booking_id)`, `bookings(status, expires_at)`, `booking_seats(seat_id)`.

### Seed data

| Concert | City | VIP | Premium | Standard |
|---|---|---|---|---|
| Neon Nights Live — Aurora Pulse | Mumbai | ₹2,500 | ₹1,500 | ₹800 |
| Midnight Echoes Tour — The Velvet Static | Bengaluru | ₹3,000 | ₹1,800 | ₹950 |
| Electric Monsoon Fest — DJ Raga Wave | New Delhi | ₹2,200 | ₹1,200 | ₹600 |

Each concert has 112 seats: VIP rows A–B (10 each), Premium rows C–E (12 each), Standard rows F–I (14 each). The second and third concerts start with a few SOLD seats. In Neon Nights Live, Premium seats have IDs 21–56.

---

## REST API

| Method | Path | Description | Success | Errors |
|---|---|---|---|---|
| GET | `/api/concerts` | List concerts with per-category price and availability | 200 | — |
| GET | `/api/concerts/{id}` | Single concert | 200 | 404 |
| GET | `/api/concerts/{id}/seats` | Live seat map | 200 | 404 |
| POST | `/api/bookings/hold` | Reserve seats, all-or-nothing | 201 | 400, 404, 409, 422 |
| POST | `/api/bookings/confirm` | Simulated payment, idempotent | 200 | 404, 409, 410 |
| GET | `/api/bookings/{id}` | Booking status | 200 | 404 |
| DELETE | `/api/bookings/{id}` | Release a hold early | 200 | 404, 409 |

Example hold:

```http
POST /api/bookings/hold
{ "concert_id": 1, "seat_ids": [21, 22] }
```

```json
{
  "booking_id": "441a0b55-5bff-4419-9db6-42ef1dab147d",
  "status": "HELD",
  "total_amount": 3000,
  "expires_in": 120,
  "expires_at": "2026-12-25T07:08:44+00:00",
  "seats": [
    { "id": 21, "label": "C1", "category": "PREMIUM", "price": 1500 },
    { "id": 22, "label": "C2", "category": "PREMIUM", "price": 1500 }
  ],
  "...": "..."
}
```

Error responses share one shape:

```json
{ "detail": "Seat(s) C1 are no longer available.", "error": "SEAT_UNAVAILABLE", "seat_ids": [21] }
```

| Status | `error` | When |
|---|---|---|
| 400 | `BOOKING_ERROR` | Duplicate seat IDs in the request |
| 404 | `NOT_FOUND` | Unknown concert or booking, or a seat that doesn't belong to the concert |
| 409 | `SEAT_UNAVAILABLE` | A requested seat is already HELD or SOLD |
| 409 | `INVALID_BOOKING_STATE` | Paying for a cancelled booking, or cancelling a confirmed one |
| 410 | `BOOKING_EXPIRED` | Paying after the hold expired |
| 422 | — | Request validation failed (for example an empty `seat_ids` or more than 10 seats) |

---

## How correctness is guaranteed

1. **No double booking.** Every write runs inside `BEGIN IMMEDIATE`, which takes SQLite's write lock before any reads. Concurrent hold requests are serialised, so the second one sees the seat as HELD and gets **409 Conflict**. The seat update also checks `status = 'AVAILABLE'` and verifies the affected row count, so it acts as a compare-and-set.
2. **All-or-nothing holds.** All requested seats are validated first. If any seat is missing or taken, the transaction rolls back and no seat changes state.
3. **Server-side expiry.** Holds store `expires_at`. Expired holds are released in three places:
   - before every hold, cancel and read, inside the same transaction;
   - in `confirm`, which compares `expires_at` with the server clock and rejects late payments with **410 Gone**, even if the sweeper hasn't run yet;
   - in a background sweeper that runs every 2 seconds, so seats free up even when there is no traffic.
4. **Idempotent payment.** Confirming an already-confirmed booking returns the original result with `already_confirmed: true` and the same `payment_reference`. `payments.booking_id` is `UNIQUE`, so the database itself cannot hold a second payment for a booking.
5. **Server is the source of truth.** The client countdown is only a display. It is computed from the server's `expires_in`, so it doesn't depend on the client's clock, and the server re-checks the time on payment.

---

## Demo walkthrough

| # | Scenario | How to see it |
|---|---|---|
| 1 | Hold two Premium seats for 120 s | Open **Neon Nights Live**, click two Premium seats (row C–E), then **Reserve 2 seats** |
| 2 | ₹3,000 total and live countdown | The sidebar shows `₹3,000` and a ticking `1:59` timer, which turns red in the last 20 s |
| 3 | Pay and seats become SOLD | Click **Pay ₹3,000**, then **Pay** in the checkout modal. A ticket appears and the seats turn grey (SOLD) |
| 4 | Two sessions, same seat | Open the app in two windows (for example a normal and a private window). Select the same seat in both, then click **Reserve** in each. The first succeeds; the second shows a "no longer available" toast with HTTP 409 and the seat flashes red |
| 5 | Expiry releases seats | Reserve seats and wait out the timer (or start with `HOLD_SECONDS=15`). The UI shows "reservation expired", and the seats turn available again for every session |
| 6 | Expired / repeated payment | Expired holds return **410** on confirm. Repeated confirms return the same payment reference without a new payment row. Both are covered by the tests and can be tried in Swagger UI |

The `tests/test_booking.py` suite checks all six scenarios automatically, including a 12-thread race for one seat (exactly one winner, 11 × 409) and an 8-thread race to confirm the same booking (exactly one payment).

---

## Scalability strategy: 50,000 seats and 500,000 users in 10 minutes

That load is roughly **830 users per second** on average, with bursts several times higher in the first minute. Seat writes are the bottleneck: at most 50,000 seats can be sold, but reads (seat map polling) are 100× more frequent.

1. **Move to PostgreSQL with row-level locking.** SQLite allows only one writer at a time. In PostgreSQL, a hold becomes `UPDATE seats SET status='HELD' ... WHERE id = ANY($1) AND status='AVAILABLE' RETURNING id` (or `SELECT ... FOR UPDATE SKIP LOCKED`). Writers then lock only the rows they touch, so thousands of holds on different seats run in parallel. Keep the same all-or-nothing transaction and the `UNIQUE(booking_id)` payment guard, and use partitioning by `concert_id` plus read replicas.
2. **Use Redis for hot seat state and atomic holds.** Keep seat status in Redis per concert/section and run holds as a Lua script that checks and sets all requested seats atomically with a TTL equal to the hold window. Expiry then happens automatically through the TTL. The database stays the durable record, updated asynchronously or on confirm.
3. **Add a virtual waiting room with admission control.** Put users in a FIFO queue at the CDN or edge (signed, time-limited tokens) and admit only as many as the booking tier can handle, for example 2,000 active shoppers per minute. This turns a 500k stampede into a steady flow, keeps latency predictable and blocks bots.
4. **Serve reads from the edge and push updates instead of polling.** Cache the seat map at the CDN for about 1 s, or as compact per-section bitmaps (50k seats ≈ 6 KB). Push deltas over WebSockets or Server-Sent Events through a pub/sub fan-out tier, so 500k clients don't poll the database. Static assets go on the CDN.
5. **Scale stateless API workers horizontally behind a load balancer.** Run FastAPI on Kubernetes with autoscaling on CPU and request rate. Shard holds by concert or section so contention stays local, and add per-user and per-IP rate limits and a maximum seats-per-user rule.
6. **Make payment asynchronous and idempotent, with observability.** Accept confirmations with an `Idempotency-Key` header, process payment-gateway callbacks through a durable queue (Kafka or SQS) with an outbox pattern, and use a scheduled job as a backstop for releasing expired holds. Load-test the full 500k-user/10-minute scenario beforehand (k6 or Locust) and watch p99 hold latency, 409 rate, queue depth and lock waits on dashboards with alerts.
