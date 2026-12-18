import { Pool } from "pg";
import { createClient } from "redis";
import { DbMessage } from "./types";

const pgPool = new Pool({
  user: process.env.PG_USER || "your_user",
  host: process.env.PG_HOST || "localhost",
  database: process.env.PG_DATABASE || "my_database",
  password: process.env.PG_PASSWORD || "your_password",
  port: Number(process.env.PG_PORT || 55432),
  max: Number(process.env.PG_POOL_MAX || 10),
});

async function persistMessage(data: DbMessage) {
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");

    if (data.type === "TRADE_ADDED") {
      const timestamp = new Date(data.data.timestamp);

      await client.query(
        `INSERT INTO trades (trade_id, market, price, quantity, quote_quantity, is_buyer_maker, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (market, trade_id) DO NOTHING`,
        [
          Number(data.data.id),
          data.data.market,
          data.data.price,
          data.data.quantity,
          data.data.quoteQuantity,
          data.data.isBuyerMaker,
          timestamp,
        ]
      );

      await client.query(
        `INSERT INTO tata_prices (time, price, volume, currency_code)
         VALUES ($1, $2, $3, $4)`,
        [timestamp, data.data.price, data.data.quantity, data.data.market]
      );
    } else if (data.type === "ORDER_UPDATE") {
      const d = data.data as any;
      if (d.price !== undefined && d.quantity !== undefined) {
        await client.query(
          `INSERT INTO orders (order_id, market, user_id, side, price, quantity, executed_qty, status, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
           ON CONFLICT (order_id) DO UPDATE SET
             executed_qty = EXCLUDED.executed_qty,
             status = COALESCE(EXCLUDED.status, orders.status),
             updated_at = NOW()`,
          [
            d.orderId,
            d.market || "UNKNOWN",
            d.userId || null,
            d.side || null,
            d.price,
            d.quantity,
            d.executedQty,
            d.status || "OPEN",
          ]
        );
      } else {
        await client.query(
          `UPDATE orders
           SET executed_qty = CASE WHEN $3 = 'CANCELLED' THEN $2 ELSE executed_qty + $2 END,
               status = COALESCE(
                 $3,
                 CASE WHEN executed_qty + $2 >= quantity THEN 'FILLED' ELSE 'PARTIALLY_FILLED' END
               ),
               updated_at = NOW()
           WHERE order_id = $1`,
          [d.orderId, d.executedQty, d.status || null]
        );
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const redisClient = createClient({
    url: process.env.REDIS_URL || "redis://localhost:6379",
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
    },
  });

  redisClient.on("error", (err) => {
    console.error("[db-worker] Redis error:", err.message);
  });

  await redisClient.connect();
  console.log("[db-worker] Connected to Redis and PostgreSQL/TimescaleDB");

  while (true) {
    try {
      // Blocking pop avoids busy-loop CPU spin
      const response = await redisClient.brPop("db_processor", 0);
      if (!response) continue;

      const data: DbMessage = JSON.parse(response.element);
      await persistMessage(data);
    } catch (err: any) {
      console.error("[db-worker] Failed to process message:", err?.message);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

main().catch((err) => {
  console.error("[db-worker] Fatal error:", err);
  process.exit(1);
});
