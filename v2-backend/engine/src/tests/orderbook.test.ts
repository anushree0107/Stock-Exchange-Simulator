import { describe, expect, it } from "vitest";
import { fromScaled, toScaled } from "../trade/decimal";
import { Orderbook } from "../trade/Orderbook";

describe("Orderbook - Price-time priority", () => {
  it("Matches incoming buy against lowest-priced ask first, then strict FIFO within price level", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);

    orderbook.addOrder({
      price: 1020,
      quantity: 2,
      orderId: "ask-high",
      filled: 0,
      side: "sell",
      userId: "1",
    });
    orderbook.addOrder({
      price: 1000,
      quantity: 1,
      orderId: "ask-low-1",
      filled: 0,
      side: "sell",
      userId: "2",
    });
    orderbook.addOrder({
      price: 1000,
      quantity: 2,
      orderId: "ask-low-2",
      filled: 0,
      side: "sell",
      userId: "3",
    });
    orderbook.addOrder({
      price: 1010,
      quantity: 3,
      orderId: "ask-mid",
      filled: 0,
      side: "sell",
      userId: "4",
    });

    // Sweep across 1000 (qty 1 + qty 2) and partially into 1010 (qty 1)
    const { fills, executedQty } = orderbook.addOrder({
      price: 1015,
      quantity: 4,
      orderId: "buy-sweep",
      filled: 0,
      side: "buy",
      userId: "5",
    });

    expect(executedQty).toBe(4);
    expect(fills.map((f) => ({ id: f.markerOrderId, price: f.price, qty: f.qty }))).toEqual([
      { id: "ask-low-1", price: "1000", qty: 1 },
      { id: "ask-low-2", price: "1000", qty: 2 },
      { id: "ask-mid", price: "1010", qty: 1 },
    ]);
    expect(orderbook.currentPrice).toBe(1010);
    expect(orderbook.getDepth().asks).toEqual([
      ["1010", "2"],
      ["1020", "2"],
    ]);
  });

  it("Matches incoming sell against highest-priced bid first, then strict FIFO within price level", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);

    orderbook.addOrder({
      price: 990,
      quantity: 2,
      orderId: "bid-low",
      filled: 0,
      side: "buy",
      userId: "1",
    });
    orderbook.addOrder({
      price: 1010,
      quantity: 1,
      orderId: "bid-high-1",
      filled: 0,
      side: "buy",
      userId: "2",
    });
    orderbook.addOrder({
      price: 1010,
      quantity: 2,
      orderId: "bid-high-2",
      filled: 0,
      side: "buy",
      userId: "3",
    });

    const { fills, executedQty } = orderbook.addOrder({
      price: 995,
      quantity: 2,
      orderId: "sell-1",
      filled: 0,
      side: "sell",
      userId: "4",
    });

    expect(executedQty).toBe(2);
    expect(fills.map((f) => ({ id: f.markerOrderId, price: f.price, qty: f.qty }))).toEqual([
      { id: "bid-high-1", price: "1010", qty: 1 },
      { id: "bid-high-2", price: "1010", qty: 1 },
    ]);
    expect(orderbook.getDepth().bids).toEqual([
      ["1010", "1"],
      ["990", "2"],
    ]);
  });
});

describe("Orderbook - Partial fills and multi-fill accounting", () => {
  it("Never overfills a partially-filled resting order across consecutive taker orders", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);

    orderbook.addOrder({
      price: 1000,
      quantity: 5,
      orderId: "ask-1",
      filled: 0,
      side: "sell",
      userId: "1",
    });

    const first = orderbook.addOrder({
      price: 1000,
      quantity: 3,
      orderId: "buy-1",
      filled: 0,
      side: "buy",
      userId: "2",
    });
    expect(first.executedQty).toBe(3);
    expect(orderbook.getOrder("ask-1")?.filled).toBe(3);
    expect(orderbook.getDepth().asks).toEqual([["1000", "2"]]);

    const second = orderbook.addOrder({
      price: 1000,
      quantity: 4,
      orderId: "buy-2",
      filled: 0,
      side: "buy",
      userId: "3",
    });
    expect(second.executedQty).toBe(2);
    expect(orderbook.getOrder("ask-1")).toBeUndefined();
    expect(orderbook.asks.length).toBe(0);
    expect(orderbook.getOrder("buy-2")?.filled).toBe(2);
    expect(orderbook.getDepth().bids).toEqual([["1000", "2"]]);
  });

  it("Continues matching across multiple levels until incompatible price is reached", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);

    for (const [id, price, qty] of [
      ["a1", 100, 1],
      ["a2", 101, 2],
      ["a3", 102, 3],
      ["a4", 105, 4],
    ] as const) {
      orderbook.addOrder({
        orderId: id,
        price,
        quantity: qty,
        filled: 0,
        side: "sell",
        userId: "maker",
      });
    }

    const { fills, executedQty } = orderbook.addOrder({
      orderId: "taker",
      price: 102,
      quantity: 10,
      filled: 0,
      side: "buy",
      userId: "taker",
    });

    expect(executedQty).toBe(6);
    expect(fills.length).toBe(3);
    // Remaining 4 rests as a bid at 102; ask at 105 stays untouched
    expect(orderbook.getDepth()).toEqual({
      bids: [["102", "4"]],
      asks: [["105", "4"]],
    });
  });
});

