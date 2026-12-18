import { Router } from "express";
import { RedisManager } from "../RedisManager";
import { GET_TICKERS } from "../types";
import {
  handleEngineResponse,
  handleRouteError,
  sendError,
  validateMarket,
} from "../validation";

export const tickersRouter = Router();

tickersRouter.get("/", async (req, res) => {
  const symbolParam = req.query.symbol ?? req.query.market;
  let filterSymbol: string | undefined;

  if (symbolParam !== undefined) {
    const marketCheck = validateMarket(symbolParam);
    if (!marketCheck.ok) {
      return sendError(res, 400, "VALIDATION_ERROR", marketCheck.error!);
    }
    filterSymbol = marketCheck.data!;
  }

  try {
    const response = await RedisManager.getInstance().sendAndAwait({
      type: GET_TICKERS,
    });

    if (response.type === "TICKERS" && filterSymbol) {
      const found = response.payload.find((t) => t.symbol === filterSymbol);
      if (!found) {
        return sendError(
          res,
          404,
          "NOT_FOUND",
          `No ticker found for market ${filterSymbol}.`
        );
      }
      return res.status(200).json(found);
    }

    return handleEngineResponse(res, response, 200);
  } catch (err) {
    return handleRouteError(res, err);
  }
});
