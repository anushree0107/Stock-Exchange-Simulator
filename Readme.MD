# Real-Time Stock Exchange Simulator

A multi-service, real-time stock exchange simulator engineered with **Node.js, TypeScript, Express, Redis, WebSockets, PostgreSQL/TimescaleDB, and Next.js**. The system decouples deterministic, low-latency in-memory order matching from durable time-series storage and real-time WebSocket fan-out.

---

## System Architecture

```
Next.js Frontend (:3002) ──REST──> API Server (Express :3000) ──Redis LPUSH──> Matching Engine (In-Memory + WAL)
        ▲                                    ▲                                       │               │
        │                          Pub/Sub (UUID + Timeout)                 Pub/Sub (depth/trade/ticker)   LPUSH
        └───────WebSocket (:3001)──── WS Fan-Out Server <────────────────────────────┘               │
                                                                                                     ▼
                                                                                     DB Worker (BRPOP + Tx) ──> TimescaleDB
```

### Core Engineering Highlights
- **Deterministic Matching Engine (`v2-backend/engine`)**:
  - Price-level `Map<bigint, PriceLevel>` with FIFO doubly-linked lists, binary-search sorted price arrays, and `O(1)` indexed order lookup/cancellation (`orderIndex`).
  - Exact `BigInt` fixed-point arithmetic (`10^8` scale) eliminating IEEE-754 floating-point drift on fills, reservations, and price-improvement refunds.
  - Strict price-time priority, partial-fill accounting, self-trade prevention, and ownership-enforced order cancellation.
  - Append-only JSONL write-ahead event log (`EventLog.ts`) + atomic rename snapshots (`snapshot.json.tmp` → `snapshot.json`) for deterministic crash recovery without duplicate trades.
- **Reliable Messaging & API (`v2-backend/api`)**:
  - Blocking Redis `BRPOP` consumers (no CPU busy-loops), `crypto.randomUUID()` request-reply channels, `await subscribe` before `lPush` (race-free), configurable request timeouts (`504`), Redis disconnect fast-fail (`503`), DLQ (`messages:dlq`), and `Idempotency-Key` deduplication.
  - Input validation, structured `{ error: { code, message } }` responses, `GET /health`, paginated `/api/v1/trades`, symbol-filtered `/api/v1/klines` (`1m`/`1h`/`1w`), and `/api/v1/tickers`.
- **Time-Series Storage (`v2-backend/db`)**:
  - TimescaleDB hypertable (`tata_prices`), `trades` & `orders` tables with composite indexes, continuous aggregate kline views, and transactional `BEGIN`/`COMMIT` persistence.
- **Real-Time WebSocket & Frontend (`v2-backend/ws`, `v2-backend/frontend`)**:
  - Reference-counted Redis Pub/Sub fan-out with WebSocket ping/pong heartbeats.
  - Auto-reconnecting `SignalingManager` with exponential backoff, automatic re-subscription, and snapshot resync on reconnect.
  - Live `Depth`, `Trades`, `MarketBar`, and `SwapUI` connected directly to this application's own backend (`exchange-proxy/` is strictly an optional external Backpack proxy).

---

## Verified Benchmarks (`v2-backend/engine`)

Run via `npm run benchmark` inside `v2-backend/engine`:

| Workload | Operations | Throughput | p50 Latency | p95 Latency | p99 Latency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Orderbook Matching** (50K limit orders, ~33K fills) | 50,000 | **~301,283 ops/sec** | 2.20 µs | 5.70 µs | 10.90 µs |
| **Order Cancellation** (`O(1)` indexed unlink) | 10,000 | **~617,822 ops/sec** | 0.90 µs | 1.50 µs | 3.40 µs |
| **Aggregated Depth Query** (100 levels, 2K orders) | 10,000 | **~63,225 ops/sec** | 13.50 µs | 25.60 µs | 40.30 µs |
| **Concurrent Submissions** (50 async clients × 400) | 20,000 | **~342,602 ops/sec** | 2.20 µs | 4.30 µs | 7.80 µs |

---

## Running with Docker Compose

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Start the entire stack (TimescaleDB, Redis, Engine, API, WebSocket, DB Worker, Frontend):
   ```bash
   docker-compose up --build
   ```
   - API: `http://localhost:3000` (`GET /health`)
   - WebSocket: `ws://localhost:3001`
   - Frontend: `http://localhost:3002`

---

## Running Automated Tests

```bash
# Matching engine, reliability, WAL/snapshot recovery & integration tests
cd v2-backend/engine && npx vitest run

# API RedisManager timeout/reconnect & validation tests
cd v2-backend/api && npx vitest run

# WebSocket SubscriptionManager fan-out & deduplication tests
cd v2-backend/ws && npx vitest run
```