describe("Orderbook - Cancellation & ownership", () => {
  it("Removes cancelled order completely from book, depth, and user open orders", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);
    orderbook.addOrder({
      orderId: "b1",
      price: 100,
      quantity: 5,
      filled: 0,
      side: "buy",
      userId: "alice",
    });
    orderbook.addOrder({
      orderId: "b2",
      price: 100,
      quantity: 3,
      filled: 0,
      side: "buy",
      userId: "bob",
    });

    const cancelled = orderbook.cancelOrder("b1", "alice");
    expect(cancelled.remainingQty).toBe(5);
    expect(orderbook.getOrder("b1")).toBeUndefined();
    expect(orderbook.getOpenOrders("alice")).toEqual([]);
    expect(orderbook.getDepth().bids).toEqual([["100", "3"]]);

    orderbook.cancelOrder("b2", "bob");
    expect(orderbook.getDepth().bids).toEqual([]);
  });

  it("Prevents cancelling another user's order", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);
    orderbook.addOrder({
      orderId: "b1",
      price: 100,
      quantity: 5,
      filled: 0,
      side: "buy",
      userId: "alice",
    });

    expect(() => orderbook.cancelOrder("b1", "mallory")).toThrow(/Unauthorized/i);
    expect(orderbook.getOrder("b1")).toBeDefined();
    expect(orderbook.getDepth().bids).toEqual([["100", "5"]]);
  });
});

describe("Orderbook - Self-trade prevention & exact decimal arithmetic", () => {
  it("Skips self-matching orders while still matching other users behind them", () => {
    const orderbook = new Orderbook("TATA", [], [], 0, 0);

    orderbook.addOrder({
      price: 1000,
      quantity: 2,
      orderId: "ask-self",
      filled: 0,
      side: "sell",
      userId: "1",
    });
    orderbook.addOrder({
      price: 1000,
      quantity: 3,
      orderId: "ask-other",
      filled: 0,
      side: "sell",
      userId: "2",
    });

    const { fills, executedQty } = orderbook.addOrder({
      price: 1000,
      quantity: 2,
      orderId: "buy-1",
      filled: 0,
      side: "buy",
      userId: "1",
    });

    expect(executedQty).toBe(2);
    expect(fills.length).toBe(1);
    expect(fills[0].markerOrderId).toBe("ask-other");
    expect(orderbook.getOrder("ask-self")).toBeDefined();
  });

  it("Handles exact fixed-point decimal arithmetic with zero floating-point drift", () => {
    expect(fromScaled(toScaled("0.1") + toScaled("0.2"))).toBe("0.3");

    const orderbook = new Orderbook("TATA", [], [], 0, 0);
    orderbook.addOrder({
      price: 999.123456,
      quantity: 0.3,
      orderId: "bid-dec",
      filled: 0,
      side: "buy",
      userId: "1",
    });

    // Two fills of 0.1 and 0.2 should completely exhaust 0.3 with zero dust
    orderbook.addOrder({
      price: 999.123456,
      quantity: 0.1,
      orderId: "sell-1",
      filled: 0,
      side: "sell",
      userId: "2",
    });
    expect(orderbook.getDepth().bids).toEqual([["999.123456", "0.2"]]);

    orderbook.addOrder({
      price: 999.123456,
      quantity: 0.2,
      orderId: "sell-2",
      filled: 0,
      side: "sell",
      userId: "2",
    });
    expect(orderbook.bids.length).toBe(0);
    expect(orderbook.asks.length).toBe(0);
    expect(orderbook.getDepth()).toEqual({ bids: [], asks: [] });
  });
});
