# SecureSeat (CricNexus): high-concurrency ticketing with biometric anti-scalping

[![CI](https://github.com/Saksham367/Secure-Seat-/actions/workflows/ci.yml/badge.svg)](https://github.com/Saksham367/Secure-Seat-/actions/workflows/ci.yml)

SecureSeat is a full-stack cricket ticketing platform built for the moment a big match goes on sale and thousands of fans click the same seats at once. It guarantees that **no seat is ever sold twice**. Each ticket is **bound to the buyer's face**, so a resold ticket fails verification at the gate.

## Results

| Check | Result |
| --- | --- |
| 10,000 users lock **the same seat** at once (autocannon, 200 connections) | **1** success, 9,999 × `409`, 0 errors |
| 10,000 users lock random seats among 2,000 | successful locks = distinct seats requested = locks in Redis (1,989): **zero duplicate allocations** |
| Throughput / latency on a 2-vCPU VM (API, Postgres, Redis and load generator all on that VM) | ~1,000 req/s, p50 ~175 ms, p99 289–492 ms |
| Automated tests (Jest + Supertest, real Postgres + Redis) | 19 passing, run in CI on every push |
| Dynamic price quote on the full seeded dataset (275,200 seats) | 1.2 ms |

To reproduce: `cd backend && npm test && npm run loadtest`. See [Testing](#testing).

## Architecture

```
 React + Three.js (3D stadium, webcam)                 Gate staff (Security portal)
            │  REST + JWT cookie                                │
            ▼                                                   ▼
 ┌──────────────────────── Node.js / Express ──────────────────────────┐
 │  lock-seat ──► Redis  SET seat_lock:{match}:{seat} {user} NX PX 600000│
 │  create-order ─► pricing.quoteSeat (occupancy-based surge)           │
 │  confirm ──► owner check ─► payment check ─► AI embedding ─► INSERT  │
 │                                   (partial UNIQUE indexes = last guard)│
 └───────┬─────────────────────────────┬───────────────────────────────┘
         ▼                             ▼
   PostgreSQL + pgvector        Python FastAPI AI service
   tickets, payments,           YuNet face detection + SFace 128-d embedding,
   vector(128) embeddings       cosine similarity >= 0.70 = match
```

## How double-booking is prevented

There are two independent layers, so one failing doesn't let a seat be sold twice.

1. **Atomic Redis lock.** Selecting a seat runs `SET seat_lock:{match}:{seat} {userId} NX PX 600000`, a single atomic command. When 10,000 requests arrive together, exactly one wins and the others get `409`. Release and extend are **Lua scripts that check the owner first**, so a user whose lock expired can never delete or extend the lock now held by someone else. A test covers this race. (`src/services/seatLock.js`)
2. **Database constraints.** Partial unique indexes on `Tickets(match_id, seat_id)` and on `Tickets(payment_id)`, both limited to active tickets, mean that even if a lock expired at the worst possible moment, Postgres rejects a second ticket for the seat or for the same payment. The API maps that error (`23505`) to `409`.

Confirming a booking also checks that the user **still holds the lock**, that the payment is **completed, belongs to them, and was created for this exact seat**, and that the photo actually contains a face.

## Demand-based dynamic pricing

```
price = base_price × admin_factor × surge(occupancy)

surge = 1                                  if occupancy ≤ 50%
surge = 1 + (occupancy − 0.5) / 0.5 × 0.5  rising linearly to 1.5× when sold out
```

`occupancy` is the share of the stand's seats that are already sold or reserved for that match. The server always computes the price. The checkout amount the client submits is only accepted if it matches, so a tampered request returns `409` with the expected price. (`src/services/pricing.js`)

## Biometric anti-scalping

- **At checkout**, the webcam photo goes to the Python service. **YuNet** detects and aligns the face, and **SFace** produces a 128-dimensional embedding, which is stored in Postgres as a `pgvector` `vector(128)`.
- **At the gate**, security staff take a live photo. The service embeds it and compares it to the stored vector with cosine similarity. A score of 0.70 or higher means a match.
- Biometric data can only be read by the `Security` and `Admin` roles.

## Security hardening in this version

- The ticket-verification endpoint, which returns face embeddings, was readable by any logged-in user. It now requires the `Security` or `Admin` role.
- The payment flow wrote full request bodies, including card numbers and CVVs, to log files and stored CVVs in the database. Now only the last four card digits are stored, and nothing sensitive is logged.
- A single completed payment could previously be reused for multiple tickets. A unique index plus a seat-binding check now prevent that.
- If the AI service was down, checkout previously fell back to a random embedding, which meant a ticket bound to no one. It now returns `503` unless `ALLOW_FAKE_EMBEDDINGS=true` is set for local demos.
- Committed `node_modules`, Python bytecode and debug logs were removed from the repo. Postgres TLS is now configurable (`PGSSL`).

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Vite, Three.js / React Three Fiber (3D stadium), react-webcam, Tailwind |
| Booking API | Node.js 22, Express, JWT auth, role-based access (User / Admin / Security) |
| Data | PostgreSQL 16 + pgvector, Redis 7 |
| AI service | Python, FastAPI, OpenCV (YuNet + SFace ONNX models) |
| Ops | Docker Compose, GitHub Actions CI (tests + load test against real Postgres/Redis) |

## Run it

### Docker (everything)

```bash
docker compose up --build -d
docker compose run --rm backend node src/config/seedSeats.js   # schema + 3 stadiums, 15 matches, 275K seats
open http://localhost:5173
```

### Local development

```bash
# Postgres (with pgvector) and Redis running locally, then:
cd backend && cp .env.example .env && npm install && npm run seed && npm run dev
cd ai-service && pip install -r requirements.txt && uvicorn app.main:app --port 8000
cd frontend && npm install && npm run dev
```

## Testing

```bash
cd backend
TEST_DATABASE_URL=postgres://postgres@localhost:5432/secureseat_test \
TEST_REDIS_URL=redis://localhost:6379 npm test        # 19 tests
TEST_DATABASE_URL=... TEST_REDIS_URL=... npm run loadtest  # 10K-request race, asserts zero duplicates
```

The tests reset the target database, so use a scratch database. They cover the 1,000-way and 500-way lock races, owner-checked release after expiry, the full checkout path, payment reuse and payment theft, price tampering, surge pricing at 75% occupancy, database-level race protection, role checks on biometric data, and card-data storage.

## API (main endpoints)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/bookings/lock-seat` | User | Lock a seat for checkout (10 min) |
| POST | `/api/bookings/release-seat` | User | Give the seat back |
| GET | `/api/matches/:id/seat-price/:seatId` | Public | Current price with occupancy and surge breakdown |
| POST | `/api/payments/create-order` | User | Create a payment at the server-computed price |
| POST | `/api/payments/verify-payment` | User | Complete a test-gateway payment |
| POST | `/api/bookings/confirm` | User | Bind face embedding and issue the ticket |
| GET | `/api/security/ticket/:id` | Security/Admin | Ticket and embedding for gate verification |
| GET | `/api/health` | Public | Postgres and Redis health |

The payment gateway is a test gateway and moves no real money. Swapping in Razorpay or Stripe only changes `paymentController.js`.
