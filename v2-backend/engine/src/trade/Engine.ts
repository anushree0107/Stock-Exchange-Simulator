import crypto from "crypto";
import fs from "fs";
import path from "path";
import { log } from "../logger";
import { RedisManager } from "../RedisManager";
import { ORDER_UPDATE, TRADE_ADDED } from "../types/index";
import {
  CANCEL_ORDER,
  CREATE_ORDER,
  GET_DEPTH,
  GET_OPEN_ORDERS,
  GET_TICKERS,
  MessageFromApi,
  ON_RAMP,
} from "../types/fromApi";
import { MessageToApi } from "../types/toApi";
import {
  fromScaled,
  fromScaledNumber,
  mulScaledCeil,
  toScaled,
} from "./decimal";
import { EngineEvent, EventLog } from "./EventLog";
import { BASE_CURRENCY, Fill, Order, Orderbook } from "./Orderbook";

export { BASE_CURRENCY };

interface ScaledAssetBalance {
  available: bigint;
  locked: bigint;
}

interface UserBalance {
  [asset: string]: ScaledAssetBalance;
}

export interface PublicAssetBalance {
  available: number;
  locked: number;
  availableStr: string;
  lockedStr: string;
  availableScaled: bigint;
  lockedScaled: bigint;
}

interface MarketStats {
  firstPriceScaled: bigint;
  lastPriceScaled: bigint;
  highScaled: bigint;
  lowScaled: bigint;
  volumeScaled: bigint;
  quoteVolumeScaled: bigint;
  trades: number;
}

export interface EngineOptions {
  snapshotPath?: string;
  eventLogPath?: string;
  withSnapshot?: boolean;
  enableEventLog?: boolean;
  enableSnapshotInterval?: boolean;
  snapshotIntervalMs?: number;
}

export class Engine {
  private orderbooks: Orderbook[] = [];
  private balances: Map<string, UserBalance> = new Map();
  private marketStats: Map<string, MarketStats> = new Map();
  private idempotencyCache: Map<string, MessageToApi> = new Map();
  private processedOnRampTxns: Set<string> = new Set();

  private readonly snapshotPath: string;
  private readonly eventLog?: EventLog;
  private lastAppliedSeq: number = 0;
  private isReplaying: boolean = false;
  private snapshotTimer?: ReturnType<typeof setInterval>;

  constructor(options: EngineOptions = {}) {
    this.snapshotPath =
      options.snapshotPath ??
      process.env.SNAPSHOT_PATH ??
      path.resolve(process.cwd(), "snapshot.json");

    const withSnapshot =
      options.withSnapshot ?? Boolean(process.env.WITH_SNAPSHOT);
    const enableEventLog =
      options.enableEventLog ??
      (process.env.NODE_ENV !== "test" || Boolean(options.eventLogPath));

    const eventLogPath =
      options.eventLogPath ??
      process.env.EVENT_LOG_PATH ??
      path.resolve(process.cwd(), "events.jsonl");

    if (enableEventLog) {
      this.eventLog = new EventLog(eventLogPath);
    }

    let loadedSnapshot = false;
    if (withSnapshot && fs.existsSync(this.snapshotPath)) {
      try {
        const raw = fs.readFileSync(this.snapshotPath, "utf8");
        this.restoreFromSnapshotObject(JSON.parse(raw));
        loadedSnapshot = true;
      } catch (e: any) {
        log("error", "engine", "Failed to load snapshot; falling back to clean state", {
          error: e?.message,
        });
      }
    }

    if (!loadedSnapshot) {
      this.orderbooks = [new Orderbook(`TATA`, [], [], 0, 0)];
      this.setBaseBalances();
      this.lastAppliedSeq = 0;
    }

    // Deterministic crash recovery: replay events logged after the loaded snapshot
    if (this.eventLog) {
      const pendingEvents = this.eventLog.readAfter(this.lastAppliedSeq);
      if (pendingEvents.length > 0) {
        this.replayEvents(pendingEvents);
      }
    }

    const enableInterval =
      options.enableSnapshotInterval ?? process.env.NODE_ENV !== "test";
    if (enableInterval) {
      this.snapshotTimer = setInterval(() => {
        this.saveSnapshot();
      }, options.snapshotIntervalMs ?? 3000);
    }
  }

