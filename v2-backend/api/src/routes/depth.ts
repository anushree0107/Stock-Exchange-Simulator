import { Router } from "express";
import { RedisManager } from "../RedisManager";
import { GET_DEPTH } from "../types";
import {
  handleEngineResponse,
  handleRouteError,
  sendError,
  validateMarket,
} from "../validation";

export const depthRouter = Router();

depthRouter.get("/", async (req, res) => {
  const marketCheck = validateMarket(req.query.symbol ?? req.query.market);
  if (!marketCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", marketCheck.error!);
  }

  try {
    const response = await RedisManager.getInstance().sendAndAwait({
      type: GET_DEPTH,
      data: {
        market: marketCheck.data!,
      },
    });
    return handleEngineResponse(res, response, 200);
  } catch (err) {
    return handleRouteError(res, err);
  }
});
