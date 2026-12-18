import { performance } from "perf_hooks";
import { Orderbook } from "./trade/Orderbook";

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(
    sorted.length - 1,
    Math.floor(sorted.length * p)
  );
  return sorted[idx];
}

function report(name: string, count: number, elapsedMs: number, latenciesUs: number[], extra?: string) {
  latenciesUs.sort((a, b) => a - b);
  const throughput = Math.round((count / elapsedMs) * 1000);
  console.log(`\n--- ${name} ---`);
  console.log(`Operations : ${count.toLocaleString()}${extra ? ` (${extra})` : ""}`);
  console.log(`Total time : ${elapsedMs.toFixed(1)} ms`);
  console.log(`Throughput : ${throughput.toLocaleString()} ops/sec`);
  console.log(
    `Latency    : p50=${percentile(latenciesUs, 0.5).toFixed(2)} µs | p95=${percentile(latenciesUs, 0.95).toFixed(2)} µs | p99=${percentile(latenciesUs, 0.99).toFixed(2)} µs`
  );
}

// 1. Orderbook matching benchmark
function runMatchingBenchmark() {
  const TOTAL_ORDERS = 50_000;
  const orderbook = new Orderbook("TATA", [], [], 0, 1000);
  const latenciesUs: number[] = [];
  let totalFills = 0;

  const start = performance.now();
  for (let i = 0; i < TOTAL_ORDERS; i++) {
    const side: "buy" | "sell" = i % 2 === 0 ? "buy" : "sell";
    const price = 1000 + Math.floor((Math.random() - 0.5) * 20);
    const qty = 1 + Math.floor(Math.random() * 5);
    const userId = ((i % 10) + 1).toString();

    const t0 = performance.now();
    const { fills } = orderbook.addOrder({
      price,
      quantity: qty,
      orderId: `bench-${i}`,
      filled: 0,
      side,
      userId,
    });
    const t1 = performance.now();
    latenciesUs.push((t1 - t0) * 1000);
    totalFills += fills.length;
  }
  const elapsedMs = performance.now() - start;
  report(
    "1. Orderbook Matching (Price-Time Priority + BigInt Fixed-Point)",
    TOTAL_ORDERS,
    elapsedMs,
    latenciesUs,
    `${totalFills.toLocaleString()} trades`
  );
}

// 2. O(1) Cancellation benchmark
function runCancellationBenchmark() {
  const TOTAL_CANCELS = 10_000;
  const orderbook = new Orderbook("TATA", [], [], 0, 1000);
  const ids: { id: string; userId: string }[] = [];

  for (let i = 0; i < TOTAL_CANCELS; i++) {
    const id = `c-${i}`;
    const userId = ((i % 20) + 1).toString();
    orderbook.addOrder({
      price: 900 + (i % 100),
      quantity: 2,
      orderId: id,
      filled: 0,
      side: "buy",
      userId,
    });
    ids.push({ id, userId });
  }

  const latenciesUs: number[] = [];
  const start = performance.now();
  for (const { id, userId } of ids) {
    const t0 = performance.now();
    orderbook.cancelOrder(id, userId);
    const t1 = performance.now();
    latenciesUs.push((t1 - t0) * 1000);
  }
  const elapsedMs = performance.now() - start;
  report("2. Order Cancellation (O(1) Indexed Unlink)", TOTAL_CANCELS, elapsedMs, latenciesUs);
}

// 3. Depth snapshot benchmark
function runDepthBenchmark() {
  const DEPTH_CALLS = 10_000;
  const orderbook = new Orderbook("TATA", [], [], 0, 1000);
  for (let i = 0; i < 1000; i++) {
    orderbook.addOrder({
      price: 900 + (i % 50),
      quantity: 1,
      orderId: `db-${i}`,
      filled: 0,
      side: "buy",
      userId: "1",
    });
    orderbook.addOrder({
      price: 1000 + (i % 50),
      quantity: 1,
      orderId: `da-${i}`,
      filled: 0,
      side: "sell",
      userId: "2",
    });
  }

  const latenciesUs: number[] = [];
  const start = performance.now();
  for (let i = 0; i < DEPTH_CALLS; i++) {
    const t0 = performance.now();
    orderbook.getDepth();
    const t1 = performance.now();
    latenciesUs.push((t1 - t0) * 1000);
  }
  const elapsedMs = performance.now() - start;
  report("3. Aggregated Depth Query (100 price levels, 2,000 orders)", DEPTH_CALLS, elapsedMs, latenciesUs);
}

// 4. Concurrent order submission stress benchmark (async batching)
async function runConcurrentSubmissionBenchmark() {
  const CONCURRENT_CLIENTS = 50;
  const ORDERS_PER_CLIENT = 400; // 20,000 concurrent submissions
  const orderbook = new Orderbook("TATA", [], [], 0, 1000);
  const latenciesUs: number[] = [];

  const start = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENT_CLIENTS }, async (_, clientIdx) => {
      for (let j = 0; j < ORDERS_PER_CLIENT; j++) {
        const t0 = performance.now();
        orderbook.addOrder({
          price: 1000 + ((clientIdx + j) % 15) - 7,
          quantity: 1 + (j % 3),
          orderId: `conc-${clientIdx}-${j}`,
          filled: 0,
          side: (clientIdx + j) % 2 === 0 ? "buy" : "sell",
          userId: String((clientIdx % 10) + 1),
        });
        const t1 = performance.now();
        latenciesUs.push((t1 - t0) * 1000);
        if (j % 50 === 0) {
          await Promise.resolve(); // Yield to simulate concurrent async arrivals
        }
      }
    })
  );
  const elapsedMs = performance.now() - start;
  report(
    `4. Concurrent Submissions (${CONCURRENT_CLIENTS} async clients x ${ORDERS_PER_CLIENT} orders)`,
    CONCURRENT_CLIENTS * ORDERS_PER_CLIENT,
    elapsedMs,
    latenciesUs
  );
}

async function main() {
  console.log("=== Exchange Performance & Scalability Benchmark ===");
  runMatchingBenchmark();
  runCancellationBenchmark();
  runDepthBenchmark();
  await runConcurrentSubmissionBenchmark();
}

main();
