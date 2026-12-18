"use client";

import { useEffect, useState } from "react";
import { getDepth, getTicker, getTrades } from "../../utils/httpClient";
import { SignalingManager } from "../../utils/SignalingManager";
import { Trade } from "../../utils/types";
import { AskTable } from "./AskTable";
import { BidTable } from "./BidTable";

function mergeDepthLevels(
  current: [string, string][] | undefined,
  updates: [string, string][],
  descending: boolean
): [string, string][] {
  const levelMap = new Map<string, string>(current || []);

  for (const [price, qty] of updates) {
    if (Number(qty) <= 0) {
      levelMap.delete(price);
    } else {
      levelMap.set(price, qty);
    }
  }

  return Array.from(levelMap.entries()).sort((a, b) =>
    descending ? Number(b[0]) - Number(a[0]) : Number(a[0]) - Number(b[0])
  );
}

export function Depth({ market }: { market: string }) {
  const [bids, setBids] = useState<[string, string][]>([]);
  const [asks, setAsks] = useState<[string, string][]>([]);
  const [price, setPrice] = useState<string>();

  useEffect(() => {
    const syncSnapshot = () => {
      getDepth(market)
        .then((d) => {
          setBids(mergeDepthLevels([], d.bids || [], true));
          setAsks(mergeDepthLevels([], d.asks || [], false));
        })
        .catch(() => {});

      getTicker(market)
        .then((t) => {
          if (t?.lastPrice) setPrice(t.lastPrice);
        })
        .catch(() => {});

      getTrades(market, 1)
        .then((t) => {
          if (t?.[0]?.price) setPrice(t[0].price);
        })
        .catch(() => {});
    };

    const manager = SignalingManager.getInstance();

    manager.registerCallback(
      "depth",
      (data: { bids?: [string, string][]; asks?: [string, string][] }) => {
        if (data.bids && data.bids.length > 0) {
          setBids((prev) => mergeDepthLevels(prev, data.bids!, true));
        }
        if (data.asks && data.asks.length > 0) {
          setAsks((prev) => mergeDepthLevels(prev, data.asks!, false));
        }
      },
      `DEPTH-${market}`
    );

    manager.registerCallback(
      "trade",
      (trade: Trade) => {
        if (trade?.price) {
          setPrice(trade.price);
        }
      },
      `DEPTH-TRADE-${market}`
    );

    manager.registerCallback("reconnect", syncSnapshot, `DEPTH-RECONNECT-${market}`);

    manager.sendMessage({
      method: "SUBSCRIBE",
      params: [`depth@${market}`, `trade@${market}`],
    });

    syncSnapshot();

    return () => {
      manager.sendMessage({
        method: "UNSUBSCRIBE",
        params: [`depth@${market}`, `trade@${market}`],
      });
      manager.deRegisterCallback("depth", `DEPTH-${market}`);
      manager.deRegisterCallback("trade", `DEPTH-TRADE-${market}`);
      manager.deRegisterCallback("reconnect", `DEPTH-RECONNECT-${market}`);
    };
  }, [market]);

  return (
    <div>
      <TableHeader />
      <AskTable asks={asks} />
      {price && <div className="py-1 font-medium text-sm">{price}</div>}
      <BidTable bids={bids} />
    </div>
  );
}

function TableHeader() {
  return (
    <div className="flex justify-between text-xs">
      <div className="text-white">Price</div>
      <div className="text-slate-500">Size</div>
      <div className="text-slate-500">Total</div>
    </div>
  );
}
