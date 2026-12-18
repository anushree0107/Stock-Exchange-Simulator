import { Router } from "express";
import { pgPool } from "../db";
import {
  parsePagination,
  parseTimestampParam,
  sendError,
  validateMarket,
} from "../validation";

export const klineRouter = Router();

const INTERVAL_VIEWS: Record<string, string> = {
  "1m": "klines_1m",
  "1h": "klines_1h",
  "1w": "klines_1w",
};

klineRouter.get("/", async (req, res) => {
  const rawSymbol = req.query.symbol ?? req.query.market;
  const interval = String(req.query.interval || "");

  const marketCheck = validateMarket(rawSymbol);
  if (!marketCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", marketCheck.error!);
  }

  const viewName = INTERVAL_VIEWS[interval];
  if (!viewName) {
    return sendError(
      res,
      400,
      "VALIDATION_ERROR",
      `Invalid interval "${interval}". Supported intervals: 1m, 1h, 1w.`
    );
  }

  const startCheck = parseTimestampParam(req.query.startTime, "startTime");
  if (!startCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", startCheck.error!);
  }

  const endCheck = parseTimestampParam(req.query.endTime, "endTime");
  if (!endCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", endCheck.error!);
  }

  if (startCheck.data!.getTime() > endCheck.data!.getTime()) {
    return sendError(
      res,
      400,
      "VALIDATION_ERROR",
      "startTime must be less than or equal to endTime."
    );
  }

  const { limit, offset } = parsePagination(req.query, 500, 2000);

  try {
    const query = `
      SELECT bucket, open, high, low, close, volume, currency_code
      FROM ${viewName}
      WHERE currency_code = $1
        AND bucket >= $2
        AND bucket <= $3
      ORDER BY bucket ASC
      LIMIT $4 OFFSET $5
    `;

    const result = await pgPool.query(query, [
      marketCheck.data!,
      startCheck.data!,
      endCheck.data!,
      limit,
      offset,
    ]);

    return res.status(200).json(
      result.rows.map((x) => ({
        open: String(x.open),
        high: String(x.high),
        low: String(x.low),
        close: String(x.close),
        volume: String(x.volume ?? "0"),
        quoteVolume: "0",
        start: new Date(x.bucket).toISOString(),
        end: new Date(x.bucket).toISOString(),
        trades: "0",
      }))
    );
  } catch (err: any) {
    console.error("[api-klines] Query error:", err?.message);
    return sendError(res, 500, "DB_ERROR", "Failed to fetch candlestick data.");
  }
});
