import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toScaled } from "../trade/decimal";
import { Engine } from "../trade/Engine";
import { CREATE_ORDER } from "../types/fromApi";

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

const tempDirs: string[] = [];

function createTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exchange-engine-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 2 - Idempotency & Duplicate Execution Prevention", () => {
  it("Deduplicates retried CREATE_ORDER requests sharing the same idempotencyKey", () => {
    const dir = createTempDir();
    const engine = new Engine({
      snapshotPath: path.join(dir, "snapshot.json"),
      eventLogPath: path.join(dir, "events.jsonl"),
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    mockSendToApi.mockClear();

    const msg = {
      type: CREATE_ORDER as typeof CREATE_ORDER,
      data: {
        market: "TATA_INR",
        price: "1000",
        quantity: "2",
        side: "buy" as const,
        userId: "1",
        idempotencyKey: "req-abc-123",
      },
    };

    engine.process({ message: msg, clientId: "client-1" });
    engine.process({ message: msg, clientId: "client-2" });

    expect(mockSendToApi).toHaveBeenCalledTimes(2);
    const firstReply = mockSendToApi.mock.calls[0][1];
    const secondReply = mockSendToApi.mock.calls[1][1];

    expect(firstReply).toEqual(secondReply);
    expect(firstReply.type).toBe("ORDER_PLACED");
    // Only 2 * 1000 = 2000 INR locked, NOT 4000
    expect(engine.getBalance("1", "INR").lockedScaled).toBe(toScaled("2000"));
    expect(engine.getOrderbook("TATA_INR")?.getDepth().bids).toEqual([
      ["1000", "2"],
    ]);
  });

  it("Deduplicates ON_RAMP requests with the same txnId", () => {
    const engine = new Engine({ enableEventLog: false, enableSnapshotInterval: false });
    const before = engine.getBalance("1", "INR").availableScaled;

    engine.onRamp("1", "500", "txn-unique-1");
    engine.onRamp("1", "500", "txn-unique-1");

    expect(engine.getBalance("1", "INR").availableScaled).toBe(
      before + toScaled("500")
    );
  });
});

describe("Phase 3 - Durable Event Log, Atomic Snapshots & Deterministic Crash Recovery", () => {
  it("Recovers exact post-snapshot state by replaying only events after snapshot.lastSeq without duplicate side-effects", () => {
    const dir = createTempDir();
    const snapshotPath = path.join(dir, "snapshot.json");
    const eventLogPath = path.join(dir, "events.jsonl");

    // 1. Live engine runs trades before snapshot
    const live = new Engine({
      snapshotPath,
      eventLogPath,
      withSnapshot: false,
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    const o1 = live.createOrder("TATA_INR", "1000", "5", "sell", "2");
    live.createOrder("TATA_INR", "1000", "2", "buy", "1"); // partial fill on o1 (3 left)
    live.saveSnapshot();

    // 2. More events happen AFTER snapshot (simulate crash before next snapshot!)
    live.onRamp("5", "2500", "txn-after-snap");
    const o3 = live.createOrder("TATA_INR", "990", "4", "buy", "1");
    live.createOrder("TATA_INR", "1000", "1", "buy", "5"); // another partial fill on o1 (2 left)
    live.cancelOrder("TATA_INR", o3.orderId, "1"); // cancel resting bid
    live.cancelOrder("TATA_INR", o1.orderId, "2"); // cancel remaining 2 of o1
    live.createOrder("TATA_INR", "1015.25", "3.5", "sell", "2"); // rests on ask book

    const expectedDepth = live.getOrderbook("TATA_INR")!.getDepth();
    const expectedLastTradeId = live.getOrderbook("TATA_INR")!.lastTradeId;
    const expectedUsers = ["1", "2", "5"].map((u) => ({
      u,
      inr: live.getBalance(u, "INR"),
      tata: live.getBalance(u, "TATA"),
    }));

    // 3. Restart engine from snapshot + WAL replay
    mockPublishMessage.mockClear();
    mockPushMessage.mockClear();

    const recovered = new Engine({
      snapshotPath,
      eventLogPath,
      withSnapshot: true,
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    // Replay must NOT re-emit Redis WS or DB messages
    expect(mockPublishMessage).not.toHaveBeenCalled();
    expect(mockPushMessage).not.toHaveBeenCalled();

    expect(recovered.getOrderbook("TATA_INR")!.getDepth()).toEqual(expectedDepth);
    expect(recovered.getOrderbook("TATA_INR")!.lastTradeId).toBe(
      expectedLastTradeId
    );
    for (const exp of expectedUsers) {
      expect(recovered.getBalance(exp.u, "INR")).toEqual(exp.inr);
      expect(recovered.getBalance(exp.u, "TATA")).toEqual(exp.tata);
    }

    // 4. Full determinism: fresh engine replaying ENTIRE event log without any snapshot
    const fullReplay = new Engine({
      snapshotPath: path.join(dir, "nonexistent-snapshot.json"),
      eventLogPath,
      withSnapshot: false,
      enableEventLog: true,
      enableSnapshotInterval: false,
    });

    expect(fullReplay.getOrderbook("TATA_INR")!.getDepth()).toEqual(expectedDepth);
    expect(fullReplay.getOrderbook("TATA_INR")!.lastTradeId).toBe(
      expectedLastTradeId
    );
    for (const exp of expectedUsers) {
      expect(fullReplay.getBalance(exp.u, "INR")).toEqual(exp.inr);
      expect(fullReplay.getBalance(exp.u, "TATA")).toEqual(exp.tata);
    }
  });
});
