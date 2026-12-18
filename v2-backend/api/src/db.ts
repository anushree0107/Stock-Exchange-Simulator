import { Pool } from "pg";

export const pgPool = new Pool({
  user: process.env.PG_USER || "your_user",
  host: process.env.PG_HOST || "localhost",
  database: process.env.PG_DATABASE || "my_database",
  password: process.env.PG_PASSWORD || "your_password",
  port: Number(process.env.PG_PORT || 55432),
  max: Number(process.env.PG_POOL_MAX || 10),
});

pgPool.on("error", (err) => {
  console.error("[api-db] Unexpected PostgreSQL pool error:", err.message);
});
