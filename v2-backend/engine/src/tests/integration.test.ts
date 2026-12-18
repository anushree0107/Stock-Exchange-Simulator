import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Engine } from "../trade/Engine";
import {
  CANCEL_ORDER,
  CREATE_ORDER,
  GET_DEPTH,
  GET_TICKERS,
} from "../types/fromApi";

// In-memory Redis pub/sub & queue broker simulating API <-> Redis <-> Engine <-> WS/DB
const wsChannelMessages: { channel: string; message: any }[] = [];
const dbQueue: any[] = [];
const apiReplies = new Map<string, any>();

vi.mock("../RedisManager", () => ({
  RedisManager: {
    getInstance: () => ({
      publishMessage: (channel: string, message: any) => {
        wsChannelMessages.push({ channel, message });
      },
      pushMessage: (message: any) => {
        dbQueue.push(message);
      },
      sendToApi: (clientId: string, message: any) => {
        apiReplies.set(clientId, message);
      },
    }),
  },
}));

const tempDirs: string[] = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exchange-int-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  wsChannelMessages.length = 0;
  dbQueue.length = 0;
  apiReplies.clear();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 7 - End-to-End Integration: API -> Redis -> Engine -> WS/DB & Recovery", () => {
  it("Executes full lifecycle: place, match, WS depth/trade/ticker fan-out, DB persistence, cancel, and restart recovery", () => {
    const dir = makeTempDir();
    const snapshotPath = path.join(dir, "snapshot.json");
    const eventLogPath = path.join(dir, "events.jsonl");

    const engine = new Engine({
      snapshotPath,
      eventLogPath,
      withSnapshot: false,
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    // 1. User 2 places sell limit 5 @ 1000
    engine.process({
      clientId: "req-1",
      message: {
        type: CREATE_ORDER,
        data: {
          market: "TATA_INR",
          price: "1000",
          quantity: "5",
          side: "sell",
          userId: "2",
          idempotencyKey: "idem-sell-1",
        },
      },
    });
    const sellReply = apiReplies.get("req-1");
    expect(sellReply.type).toBe("ORDER_PLACED");
    expect(sellReply.payload.executedQty).toBe(0);
    const sellOrderId = sellReply.payload.orderId;

    // 2. User 1 places buy limit 2 @ 1010 -> matches 2 @ 1000 with price improvement
    engine.process({
      clientId: "req-2",
      message: {
        type: CREATE_ORDER,
        data: {
          market: "TATA_INR",
          price: "1010",
          quantity: "2",
          side: "buy",
          userId: "1",
          idempotencyKey: "idem-buy-1",
        },
      },
    });
    const buyReply = apiReplies.get("req-2");
    expect(buyReply.type).toBe("ORDER_PLACED");
    expect(buyReply.payload.executedQty).toBe(2);
    expect(buyReply.payload.fills[0].price).toBe("1000");

    // Verify WS broadcasted depth, trade, and ticker updates
    expect(wsChannelMessages.some((m) => m.channel === "depth@TATA_INR")).toBe(true);
    expect(wsChannelMessages.some((m) => m.channel === "trade@TATA_INR")).toBe(true);
    expect(wsChannelMessages.some((m) => m.channel === "ticker@TATA_INR")).toBe(true);

    // Verify DB queue received TRADE_ADDED and ORDER_UPDATE messages
    expect(dbQueue.some((m) => m.type === "TRADE_ADDED")).toBe(true);
    expect(dbQueue.some((m) => m.type === "ORDER_UPDATE")).toBe(true);

    // 3. Verify GET_DEPTH & GET_TICKERS via Redis protocol
    engine.process({
      clientId: "req-depth",
      message: { type: GET_DEPTH, data: { market: "TATA_INR" } },
    });
    expect(apiReplies.get("req-depth")).toEqual({
      type: "DEPTH",
      payload: { bids: [], asks: [["1000", "3"]] },
    });

    engine.process({
      clientId: "req-ticker",
      message: { type: GET_TICKERS },
    });
    const ticker = apiReplies.get("req-ticker").payload[0];
    expect(ticker.lastPrice).toBe("1000");
    expect(ticker.volume).toBe("2");

    // 4. Unauthorized cancel attempt by User 1 on User 2's resting sell order
    engine.process({
      clientId: "req-unauth-cancel",
      message: {
        type: CANCEL_ORDER,
        data: { orderId: sellOrderId, market: "TATA_INR", userId: "1" },
      },
    });
    expect(apiReplies.get("req-unauth-cancel").type).toBe("ERROR");
    expect(apiReplies.get("req-unauth-cancel").payload.code).toBe("UNAUTHORIZED");

    // 5. Save snapshot, then perform post-snapshot cancel by User 2, then simulate crash & restart
    engine.saveSnapshot();
    engine.process({
      clientId: "req-cancel",
      message: {
        type: CANCEL_ORDER,
        data: { orderId: sellOrderId, market: "TATA_INR", userId: "2" },
      },
    });
    expect(apiReplies.get("req-cancel").type).toBe("ORDER_CANCELLED");
    expect(apiReplies.get("req-cancel").payload.remainingQty).toBe(3);

    // 6. Restart engine from snapshot + WAL event replay
    const restarted = new Engine({
      snapshotPath,
      eventLogPath,
      withSnapshot: true,
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    expect(restarted.getOrderbook("TATA_INR")!.getDepth()).toEqual({
      bids: [],
      asks: [],
    });
    expect(restarted.getBalance("1", "INR")).toEqual(engine.getBalance("1", "INR"));
    expect(restarted.getBalance("2", "TATA")).toEqual(engine.getBalance("2", "TATA"));
    expect(restarted.getBalance("2", "TATA").lockedScaled).toBe(0n);
  });
});
