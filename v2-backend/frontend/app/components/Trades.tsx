"use client";

import { useEffect, useState } from "react";
import { getTrades } from "../utils/httpClient";
import { SignalingManager } from "../utils/SignalingManager";
import { Trade } from "../utils/types";

export function Trades({ market }: { market: string }) {
  const [trades, setTrades] = useState<Trade[]>([]);

  useEffect(() => {
    const fetchInitial = () => {
      getTrades(market, 30)
        .then((data) => setTrades(data))
        .catch(() => {});
    };

    const manager = SignalingManager.getInstance();

    manager.registerCallback(
      "trade",
      (trade: Trade) => {
        setTrades((prev) => {
          if (prev.some((t) => t.id === trade.id)) return prev;
          return [trade, ...prev].slice(0, 50);
        });
      },
      `TRADES-${market}`
    );

    manager.registerCallback("reconnect", fetchInitial, `TRADES-RECONNECT-${market}`);
    manager.sendMessage({ method: "SUBSCRIBE", params: [`trade@${market}`] });
    fetchInitial();

    return () => {
      manager.sendMessage({ method: "UNSUBSCRIBE", params: [`trade@${market}`] });
      manager.deRegisterCallback("trade", `TRADES-${market}`);
      manager.deRegisterCallback("reconnect", `TRADES-RECONNECT-${market}`);
    };
  }, [market]);

  return (
    <div className="flex flex-col text-xs px-2 py-1">
      <div className="flex justify-between text-slate-400 pb-1 border-b border-slate-800">
        <span>Price</span>
        <span>Qty</span>
        <span>Time</span>
      </div>
      <div className="flex flex-col gap-1 mt-1 max-h-[300px] overflow-y-auto">
        {trades.map((trade) => (
          <div key={trade.id} className="flex justify-between tabular-nums">
            <span
              className={
                trade.isBuyerMaker ? "text-red-400" : "text-green-400"
              }
            >
              {trade.price}
            </span>
            <span>{trade.quantity}</span>
            <span className="text-slate-400">
              {new Date(trade.timestamp).toLocaleTimeString()}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
