import { describe, expect, it, vi } from "vitest";

vi.mock("redis", () => ({
  createClient: vi.fn(),
}));
vi.mock("ws", () => ({
  WebSocket: { OPEN: 1 },
}));

import { SubscriptionManager } from "../SubscriptionManager";

describe("Phase 5 - WebSocket SubscriptionManager fan-out & deduplication", () => {
  it("Reference-counts Redis subscriptions and fans out messages without duplicates", () => {
    const subscribe = vi.fn().mockResolvedValue(undefined);
    const unsubscribe = vi.fn().mockResolvedValue(undefined);
    const emitted: Record<string, any[]> = { u1: [], u2: [] };

    const manager = SubscriptionManager.createForTest(
      { subscribe, unsubscribe } as any,
      (userId) => ({ emit: (msg) => emitted[userId]?.push(msg) })
    );

    // First user subscribes -> subscribes to Redis once
    manager.subscribe("u1", "depth@TATA_INR");
    // Duplicate subscription by same user -> ignored
    manager.subscribe("u1", "depth@TATA_INR");
    // Second user subscribes -> reuses existing Redis subscription
    manager.subscribe("u2", "depth@TATA_INR");

    expect(subscribe).toHaveBeenCalledTimes(1);

    // Simulate engine publishing depth update
    manager.redisCallbackHandler(
      JSON.stringify({ stream: "depth@TATA_INR", data: { e: "depth", a: [["1001", "5"]], b: [] } }),
      "depth@TATA_INR"
    );

    expect(emitted.u1).toHaveLength(1);
    expect(emitted.u2).toHaveLength(1);

    // First user leaves -> Redis stays subscribed because u2 is still listening
    manager.userLeft("u1");
    expect(unsubscribe).not.toHaveBeenCalled();

    // Last user leaves -> Redis unsubscribes
    manager.userLeft("u2");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledWith("depth@TATA_INR");
  });
});
