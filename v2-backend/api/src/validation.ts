import { Response } from "express";
import { EngineTimeoutError, RedisUnavailableError } from "./RedisManager";
import { MessageFromOrderbook } from "./types";

const POSITIVE_DECIMAL_REGEX = /^\d+(\.\d{1,8})?$/;
const MARKET_REGEX = /^[A-Z0-9]{2,12}_[A-Z0-9]{2,12}$/;

export interface ValidationResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string
) {
  return res.status(status).json({
    error: { code, message },
  });
}

export function validateMarket(market: unknown): ValidationResult<string> {
  if (typeof market !== "string" || !MARKET_REGEX.test(market.trim())) {
    return {
      ok: false,
      error: "Invalid market format. Expected BASE_QUOTE (e.g., TATA_INR).",
    };
  }
  return { ok: true, data: market.trim() };
}

export function validatePositiveDecimal(
  value: unknown,
  fieldName: string
): ValidationResult<string> {
  const str =
    typeof value === "number"
      ? value.toString()
      : typeof value === "string"
        ? value.trim()
        : "";

  if (!str || !POSITIVE_DECIMAL_REGEX.test(str) || Number(str) <= 0) {
    return {
      ok: false,
      error: `${fieldName} must be a positive decimal with at most 8 decimal places.`,
    };
  }
  return { ok: true, data: str };
}

export function validateCreateOrderBody(body: any): ValidationResult<{
  market: string;
  price: string;
  quantity: string;
  side: "buy" | "sell";
  userId: string;
}> {
  const marketCheck = validateMarket(body?.market);
  if (!marketCheck.ok) return { ok: false, error: marketCheck.error };

  const priceCheck = validatePositiveDecimal(body?.price, "price");
  if (!priceCheck.ok) return { ok: false, error: priceCheck.error };

  const qtyCheck = validatePositiveDecimal(body?.quantity, "quantity");
  if (!qtyCheck.ok) return { ok: false, error: qtyCheck.error };

  if (body?.side !== "buy" && body?.side !== "sell") {
    return { ok: false, error: 'side must be either "buy" or "sell".' };
  }

  if (typeof body?.userId !== "string" || !body.userId.trim()) {
    return { ok: false, error: "userId is required and must be a non-empty string." };
  }

  return {
    ok: true,
    data: {
      market: marketCheck.data!,
      price: priceCheck.data!,
      quantity: qtyCheck.data!,
      side: body.side,
      userId: body.userId.trim(),
    },
  };
}

export function validateCancelOrderBody(body: any): ValidationResult<{
  orderId: string;
  market: string;
  userId: string;
}> {
  const marketCheck = validateMarket(body?.market);
  if (!marketCheck.ok) return { ok: false, error: marketCheck.error };

  if (typeof body?.orderId !== "string" || !body.orderId.trim()) {
    return { ok: false, error: "orderId is required." };
  }

  if (typeof body?.userId !== "string" || !body.userId.trim()) {
    return { ok: false, error: "userId is required to cancel an order." };
  }

  return {
    ok: true,
    data: {
      orderId: body.orderId.trim(),
      market: marketCheck.data!,
      userId: body.userId.trim(),
    },
  };
}

/**
 * Parses Unix seconds, Unix milliseconds, or ISO-8601 timestamps into a valid Date.
 */
export function parseTimestampParam(
  raw: unknown,
  fieldName: string
): ValidationResult<Date> {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: false, error: `${fieldName} is required.` };
  }

  const str = String(raw).trim();
  let date: Date;

  if (/^\d+(\.\d+)?$/.test(str)) {
    const num = Number(str);
    // Heuristic: values >= 1e12 are milliseconds, otherwise seconds
    const ms = num >= 1e12 ? num : num * 1000;
    date = new Date(ms);
  } else {
    date = new Date(str);
  }

  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: `${fieldName} is not a valid timestamp.` };
  }

  return { ok: true, data: date };
}

export function parsePagination(
  query: any,
  defaultLimit = 100,
  maxLimit = 1000
): { limit: number; offset: number } {
  const rawLimit = Number(query?.limit ?? defaultLimit);
  const rawOffset = Number(query?.offset ?? 0);

  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), maxLimit)
    : defaultLimit;
  const offset = Number.isFinite(rawOffset)
    ? Math.max(Math.floor(rawOffset), 0)
    : 0;

  return { limit, offset };
}

export function mapEngineErrorToHttpStatus(code?: string): number {
  switch (code) {
    case "UNAUTHORIZED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "INSUFFICIENT_FUNDS":
    case "BAD_REQUEST":
      return 400;
    default:
      return 400;
  }
}

export function handleEngineResponse(
  res: Response,
  response: MessageFromOrderbook,
  successStatus = 200
) {
  if (response.type === "ERROR") {
    const status = mapEngineErrorToHttpStatus(response.payload.code);
    return sendError(
      res,
      status,
      response.payload.code || "ENGINE_ERROR",
      response.payload.message
    );
  }
  return res.status(successStatus).json(response.payload);
}

export function handleRouteError(res: Response, err: unknown) {
  if (err instanceof EngineTimeoutError) {
    return sendError(res, err.statusCode, err.code, err.message);
  }
  if (err instanceof RedisUnavailableError) {
    return sendError(res, err.statusCode, err.code, err.message);
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  return sendError(res, 500, "INTERNAL_ERROR", message);
}
