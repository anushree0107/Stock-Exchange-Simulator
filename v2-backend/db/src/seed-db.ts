import { Client } from "pg";

const client = new Client({
  user: process.env.PG_USER || "your_user",
  host: process.env.PG_HOST || "localhost",
  database: process.env.PG_DATABASE || "my_database",
  password: process.env.PG_PASSWORD || "your_password",
  port: Number(process.env.PG_PORT || 55432),
});

async function createKlineView(
  viewName: string,
  bucketInterval: string,
  startOffset: string,
  endOffset: string,
  scheduleInterval: string
) {
  try {
    await client.query(`
      CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName}
      WITH (timescaledb.continuous) AS
      SELECT
        time_bucket('${bucketInterval}', time) AS bucket,
        first(price, time) AS open,
        max(price) AS high,
        min(price) AS low,
        last(price, time) AS close,
        COALESCE(sum(volume), 0) AS volume,
        currency_code
      FROM tata_prices
      GROUP BY bucket, currency_code
      WITH NO DATA;
    `);
    await client.query(`
      SELECT add_continuous_aggregate_policy('${viewName}',
        start_offset => INTERVAL '${startOffset}',
        end_offset => INTERVAL '${endOffset}',
        schedule_interval => INTERVAL '${scheduleInterval}',
        if_not_exists => TRUE
      );
    `);
  } catch (err: any) {
    console.warn(
      `Falling back to standard materialized view for ${viewName}:`,
      err?.message
    );
    await client.query(`
      CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName} AS
      SELECT
        time_bucket('${bucketInterval}', time) AS bucket,
        first(price, time) AS open,
        max(price) AS high,
        min(price) AS low,
        last(price, time) AS close,
        COALESCE(sum(volume), 0) AS volume,
        currency_code
      FROM tata_prices
      GROUP BY bucket, currency_code;
    `);
  }
}

async function initializeDB() {
  await client.connect();

  await client.query(`CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE;`);

  // Price ticks hypertable
  await client.query(`
    CREATE TABLE IF NOT EXISTS "tata_prices" (
      time          TIMESTAMPTZ NOT NULL,
      price         NUMERIC(20, 8) NOT NULL,
      volume        NUMERIC(20, 8) NOT NULL DEFAULT 0,
      currency_code VARCHAR(20) NOT NULL
    );
    SELECT create_hypertable('tata_prices', 'time', if_not_exists => TRUE);
    CREATE INDEX IF NOT EXISTS idx_tata_prices_symbol_time
      ON tata_prices (currency_code, time DESC);
  `);

  // Durable trades table
  await client.query(`
    CREATE TABLE IF NOT EXISTS "trades" (
      id             BIGSERIAL PRIMARY KEY,
      trade_id       BIGINT NOT NULL,
      market         VARCHAR(20) NOT NULL,
      price          NUMERIC(20, 8) NOT NULL,
      quantity       NUMERIC(20, 8) NOT NULL,
      quote_quantity NUMERIC(20, 8) NOT NULL,
      is_buyer_maker BOOLEAN NOT NULL,
      timestamp      TIMESTAMPTZ NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_market_trade_id
      ON trades (market, trade_id);
    CREATE INDEX IF NOT EXISTS idx_trades_market_timestamp
      ON trades (market, timestamp DESC);
  `);

  // Durable orders table
  await client.query(`
    CREATE TABLE IF NOT EXISTS "orders" (
      order_id     VARCHAR(64) PRIMARY KEY,
      market       VARCHAR(20) NOT NULL,
      user_id      VARCHAR(64),
      side         VARCHAR(8),
      price        NUMERIC(20, 8),
      quantity     NUMERIC(20, 8),
      executed_qty NUMERIC(20, 8) NOT NULL DEFAULT 0,
      status       VARCHAR(24) NOT NULL DEFAULT 'OPEN',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_orders_user_market
      ON orders (user_id, market);
    CREATE INDEX IF NOT EXISTS idx_orders_market_status
      ON orders (market, status);
  `);

  await createKlineView("klines_1m", "1 minute", "1 day", "10 seconds", "10 seconds");
  await createKlineView("klines_1h", "1 hour", "30 days", "1 minute", "1 minute");
  await createKlineView("klines_1w", "1 week", "365 days", "1 hour", "1 hour");

  await client.end();
  console.log("Database schema, indexes, hypertable, and kline views initialized");
}

initializeDB().catch((err) => {
  console.error("Failed to initialize database:", err);
  process.exit(1);
});
