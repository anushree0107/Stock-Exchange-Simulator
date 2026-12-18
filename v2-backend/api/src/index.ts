import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import { pgPool } from "./db";
import { RedisManager } from "./RedisManager";
import { depthRouter } from "./routes/depth";
import { klineRouter } from "./routes/kline";
import { orderRouter } from "./routes/order";
import { tickersRouter } from "./routes/ticker";
import { tradesRouter } from "./routes/trades";
import { sendError } from "./validation";

export const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/health", async (_req, res) => {
  const redisOk = RedisManager.getInstance().isHealthy();
  let dbOk = false;
  try {
    await pgPool.query("SELECT 1");
    dbOk = true;
  } catch {
    dbOk = false;
  }
  const healthy = redisOk && dbOk;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    redis: redisOk ? "connected" : "disconnected",
    postgres: dbOk ? "connected" : "disconnected",
  });
});

app.use("/api/v1/order", orderRouter);
app.use("/api/v1/depth", depthRouter);
app.use("/api/v1/trades", tradesRouter);
app.use("/api/v1/klines", klineRouter);
app.use("/api/v1/tickers", tickersRouter);

// Global error handler for malformed JSON or unhandled route errors
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err?.type === "entity.parse.failed") {
    return sendError(res, 400, "INVALID_JSON", "Malformed JSON request body.");
  }
  return sendError(
    res,
    500,
    "INTERNAL_ERROR",
    err?.message || "Internal server error"
  );
});

const PORT = Number(process.env.PORT || 3000);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[api] Server listening on port ${PORT}`);
  });
}
