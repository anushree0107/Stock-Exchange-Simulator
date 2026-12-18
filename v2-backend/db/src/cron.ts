import { Pool } from "pg";

const pool = new Pool({
  user: process.env.PG_USER || "your_user",
  host: process.env.PG_HOST || "localhost",
  database: process.env.PG_DATABASE || "my_database",
  password: process.env.PG_PASSWORD || "your_password",
  port: Number(process.env.PG_PORT || 55432),
});

async function refreshViews() {
  for (const view of ["klines_1m", "klines_1h", "klines_1w"]) {
    try {
      // Continuous aggregates refresh via TimescaleDB API; fallback to standard REFRESH
      await pool.query(`CALL refresh_continuous_aggregate('${view}', NULL, NULL)`);
    } catch {
      await pool.query(`REFRESH MATERIALIZED VIEW ${view}`);
    }
  }
  console.log(`[db-cron] Refreshed kline views at ${new Date().toISOString()}`);
}

refreshViews().catch((err) =>
  console.error("[db-cron] Initial refresh error:", err?.message)
);

setInterval(() => {
  refreshViews().catch((err) =>
    console.error("[db-cron] Refresh error:", err?.message)
  );
}, Number(process.env.REFRESH_INTERVAL_MS || 10000));