  public stop() {
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = undefined;
    }
  }

  private restoreFromSnapshotObject(snapshot: any) {
    this.orderbooks = (snapshot.orderbooks || []).map(
      (o: any) =>
        new Orderbook(
          o.baseAsset,
          o.bids || [],
          o.asks || [],
          o.lastTradeId || 0,
          o.currentPrice || 0,
          o.quoteAsset || BASE_CURRENCY
        )
    );

    this.balances = new Map();
    for (const [userId, assets] of (snapshot.balances || []) as [
      string,
      Record<string, { available: string | number; locked: string | number }>
    ][]) {
      const userBal: UserBalance = {};
      for (const [asset, bal] of Object.entries(assets)) {
        userBal[asset] = {
          available: toScaled(bal.available),
          locked: toScaled(bal.locked),
        };
      }
      this.balances.set(userId, userBal);
    }

    this.marketStats = new Map();
    for (const [market, stats] of (snapshot.marketStats || []) as [
      string,
      {
        firstPrice: string;
        lastPrice: string;
        high: string;
        low: string;
        volume: string;
        quoteVolume: string;
        trades: number;
      }
    ][]) {
      this.marketStats.set(market, {
        firstPriceScaled: toScaled(stats.firstPrice),
        lastPriceScaled: toScaled(stats.lastPrice),
        highScaled: toScaled(stats.high),
        lowScaled: toScaled(stats.low),
        volumeScaled: toScaled(stats.volume),
        quoteVolumeScaled: toScaled(stats.quoteVolume),
        trades: stats.trades,
      });
    }

    this.idempotencyCache = new Map(snapshot.idempotencyCache || []);
    this.processedOnRampTxns = new Set(snapshot.processedOnRampTxns || []);
    this.lastAppliedSeq = snapshot.lastSeq || 0;
  }

  private replayEvents(events: EngineEvent[]) {
    this.isReplaying = true;
    try {
      for (const event of events) {
        if (event.seq <= this.lastAppliedSeq) continue;

        switch (event.type) {
          case "ORDER_CREATED": {
            const { orderId, market, price, quantity, side, userId, idempotencyKey } =
              event.data;
            const res = this.createOrder(
              market,
              price,
              quantity,
              side,
              userId,
              orderId,
              idempotencyKey
            );
            if (idempotencyKey) {
              this.idempotencyCache.set(idempotencyKey, {
                type: "ORDER_PLACED",
                payload: {
                  orderId: res.orderId,
                  executedQty: res.executedQty,
                  fills: res.fills.map((f) => ({
                    price: f.price,
                    qty: f.qty,
                    tradeId: f.tradeId,
                  })),
                },
              });
            }
            break;
          }
          case "ORDER_CANCELLED": {
            const { orderId, market, userId } = event.data;
            this.cancelOrder(market, orderId, userId);
            break;
          }
          case "ON_RAMP": {
            const { userId, amount, txnId } = event.data;
            this.onRamp(userId, amount, txnId);
            break;
          }
          case "TRADE_EXECUTED":
          case "BALANCE_CHANGED":
            // Audit events are derived outputs of command events above
            break;
        }
        this.lastAppliedSeq = event.seq;
      }
    } finally {
      this.isReplaying = false;
    }
  }

  private getOrInitAssetBalance(
    userId: string,
    asset: string
  ): ScaledAssetBalance {
    let userBalance = this.balances.get(userId);
    if (!userBalance) {
      userBalance = {};
      this.balances.set(userId, userBalance);
    }
    if (!userBalance[asset]) {
      userBalance[asset] = { available: 0n, locked: 0n };
    }
    return userBalance[asset];
  }

  getBalance(userId: string, asset: string): PublicAssetBalance {
    const bal = this.getOrInitAssetBalance(userId, asset);
    return {
      available: fromScaledNumber(bal.available),
      locked: fromScaledNumber(bal.locked),
      availableStr: fromScaled(bal.available),
      lockedStr: fromScaled(bal.locked),
      availableScaled: bal.available,
      lockedScaled: bal.locked,
    };
  }

  getOrderbook(market: string): Orderbook | undefined {
    return this.orderbooks.find((o) => o.ticker() === market);
  }

  getLastAppliedSeq(): number {
    return this.lastAppliedSeq;
  }

  /**
   * Atomic snapshot write (write temp file + rename) so crashes mid-write never corrupt state.
   */
  saveSnapshot() {
    const serializedBalances: [
      string,
      Record<string, { available: string; locked: string }>
    ][] = [];

    for (const [userId, assets] of this.balances.entries()) {
      const serializedAssets: Record<
        string,
        { available: string; locked: string }
      > = {};
      for (const [asset, bal] of Object.entries(assets)) {
        serializedAssets[asset] = {
          available: fromScaled(bal.available),
          locked: fromScaled(bal.locked),
        };
      }
      serializedBalances.push([userId, serializedAssets]);
    }

    const serializedStats = Array.from(this.marketStats.entries()).map(
      ([market, s]) => [
        market,
        {
          firstPrice: fromScaled(s.firstPriceScaled),
          lastPrice: fromScaled(s.lastPriceScaled),
          high: fromScaled(s.highScaled),
          low: fromScaled(s.lowScaled),
          volume: fromScaled(s.volumeScaled),
          quoteVolume: fromScaled(s.quoteVolumeScaled),
          trades: s.trades,
        },
      ]
    );

    const snapshot = {
      version: 2,
      lastSeq: this.lastAppliedSeq,
      savedAt: Date.now(),
      orderbooks: this.orderbooks.map((o) => o.getSnapshot()),
      balances: serializedBalances,
      marketStats: serializedStats,
      idempotencyCache: Array.from(this.idempotencyCache.entries()).slice(-5000),
      processedOnRampTxns: Array.from(this.processedOnRampTxns).slice(-5000),
    };

    const dir = path.dirname(this.snapshotPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.snapshotPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot), "utf8");
    fs.renameSync(tmpPath, this.snapshotPath);
  }

  process({
    message,
    clientId,
  }: {
    message: MessageFromApi;
    clientId: string;
  }) {
    switch (message.type) {
      case CREATE_ORDER: {
        const idempotencyKey = message.data.idempotencyKey;
        if (idempotencyKey && this.idempotencyCache.has(idempotencyKey)) {
          RedisManager.getInstance().sendToApi(
            clientId,
            this.idempotencyCache.get(idempotencyKey)!
          );
          return;
        }
        try {
          const { executedQty, fills, orderId } = this.createOrder(
            message.data.market,
            message.data.price,
            message.data.quantity,
            message.data.side,
            message.data.userId,
            undefined,
            idempotencyKey
          );
          const reply: MessageToApi = {
            type: "ORDER_PLACED",
            payload: {
              orderId,
              executedQty,
              fills: fills.map((f) => ({
                price: f.price,
                qty: f.qty,
                tradeId: f.tradeId,
              })),
            },
          };
          if (idempotencyKey) {
            this.idempotencyCache.set(idempotencyKey, reply);
          }
          RedisManager.getInstance().sendToApi(clientId, reply);
        } catch (e: any) {
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ERROR",
            payload: {
              message: e?.message || "Failed to place order",
              code: this.classifyErrorCode(e?.message),
            },
          });
        }
        break;
      }
      case CANCEL_ORDER:
        try {
          const result = this.cancelOrder(
            message.data.market,
            message.data.orderId,
            message.data.userId
          );
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ORDER_CANCELLED",
            payload: {
              orderId: result.orderId,
              executedQty: result.executedQty,
              remainingQty: result.remainingQty,
            },
          });
        } catch (e: any) {
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ERROR",
            payload: {
              message: e?.message || "Failed to cancel order",
              code: this.classifyErrorCode(e?.message),
            },
          });
        }
        break;
      case GET_OPEN_ORDERS:
        try {
          const openOrderbook = this.orderbooks.find(
            (o) => o.ticker() === message.data.market
          );
          if (!openOrderbook) {
            throw new Error("No orderbook found");
          }
          const openOrders = openOrderbook.getOpenOrders(message.data.userId);

          RedisManager.getInstance().sendToApi(clientId, {
            type: "OPEN_ORDERS",
            payload: openOrders,
          });
        } catch (e: any) {
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ERROR",
            payload: {
              message: e?.message || "Failed to fetch open orders",
              code: this.classifyErrorCode(e?.message),
            },
          });
        }
        break;
      case ON_RAMP:
        try {
          this.onRamp(
            message.data.userId,
            message.data.amount,
            message.data.txnId
          );
        } catch (e: any) {
          log("error", "engine", "Error on-ramping funds", {
            error: e?.message,
          });
        }
        break;
      case GET_DEPTH:
        try {
          const market = message.data.market;
          const orderbook = this.orderbooks.find((o) => o.ticker() === market);
          if (!orderbook) {
            throw new Error("No orderbook found");
          }
          RedisManager.getInstance().sendToApi(clientId, {
            type: "DEPTH",
            payload: orderbook.getDepth(),
          });
        } catch (e: any) {
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ERROR",
            payload: {
              message: e?.message || "No orderbook found",
              code: "NOT_FOUND",
            },
          });
        }
        break;
      case GET_TICKERS:
        try {
          const tickers = this.orderbooks.map((orderbook) =>
            this.buildTicker(orderbook)
          );
          RedisManager.getInstance().sendToApi(clientId, {
            type: "TICKERS",
            payload: tickers,
          });
        } catch (e: any) {
          RedisManager.getInstance().sendToApi(clientId, {
            type: "ERROR",
            payload: {
              message: e?.message || "Failed to get tickers",
              code: "GET_TICKERS_FAILED",
            },
          });
        }
        break;
    }
  }

  private classifyErrorCode(message?: string): string {
    if (!message) return "ENGINE_ERROR";
    if (/Unauthorized/i.test(message)) return "UNAUTHORIZED";
    if (/not found|No orderbook/i.test(message)) return "NOT_FOUND";
    if (/Insufficient funds/i.test(message)) return "INSUFFICIENT_FUNDS";
    return "BAD_REQUEST";
  }

  private buildTicker(orderbook: Orderbook) {
    const symbol = orderbook.ticker();
    const stats = this.marketStats.get(symbol);
    if (!stats || stats.trades === 0) {
      return {
        symbol,
        firstPrice: "0",
        lastPrice: fromScaled(orderbook.currentPriceScaled),
        priceChange: "0",
        priceChangePercent: "0",
        high: "0",
        low: "0",
        volume: "0",
        quoteVolume: "0",
      };
    }

    const changeScaled = stats.lastPriceScaled - stats.firstPriceScaled;
    const changePct =
      stats.firstPriceScaled > 0n
        ? (
            (Number(changeScaled) / Number(stats.firstPriceScaled)) *
            100
          ).toFixed(2)
        : "0";

    return {
      symbol,
      firstPrice: fromScaled(stats.firstPriceScaled),
      lastPrice: fromScaled(stats.lastPriceScaled),
      priceChange: fromScaled(changeScaled),
      priceChangePercent: changePct,
      high: fromScaled(stats.highScaled),
      low: fromScaled(stats.lowScaled),
      volume: fromScaled(stats.volumeScaled),
      quoteVolume: fromScaled(stats.quoteVolumeScaled),
    };
  }

  private updateMarketStats(market: string, fills: Fill[]) {
    if (fills.length === 0) return;
    let stats = this.marketStats.get(market);

    for (const fill of fills) {
      if (!stats) {
        stats = {
          firstPriceScaled: fill.priceScaled,
          lastPriceScaled: fill.priceScaled,
          highScaled: fill.priceScaled,
          lowScaled: fill.priceScaled,
          volumeScaled: fill.qtyScaled,
          quoteVolumeScaled: fill.quoteCostScaled,
          trades: 1,
        };
        this.marketStats.set(market, stats);
      } else {
        stats.lastPriceScaled = fill.priceScaled;
        if (fill.priceScaled > stats.highScaled)
          stats.highScaled = fill.priceScaled;
        if (fill.priceScaled < stats.lowScaled)
          stats.lowScaled = fill.priceScaled;
        stats.volumeScaled += fill.qtyScaled;
        stats.quoteVolumeScaled += fill.quoteCostScaled;
        stats.trades += 1;
      }
    }
  }

  addOrderbook(orderbook: Orderbook) {
    this.orderbooks.push(orderbook);
  }

  createOrder(
    market: string,
    price: string,
    quantity: string,
    side: "buy" | "sell",
    userId: string,
    fixedOrderId?: string,
    idempotencyKey?: string
  ) {
    if (!market || typeof market !== "string" || !market.includes("_")) {
      throw new Error("Invalid market");
    }
    if (!userId || typeof userId !== "string" || !userId.trim()) {
      throw new Error("Invalid userId");
    }
    if (side !== "buy" && side !== "sell") {
      throw new Error("Invalid order side");
    }

    const orderbook = this.orderbooks.find((o) => o.ticker() === market);
    if (!orderbook) {
      throw new Error("No orderbook found");
    }

    const [baseAsset, quoteAsset] = market.split("_");
    const priceScaled = toScaled(price);
    const quantityScaled = toScaled(quantity);

    if (priceScaled <= 0n || quantityScaled <= 0n) {
      throw new Error("Price and quantity must be positive");
    }

    const initialLockedScaled = this.checkAndLockFunds(
      baseAsset,
      quoteAsset,
      side,
      userId,
      priceScaled,
      quantityScaled
    );

    const orderId = fixedOrderId ?? crypto.randomUUID();
    const order: Order = {
      price: fromScaledNumber(priceScaled),
      quantity: fromScaledNumber(quantityScaled),
      orderId,
      filled: 0,
      side,
      userId,
    };

    // Persist deterministic command to WAL before executing side-effects
    if (this.eventLog && !this.isReplaying) {
      const ev = this.eventLog.append({
        type: "ORDER_CREATED",
        data: {
          orderId,
          market,
          price: fromScaled(priceScaled),
          quantity: fromScaled(quantityScaled),
          side,
          userId,
          idempotencyKey,
        },
      });
      this.lastAppliedSeq = ev.seq;
    }

    const { fills, executedQty, restingLockedScaled } = orderbook.addOrder(order);

    this.updateBalance(
      userId,
      baseAsset,
      quoteAsset,
      side,
      fills,
      initialLockedScaled,
      restingLockedScaled
    );
    this.updateMarketStats(market, fills);

    // Append audit events for trades & balance changes
    if (this.eventLog && !this.isReplaying) {
      for (const fill of fills) {
        const tev = this.eventLog.append({
          type: "TRADE_EXECUTED",
          data: {
            market,
            tradeId: fill.tradeId,
            price: fill.price,
            quantity: fromScaled(fill.qtyScaled),
            quoteQuantity: fromScaled(fill.quoteCostScaled),
            makerOrderId: fill.markerOrderId,
            takerOrderId: orderId,
            makerUserId: fill.otherUserId,
            takerUserId: userId,
            takerSide: side,
          },
        });
        this.lastAppliedSeq = tev.seq;
      }
      this.recordBalanceAudit(userId, side === "buy" ? quoteAsset : baseAsset, "ORDER_CREATED");
    }

    if (!this.isReplaying) {
      this.createDbTrades(fills, market, side);
      this.updateDbOrders(order, executedQty, fills, market);
      this.publishWsDepthUpdates(fills, priceScaled, side, market);
      this.publishWsTrades(fills, side, market);
      if (fills.length > 0) {
        this.publishWsTicker(orderbook);
      }
    }

    return { executedQty, fills, orderId: order.orderId };
  }

  cancelOrder(market: string, orderId: string, userId: string) {
    if (!userId || typeof userId !== "string" || !userId.trim()) {
      throw new Error("Unauthorized: userId is required to cancel an order");
    }
    if (!orderId || typeof orderId !== "string") {
      throw new Error("Invalid orderId");
    }

    const orderbook = this.orderbooks.find((o) => o.ticker() === market);
    if (!orderbook) {
      throw new Error("No orderbook found");
    }

    const [baseAsset, quoteAsset] = market.split("_");
    const cancelled = orderbook.cancelOrder(orderId, userId);

    if (cancelled.side === "buy") {
      const quoteBal = this.getOrInitAssetBalance(cancelled.userId, quoteAsset);
      quoteBal.available += cancelled.lockedRefundScaled;
      quoteBal.locked -= cancelled.lockedRefundScaled;
    } else {
      const baseBal = this.getOrInitAssetBalance(cancelled.userId, baseAsset);
      baseBal.available += cancelled.lockedRefundScaled;
      baseBal.locked -= cancelled.lockedRefundScaled;
    }

    if (this.eventLog && !this.isReplaying) {
      const ev = this.eventLog.append({
        type: "ORDER_CANCELLED",
        data: { orderId, market, userId },
      });
      this.lastAppliedSeq = ev.seq;
      this.recordBalanceAudit(
        userId,
        cancelled.side === "buy" ? quoteAsset : baseAsset,
        "ORDER_CANCELLED"
      );
    }

    if (!this.isReplaying) {
      RedisManager.getInstance().pushMessage({
        type: ORDER_UPDATE,
        data: {
          orderId: cancelled.orderId,
          executedQty: cancelled.executedQty,
          market,
          status: "CANCELLED",
        },
      });
      this.sendUpdatedDepthAt(cancelled.priceScaled, cancelled.side, market);
    }

    return {
      orderId: cancelled.orderId,
      executedQty: cancelled.executedQty,
      remainingQty: cancelled.remainingQty,
    };
  }

  private recordBalanceAudit(userId: string, asset: string, reason: string) {
    if (!this.eventLog || this.isReplaying) return;
    const bal = this.getOrInitAssetBalance(userId, asset);
    const ev = this.eventLog.append({
      type: "BALANCE_CHANGED",
      data: {
        userId,
        asset,
        available: fromScaled(bal.available),
        locked: fromScaled(bal.locked),
        reason,
      },
    });
    this.lastAppliedSeq = ev.seq;
  }

  updateDbOrders(
    order: Order,
    executedQty: number,
    fills: Fill[],
    market: string
  ) {
    const status =
      executedQty === 0
        ? "OPEN"
        : executedQty < order.quantity
          ? "PARTIALLY_FILLED"
          : "FILLED";

    RedisManager.getInstance().pushMessage({
      type: ORDER_UPDATE,
      data: {
        orderId: order.orderId,
        executedQty: executedQty,
        market: market,
        price: order.price.toString(),
        quantity: order.quantity.toString(),
        side: order.side,
        userId: order.userId,
        status,
      },
    });

    fills.forEach((fill) => {
      RedisManager.getInstance().pushMessage({
        type: ORDER_UPDATE,
        data: {
          orderId: fill.markerOrderId,
          executedQty: fill.qty,
          market,
        },
      });
    });
  }

  createDbTrades(fills: Fill[], market: string, side: "buy" | "sell") {
    fills.forEach((fill) => {
      RedisManager.getInstance().pushMessage({
        type: TRADE_ADDED,
        data: {
          market: market,
          id: fill.tradeId.toString(),
          isBuyerMaker: side === "sell",
          price: fill.price,
          quantity: fromScaled(fill.qtyScaled),
          quoteQuantity: fromScaled(fill.quoteCostScaled),
          timestamp: Date.now(),
        },
      });
    });
  }

  publishWsTrades(fills: Fill[], side: "buy" | "sell", market: string) {
    fills.forEach((fill) => {
      RedisManager.getInstance().publishMessage(`trade@${market}`, {
        stream: `trade@${market}`,
        data: {
          e: "trade",
          t: fill.tradeId,
          m: side === "sell",
          p: fill.price,
          q: fromScaled(fill.qtyScaled),
          s: market,
        },
      });
    });
  }

  publishWsTicker(orderbook: Orderbook) {
    const ticker = this.buildTicker(orderbook);
    RedisManager.getInstance().publishMessage(`ticker@${ticker.symbol}`, {
      stream: `ticker@${ticker.symbol}`,
      data: {
        e: "ticker",
        id: orderbook.lastTradeId,
        s: ticker.symbol,
        c: ticker.lastPrice,
        h: ticker.high,
        l: ticker.low,
        v: ticker.volume,
        V: ticker.quoteVolume,
      },
    });
  }

  sendUpdatedDepthAt(
    priceScaled: bigint,
    side: "buy" | "sell",
    market: string
  ) {
    const orderbook = this.orderbooks.find((o) => o.ticker() === market);
    if (!orderbook) {
      return;
    }
    const levelUpdate = orderbook.getDepthAtPrice(side, priceScaled);

    RedisManager.getInstance().publishMessage(`depth@${market}`, {
      stream: `depth@${market}`,
      data: {
        a: side === "sell" ? [levelUpdate] : [],
        b: side === "buy" ? [levelUpdate] : [],
        e: "depth",
      },
    });
  }

  publishWsDepthUpdates(
    fills: Fill[],
    orderPriceScaled: bigint,
    side: "buy" | "sell",
    market: string
  ) {
    const orderbook = this.orderbooks.find((o) => o.ticker() === market);
    if (!orderbook) {
      return;
    }

    const touchedPrices = new Set<bigint>(fills.map((f) => f.priceScaled));

    if (side === "buy") {
      const updatedAsks: [string, string][] = Array.from(touchedPrices).map(
        (p) => orderbook.getDepthAtPrice("sell", p)
      );
      const bidUpdate = orderbook.getDepthAtPrice("buy", orderPriceScaled);
      RedisManager.getInstance().publishMessage(`depth@${market}`, {
        stream: `depth@${market}`,
        data: {
          a: updatedAsks,
          b: bidUpdate[1] !== "0" ? [bidUpdate] : [],
          e: "depth",
        },
      });
    } else {
      const updatedBids: [string, string][] = Array.from(touchedPrices).map(
        (p) => orderbook.getDepthAtPrice("buy", p)
      );
      const askUpdate = orderbook.getDepthAtPrice("sell", orderPriceScaled);
      RedisManager.getInstance().publishMessage(`depth@${market}`, {
        stream: `depth@${market}`,
        data: {
          a: askUpdate[1] !== "0" ? [askUpdate] : [],
          b: updatedBids,
          e: "depth",
        },
      });
    }
  }

  updateBalance(
    userId: string,
    baseAsset: string,
    quoteAsset: string,
    side: "buy" | "sell",
    fills: Fill[],
    initialLockedScaled: bigint,
    restingLockedScaled: bigint
  ) {
    if (fills.length === 0) return;

    if (side === "buy") {
      let totalQuoteSpentScaled = 0n;
      let totalBaseReceivedScaled = 0n;

      for (const fill of fills) {
        totalQuoteSpentScaled += fill.quoteCostScaled;
        totalBaseReceivedScaled += fill.qtyScaled;

        const makerQuote = this.getOrInitAssetBalance(
          fill.otherUserId,
          quoteAsset
        );
        makerQuote.available += fill.quoteCostScaled;

        const makerBase = this.getOrInitAssetBalance(
          fill.otherUserId,
          baseAsset
        );
        makerBase.locked -= fill.makerLockedReleasedScaled;
      }

      const takerLockedReleased = initialLockedScaled - restingLockedScaled;
      const priceImprovementRefund =
        takerLockedReleased - totalQuoteSpentScaled;

      const takerQuote = this.getOrInitAssetBalance(userId, quoteAsset);
      takerQuote.locked -= takerLockedReleased;
      if (priceImprovementRefund > 0n) {
        takerQuote.available += priceImprovementRefund;
      }

      const takerBase = this.getOrInitAssetBalance(userId, baseAsset);
      takerBase.available += totalBaseReceivedScaled;
    } else {
      let totalQuoteReceivedScaled = 0n;
      let totalBaseSoldScaled = 0n;

      for (const fill of fills) {
        totalQuoteReceivedScaled += fill.quoteCostScaled;
        totalBaseSoldScaled += fill.qtyScaled;

        const makerQuote = this.getOrInitAssetBalance(
          fill.otherUserId,
          quoteAsset
        );
        makerQuote.locked -= fill.makerLockedReleasedScaled;
        const makerRoundingRefund =
          fill.makerLockedReleasedScaled - fill.quoteCostScaled;
        if (makerRoundingRefund > 0n) {
          makerQuote.available += makerRoundingRefund;
        }

        const makerBase = this.getOrInitAssetBalance(
          fill.otherUserId,
          baseAsset
        );
        makerBase.available += fill.qtyScaled;
      }

      const takerQuote = this.getOrInitAssetBalance(userId, quoteAsset);
      takerQuote.available += totalQuoteReceivedScaled;

      const takerBase = this.getOrInitAssetBalance(userId, baseAsset);
      takerBase.locked -= totalBaseSoldScaled;
    }
  }

  checkAndLockFunds(
    baseAsset: string,
    quoteAsset: string,
    side: "buy" | "sell",
    userId: string,
    priceScaled: bigint,
    quantityScaled: bigint
  ): bigint {
    if (side === "buy") {
      const requiredQuote = mulScaledCeil(priceScaled, quantityScaled);
      const quoteBal = this.getOrInitAssetBalance(userId, quoteAsset);
      if (quoteBal.available < requiredQuote) {
        throw new Error("Insufficient funds");
      }
      quoteBal.available -= requiredQuote;
      quoteBal.locked += requiredQuote;
      return requiredQuote;
    } else {
      const baseBal = this.getOrInitAssetBalance(userId, baseAsset);
      if (baseBal.available < quantityScaled) {
        throw new Error("Insufficient funds");
      }
      baseBal.available -= quantityScaled;
      baseBal.locked += quantityScaled;
      return quantityScaled;
    }
  }

  onRamp(userId: string, amount: string | number, txnId?: string) {
    if (txnId && this.processedOnRampTxns.has(txnId)) {
      return; // Idempotent on-ramp deduplication
    }
    const amountScaled = toScaled(amount);
    if (amountScaled <= 0n) {
      throw new Error("On-ramp amount must be positive");
    }
    const baseBal = this.getOrInitAssetBalance(userId, BASE_CURRENCY);
    baseBal.available += amountScaled;
    if (txnId) {
      this.processedOnRampTxns.add(txnId);
    }

    if (this.eventLog && !this.isReplaying) {
      const ev = this.eventLog.append({
        type: "ON_RAMP",
        data: {
          userId,
          amount: fromScaled(amountScaled),
          txnId: txnId || crypto.randomUUID(),
        },
      });
      this.lastAppliedSeq = ev.seq;
      this.recordBalanceAudit(userId, BASE_CURRENCY, "ON_RAMP");
    }
  }

  setBaseBalances() {
    const initial = toScaled("10000000");
    for (const userId of ["1", "2", "5"]) {
      this.balances.set(userId, {
        [BASE_CURRENCY]: {
          available: initial,
          locked: 0n,
        },
        TATA: {
          available: initial,
          locked: 0n,
        },
      });
    }
  }
}
