import { Router } from "express";
import { RedisManager } from "../RedisManager";
import { CANCEL_ORDER, CREATE_ORDER, GET_OPEN_ORDERS } from "../types";
import {
  handleEngineResponse,
  handleRouteError,
  parsePagination,
  sendError,
  validateCancelOrderBody,
  validateCreateOrderBody,
  validateMarket,
} from "../validation";

export const orderRouter = Router();

orderRouter.post("/", async (req, res) => {
  const validated = validateCreateOrderBody(req.body);
  if (!validated.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", validated.error!);
  }

  const idempotencyKey =
    (req.header("Idempotency-Key") || req.body?.idempotencyKey)?.trim() ||
    undefined;

  try {
    const response = await RedisManager.getInstance().sendAndAwait({
      type: CREATE_ORDER,
      data: {
        ...validated.data!,
        idempotencyKey,
      },
    });
    return handleEngineResponse(res, response, 201);
  } catch (err) {
    return handleRouteError(res, err);
  }
});

orderRouter.delete("/", async (req, res) => {
  const validated = validateCancelOrderBody(req.body);
  if (!validated.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", validated.error!);
  }

  try {
    const response = await RedisManager.getInstance().sendAndAwait({
      type: CANCEL_ORDER,
      data: validated.data!,
    });
    return handleEngineResponse(res, response, 200);
  } catch (err) {
    return handleRouteError(res, err);
  }
});

orderRouter.get("/open", async (req, res) => {
  const marketCheck = validateMarket(req.query.market ?? req.query.symbol);
  if (!marketCheck.ok) {
    return sendError(res, 400, "VALIDATION_ERROR", marketCheck.error!);
  }
  const userId = String(req.query.userId || "").trim();
  if (!userId) {
    return sendError(res, 400, "VALIDATION_ERROR", "userId query parameter is required.");
  }

  const { limit, offset } = parsePagination(req.query, 100, 500);

  try {
    const response = await RedisManager.getInstance().sendAndAwait({
      type: GET_OPEN_ORDERS,
      data: {
        userId,
        market: marketCheck.data!,
      },
    });
    if (response.type === "OPEN_ORDERS" && Array.isArray(response.payload)) {
      return res.status(200).json(response.payload.slice(offset, offset + limit));
    }
    return handleEngineResponse(res, response, 200);
  } catch (err) {
    return handleRouteError(res, err);
  }
});
