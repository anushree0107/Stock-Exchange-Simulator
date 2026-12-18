import { describe, expect, it, vi } from "vitest";

vi.mock("redis", () => ({
  createClient: vi.fn(),
}));

import {
  EngineTimeoutError,
  RedisManager,
  RedisUnavailableError,
} from "../RedisManager";
import {
  mapEngineErrorToHttpStatus,
  parsePagination,
  parseTimestampParam,
  validateCancelOrderBody,
  validateCreateOrderBody,
} from "../validation";

describe("Phase 2 - API RedisManager reliability", () => {
  it("Generates collision-resistant UUID client IDs", () => {
    const sub: any = { isReady: true, subscribe: vi.fn(), unsubscribe: vi.fn() };
    const pub: any = { isReady: true, lPush: vi.fn() };
    const rm = RedisManager.createForTest(sub, pub, 100);

    const ids = new Set<string>();
    for (let i = 0; i < 100; i++) {
      ids.add(rm.getRandomClientId());
    }
    expect(ids.size).toBe(100);
    expect([...ids][0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
  });

  it("Rejects with EngineTimeoutError and unsubscribes cleanly when engine does not reply", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(undefined);
    const subscribe = vi.fn().mockResolvedValue(undefined);
    const lPush = vi.fn().mockResolvedValue(1);

    const rm = RedisManager.createForTest(
      { isReady: true, subscribe, unsubscribe } as any,
      { isReady: true, lPush } as any,
      40
    );

    await expect(
      rm.sendAndAwait({ type: "GET_DEPTH", data: { market: "TATA_INR" } })
    ).rejects.toBeInstanceOf(EngineTimeoutError);

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(lPush).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("Fails fast with RedisUnavailableError when Redis is disconnected", async () => {
    const rm = RedisManager.createForTest(
      { isReady: false } as any,
      { isReady: true } as any,
      100
    );

    await expect(
      rm.sendAndAwait({ type: "GET_TICKERS" })
    ).rejects.toBeInstanceOf(RedisUnavailableError);
  });

  it("Delivers matching engine response to the exact requesting clientId", async () => {
    const handlers = new Map<string, (msg: string) => void>();
    const unsubscribe = vi.fn().mockResolvedValue(undefined);
    const subscribe = vi.fn(async (channel: string, cb: (m: string) => void) => {
      handlers.set(channel, cb);
    });
    const lPush = vi.fn(async (_queue: string, payload: string) => {
      const { clientId } = JSON.parse(payload);
      // Simulate engine replying asynchronously on the exact clientId channel
      setTimeout(() => {
        handlers.get(clientId)?.(
          JSON.stringify({
            type: "DEPTH",
            payload: { bids: [["1000", "5"]], asks: [["1001", "2"]] },
          })
        );
      }, 5);
      return 1;
    });

    const rm = RedisManager.createForTest(
      { isReady: true, subscribe, unsubscribe } as any,
      { isReady: true, lPush } as any,
      500
    );

    const res = await rm.sendAndAwait({
      type: "GET_DEPTH",
      data: { market: "TATA_INR" },
    });

    expect(res.type).toBe("DEPTH");
    expect((res as any).payload.bids).toEqual([["1000", "5"]]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("Phase 4 - API Validation & Date/Pagination Helpers", () => {
  it("Validates createOrder bodies strictly", () => {
    expect(
      validateCreateOrderBody({
        market: "TATA_INR",
        price: "1000.25",
        quantity: "2.5",
        side: "buy",
        userId: "1",
      }).ok
    ).toBe(true);

    expect(
      validateCreateOrderBody({
        market: "invalid",
        price: "1000",
        quantity: "1",
        side: "buy",
        userId: "1",
      }).ok
    ).toBe(false);

    expect(
      validateCreateOrderBody({
        market: "TATA_INR",
        price: "-5",
        quantity: "1",
        side: "buy",
        userId: "1",
      }).ok
    ).toBe(false);

    expect(
      validateCreateOrderBody({
        market: "TATA_INR",
        price: "100",
        quantity: "1",
        side: "short",
        userId: "1",
      }).ok
    ).toBe(false);
  });

  it("Requires userId on cancelOrder validation", () => {
    expect(
      validateCancelOrderBody({ orderId: "abc", market: "TATA_INR" }).ok
    ).toBe(false);
    expect(
      validateCancelOrderBody({
        orderId: "abc",
        market: "TATA_INR",
        userId: "1",
      }).ok
    ).toBe(true);
  });

  it("Parses Unix seconds, Unix milliseconds, and ISO timestamps safely", () => {
    const sec = parseTimestampParam("1700000000", "startTime");
    const ms = parseTimestampParam("1700000000000", "startTime");
    const iso = parseTimestampParam("2025-01-01T00:00:00Z", "startTime");
    const bad = parseTimestampParam("not-a-date", "startTime");

    expect(sec.ok).toBe(true);
    expect(ms.ok).toBe(true);
    expect(sec.data!.getTime()).toBe(ms.data!.getTime());
    expect(iso.ok).toBe(true);
    expect(bad.ok).toBe(false);
  });

  it("Clamps pagination parameters and maps engine error codes to HTTP statuses", () => {
    expect(parsePagination({ limit: "99999", offset: "-10" }, 50, 500)).toEqual({
      limit: 500,
      offset: 0,
    });
    expect(mapEngineErrorToHttpStatus("UNAUTHORIZED")).toBe(403);
    expect(mapEngineErrorToHttpStatus("NOT_FOUND")).toBe(404);
    expect(mapEngineErrorToHttpStatus("INSUFFICIENT_FUNDS")).toBe(400);
  });
});
