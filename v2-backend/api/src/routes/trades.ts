import { Router } from "express";
import { pgPool } from "../db";
import { parsePagination, sendError, validateMarket } from "../validation";

export const tradesRouter = Router();

tradesRouter.get("/", async (req, res) => {
  const marketCheck = validateMarket(req.query.symbol ?? req.query.market);
  if (!marketCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", marketCheck.error!);
  }

  const { limit, offset } = parsePagination(req.query, 50, 500);

  try {
    const result = await pgPool.query(
      `SELECT trade_id, market, price, quantity, quote_quantity, is_buyer_maker, timestamp
       FROM trades
       WHERE market = $1
       ORDER BY timestamp DESC, trade_id DESC
       LIMIT $2 OFFSET $3`,
      [marketCheck.data!, limit, offset]
    );

    return res.status(200).json(
      result.rows.map((row) => ({
        id: Number(row.trade_id),
        isBuyerMaker: Boolean(row.is_buyer_maker),
        price: String(row.price),
        quantity: String(row.quantity),
        quoteQuantity: String(row.quote_quantity),
        timestamp: new Date(row.timestamp).getTime(),
      }))
    );
  } catch (err: any) {
    console.error("[api-trades] Query error:", err?.message);
    return sendError(res, 500, "DB_ERROR", "Failed to fetch recent trades.");
  }
});
