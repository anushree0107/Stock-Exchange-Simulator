import { describe, expect, it, vi } from "vitest";
import { toScaled } from "../trade/decimal";
import { Engine } from "../trade/Engine";
import { CANCEL_ORDER, CREATE_ORDER } from "../types/fromApi";

const mockSendToApi = vi.fn();
const mockPublishMessage = vi.fn();
const mockPushMessage = vi.fn();

vi.mock("../RedisManager", () => ({
  RedisManager: {
    getInstance: () => ({
      publishMessage: mockPublishMessage,
      sendToApi: mockSendToApi,
      pushMessage: mockPushMessage,
    }),
  },
}));

describe("Engine - Balance reservation, execution, and refunds", () => {
  it("Reserves quote on buy, executes below limit, and refunds exact price improvement", () => {
    const engine = new Engine();
    const buyerInitialInr = engine.getBalance("1", "INR").availableScaled;
    const sellerInitialInr = engine.getBalance("2", "INR").availableScaled;
    const sellerInitialTata = engine.getBalance("2", "TATA").availableScaled;

    // User 2 sells 2 TATA @ 950.50
    engine.createOrder("TATA_INR", "950.5", "2", "sell", "2");
    expect(engine.getBalance("2", "TATA").lockedScaled).toBe(toScaled("2"));
    expect(engine.getBalance("2", "TATA").availableScaled).toBe(
      sellerInitialTata - toScaled("2")
    );

    // User 1 bids 3 TATA @ 1000 -> 2 fill at 950.50 (1901 INR), 1 rests at 1000 (1000 INR locked)
    const { orderId, executedQty, fills } = engine.createOrder(
      "TATA_INR",
      "1000",
      "3",
      "buy",
      "1"
    );

    expect(executedQty).toBe(2);
    expect(fills.length).toBe(1);

    // Buyer spent 1901, still has 1000 locked for resting qty 1, refunded 99 price improvement
    const buyerInr = engine.getBalance("1", "INR");
    expect(buyerInr.lockedScaled).toBe(toScaled("1000"));
    expect(buyerInr.availableScaled).toBe(
      buyerInitialInr - toScaled("1901") - toScaled("1000")
    );
    expect(engine.getBalance("1", "TATA").availableScaled).toBe(
      toScaled("10000002")
    );

    // Seller received 1901 INR and released 2 locked TATA
    expect(engine.getBalance("2", "INR").availableScaled).toBe(
      sellerInitialInr + toScaled("1901")
    );
    expect(engine.getBalance("2", "TATA").lockedScaled).toBe(0n);

    // Now cancel buyer's remaining resting qty 1 -> exact 1000 INR unlocked
    const cancelled = engine.cancelOrder("TATA_INR", orderId, "1");
    expect(cancelled.executedQty).toBe(2);
    expect(cancelled.remainingQty).toBe(1);
    expect(engine.getBalance("1", "INR").lockedScaled).toBe(0n);
    expect(engine.getBalance("1", "INR").availableScaled).toBe(
      buyerInitialInr - toScaled("1901")
    );
  });

  it("Unlocks only remaining base asset when cancelling a partially-filled sell order", () => {
    const engine = new Engine();
    const initialBase = engine.getBalance("2", "TATA").availableScaled;
    const initialQuote = engine.getBalance("2", "INR").availableScaled;

    const { orderId } = engine.createOrder("TATA_INR", "1000", "5", "sell", "2");
    engine.createOrder("TATA_INR", "1000", "2", "buy", "1");

    expect(engine.getBalance("2", "TATA").lockedScaled).toBe(toScaled("3"));
    expect(engine.getBalance("2", "INR").availableScaled).toBe(
      initialQuote + toScaled("2000")
    );

    const cancelled = engine.cancelOrder("TATA_INR", orderId, "2");
    expect(cancelled.executedQty).toBe(2);
    expect(cancelled.remainingQty).toBe(3);

    expect(engine.getBalance("2", "TATA").lockedScaled).toBe(0n);
    expect(engine.getBalance("2", "TATA").availableScaled).toBe(
      initialBase - toScaled("2")
    );
  });

  it("Prevents a user from cancelling another user's order via cancelOrder and process()", () => {
    const engine = new Engine();
    const { orderId } = engine.createOrder("TATA_INR", "1000", "2", "buy", "1");

    expect(() => engine.cancelOrder("TATA_INR", orderId, "2")).toThrow(
      /Unauthorized/i
    );
    expect(engine.getOrderbook("TATA_INR")?.getOrder(orderId)).toBeDefined();
    expect(engine.getBalance("1", "INR").lockedScaled).toBe(toScaled("2000"));

    mockSendToApi.mockClear();
    engine.process({
      message: {
        type: CANCEL_ORDER,
        data: { orderId, market: "TATA_INR", userId: "2" },
      },
      clientId: "client-unauth",
    });

    expect(mockSendToApi).toHaveBeenCalledWith(
      "client-unauth",
      expect.objectContaining({ type: "ERROR" })
    );
    expect(engine.getOrderbook("TATA_INR")?.getOrder(orderId)).toBeDefined();
  });

  it("Rejects insufficient balances without mutating balances or inserting orders", () => {
    const engine = new Engine();
    engine.onRamp("new-user", "500");

    expect(() =>
      engine.createOrder("TATA_INR", "1000", "1", "buy", "new-user")
    ).toThrow(/Insufficient funds/i);

    expect(engine.getBalance("new-user", "INR").availableScaled).toBe(
      toScaled("500")
    );
    expect(engine.getBalance("new-user", "INR").lockedScaled).toBe(0n);
    expect(engine.getOrderbook("TATA_INR")?.getOpenOrders("new-user")).toEqual(
      []
    );
  });

  it("Rejects invalid order parameters cleanly", () => {
    const engine = new Engine();

    expect(() => engine.createOrder("TATA_INR", "0", "1", "buy", "1")).toThrow();
    expect(() => engine.createOrder("TATA_INR", "-10", "1", "buy", "1")).toThrow();
    expect(() => engine.createOrder("TATA_INR", "100", "0", "buy", "1")).toThrow();
    expect(() =>
      engine.createOrder("TATA_INR", "100.123456789", "1", "buy", "1")
    ).toThrow(/Precision/i);
    expect(() =>
      engine.createOrder("UNKNOWN_INR", "100", "1", "buy", "1")
    ).toThrow(/No orderbook/i);
    expect(() =>
      engine.createOrder("TATA_INR", "100", "1", "invalid" as any, "1")
    ).toThrow(/Invalid order side/i);
  });

  it("Conserves locked/available balances down to 10^-8 on fractional decimal fills", () => {
    const engine = new Engine();
    const initialBuyerInr = engine.getBalance("1", "INR").availableScaled;
    const initialSellerInr = engine.getBalance("2", "INR").availableScaled;

    // Fractional price & qty where ceiling reservation may differ by 1 scaled unit
    engine.createOrder("TATA_INR", "33.33333333", "0.33333333", "buy", "1");
    engine.createOrder("TATA_INR", "33.33333333", "0.11111111", "sell", "2");
    engine.createOrder("TATA_INR", "33.33333333", "0.22222222", "sell", "2");

    // Both orders fully filled -> zero locked funds remaining for both users
    expect(engine.getBalance("1", "INR").lockedScaled).toBe(0n);
    expect(engine.getBalance("2", "TATA").lockedScaled).toBe(0n);

    // Exact conservation of quote currency: buyer's decrease === seller's increase
    const buyerSpent = initialBuyerInr - engine.getBalance("1", "INR").availableScaled;
    const sellerEarned = engine.getBalance("2", "INR").availableScaled - initialSellerInr;
    expect(buyerSpent).toBe(sellerEarned);
    expect(buyerSpent).toBeGreaterThan(0n);
  });

  it("Emits explicit zero-quantity depth update when an ask level is completely consumed", () => {
    const engine = new Engine();
    engine.createOrder("TATA_INR", "1000", "2", "sell", "2");

    mockPublishMessage.mockClear();
    engine.process({
      message: {
        type: CREATE_ORDER,
        data: {
          market: "TATA_INR",
          price: "1000",
          quantity: "2",
          side: "buy",
          userId: "1",
        },
      },
      clientId: "c1",
    });

    expect(mockPublishMessage).toHaveBeenCalledWith(
      "depth@TATA_INR",
      expect.objectContaining({
        data: expect.objectContaining({
          a: [["1000", "0"]],
        }),
      })
    );
  });
});
