import {
  fromScaled,
  fromScaledNumber,
  minBigInt,
  mulScaledCeil,
  mulScaledFloor,
  toScaled,
} from "./decimal";

export const BASE_CURRENCY = "INR";

export interface Order {
  price: number;
  quantity: number;
  orderId: string;
  filled: number;
  side: "buy" | "sell";
  userId: string;
}

export interface Fill {
  price: string;
  qty: number;
  qtyScaled: bigint;
  priceScaled: bigint;
  quoteCostScaled: bigint;
  makerLockedReleasedScaled: bigint;
  tradeId: number;
  otherUserId: string;
  markerOrderId: string;
}

interface OrderNode {
  orderId: string;
  userId: string;
  side: "buy" | "sell";
  priceScaled: bigint;
  quantityScaled: bigint;
  filledScaled: bigint;
  /** Exact quote (for buy) or base (for sell) currently locked for this resting order */
  lockedRemainingScaled: bigint;
  prev: OrderNode | null;
  next: OrderNode | null;
}

interface PriceLevel {
  priceScaled: bigint;
  totalRemainingScaled: bigint;
  head: OrderNode | null;
  tail: OrderNode | null;
}

export interface CancelledOrderResult {
  orderId: string;
  userId: string;
  side: "buy" | "sell";
  price: string;
  priceScaled: bigint;
  executedQty: number;
  executedQtyScaled: bigint;
  remainingQty: number;
  remainingQtyScaled: bigint;
  lockedRefundScaled: bigint;
}

export class Orderbook {
  private bidLevels: Map<bigint, PriceLevel> = new Map();
  private askLevels: Map<bigint, PriceLevel> = new Map();
  /** Sorted descending (highest bid at index 0) */
  private bidPrices: bigint[] = [];
  /** Sorted ascending (lowest ask at index 0) */
  private askPrices: bigint[] = [];
  /** O(1) lookup by orderId */
  private orderIndex: Map<string, OrderNode> = new Map();
  /** O(k) lookup of open orderIds per user */
  private userOrders: Map<string, Set<string>> = new Map();

  baseAsset: string;
  quoteAsset: string = BASE_CURRENCY;
  lastTradeId: number;
  currentPrice: number;
  currentPriceScaled: bigint;

  constructor(
    baseAsset: string,
    bids: Order[],
    asks: Order[],
    lastTradeId: number,
    currentPrice: number,
    quoteAsset: string = BASE_CURRENCY
  ) {
    this.baseAsset = baseAsset;
    this.quoteAsset = quoteAsset;
    this.lastTradeId = lastTradeId || 0;
    this.currentPrice = currentPrice || 0;
    this.currentPriceScaled = currentPrice ? toScaled(currentPrice) : 0n;

    // Restore resting orders preserving price-time priority
    for (const bid of bids) {
      this.insertRestingOrder(this.toOrderNode(bid));
    }
    for (const ask of asks) {
      this.insertRestingOrder(this.toOrderNode(ask));
    }
  }

  private toOrderNode(order: Order): OrderNode {
    const priceScaled = toScaled(order.price);
    const quantityScaled = toScaled(order.quantity);
    const filledScaled = toScaled(order.filled || 0);
    const remainingScaled = quantityScaled - filledScaled;
    const lockedRemainingScaled =
      order.side === "buy"
        ? mulScaledCeil(priceScaled, remainingScaled)
        : remainingScaled;

    return {
      orderId: order.orderId,
      userId: order.userId,
      side: order.side,
      priceScaled,
      quantityScaled,
      filledScaled,
      lockedRemainingScaled,
      prev: null,
      next: null,
    };
  }

  private toPublicOrder(node: OrderNode): Order {
    return {
      orderId: node.orderId,
      userId: node.userId,
      side: node.side,
      price: fromScaledNumber(node.priceScaled),
      quantity: fromScaledNumber(node.quantityScaled),
      filled: fromScaledNumber(node.filledScaled),
    };
  }

  /**
   * Returns all resting bids in strict price-time priority order (highest price first, FIFO).
   */
  get bids(): Order[] {
    const result: Order[] = [];
    for (const price of this.bidPrices) {
      const level = this.bidLevels.get(price);
      let curr = level?.head ?? null;
      while (curr) {
        result.push(this.toPublicOrder(curr));
        curr = curr.next;
      }
    }
    return result;
  }

  /**
   * Returns all resting asks in strict price-time priority order (lowest price first, FIFO).
   */
  get asks(): Order[] {
    const result: Order[] = [];
    for (const price of this.askPrices) {
      const level = this.askLevels.get(price);
      let curr = level?.head ?? null;
      while (curr) {
        result.push(this.toPublicOrder(curr));
        curr = curr.next;
      }
    }
    return result;
  }

  ticker() {
    return `${this.baseAsset}_${this.quoteAsset}`;
  }

  getSnapshot() {
    return {
      baseAsset: this.baseAsset,
      quoteAsset: this.quoteAsset,
      bids: this.bids,
      asks: this.asks,
      lastTradeId: this.lastTradeId,
      currentPrice: this.currentPrice,
    };
  }

  getOrder(orderId: string): Order | undefined {
    const node = this.orderIndex.get(orderId);
    return node ? this.toPublicOrder(node) : undefined;
  }

  getBestBidPrice(): string | null {
    return this.bidPrices.length > 0 ? fromScaled(this.bidPrices[0]) : null;
  }

  getBestAskPrice(): string | null {
    return this.askPrices.length > 0 ? fromScaled(this.askPrices[0]) : null;
  }

  /** Binary search insertion into sorted price array */
  private insertPriceSorted(prices: bigint[], price: bigint, descending: boolean) {
    let lo = 0;
    let hi = prices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const cmp = descending ? prices[mid] > price : prices[mid] < price;
      if (cmp) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    prices.splice(lo, 0, price);
  }

  /** Binary search removal from sorted price array */
  private removePriceSorted(prices: bigint[], price: bigint, descending: boolean) {
    let lo = 0;
    let hi = prices.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (prices[mid] === price) {
        prices.splice(mid, 1);
        return;
      }
      const goRight = descending ? prices[mid] > price : prices[mid] < price;
      if (goRight) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }

  private insertRestingOrder(node: OrderNode) {
    const remaining = node.quantityScaled - node.filledScaled;
    if (remaining <= 0n) return;

    const isBuy = node.side === "buy";
    const levels = isBuy ? this.bidLevels : this.askLevels;
    const prices = isBuy ? this.bidPrices : this.askPrices;

    let level = levels.get(node.priceScaled);
    if (!level) {
      level = {
        priceScaled: node.priceScaled,
        totalRemainingScaled: 0n,
        head: null,
        tail: null,
      };
      levels.set(node.priceScaled, level);
      this.insertPriceSorted(prices, node.priceScaled, isBuy);
    }

    // Append to tail for strict FIFO within price level
    node.prev = level.tail;
    node.next = null;
    if (level.tail) {
      level.tail.next = node;
    } else {
      level.head = node;
    }
    level.tail = node;
    level.totalRemainingScaled += remaining;

    this.orderIndex.set(node.orderId, node);
    let userSet = this.userOrders.get(node.userId);
    if (!userSet) {
      userSet = new Set();
      this.userOrders.set(node.userId, userSet);
    }
    userSet.add(node.orderId);
  }

  private removeRestingNode(node: OrderNode, subtractRemaining: boolean) {
    const isBuy = node.side === "buy";
    const levels = isBuy ? this.bidLevels : this.askLevels;
    const prices = isBuy ? this.bidPrices : this.askPrices;
    const level = levels.get(node.priceScaled);

    if (level) {
      if (node.prev) {
        node.prev.next = node.next;
      } else {
        level.head = node.next;
      }
      if (node.next) {
        node.next.prev = node.prev;
      } else {
        level.tail = node.prev;
      }

      if (subtractRemaining) {
        const remaining = node.quantityScaled - node.filledScaled;
        level.totalRemainingScaled -= remaining;
      }

      if (!level.head) {
        levels.delete(node.priceScaled);
        this.removePriceSorted(prices, node.priceScaled, isBuy);
      }
    }

    node.prev = null;
    node.next = null;
    this.orderIndex.delete(node.orderId);

    const userSet = this.userOrders.get(node.userId);
    if (userSet) {
      userSet.delete(node.orderId);
      if (userSet.size === 0) {
        this.userOrders.delete(node.userId);
      }
    }
  }

  addOrder(order: Order): {
    executedQty: number;
    executedQtyScaled: bigint;
    remainingQtyScaled: bigint;
    restingLockedScaled: bigint;
    fills: Fill[];
  } {
    const priceScaled = toScaled(order.price);
    const quantityScaled = toScaled(order.quantity);

    if (priceScaled <= 0n || quantityScaled <= 0n) {
      throw new Error("Order price and quantity must be positive");
    }

    const { fills, executedQtyScaled } =
      order.side === "buy"
        ? this.matchBidScaled(priceScaled, quantityScaled, order.userId)
        : this.matchAskScaled(priceScaled, quantityScaled, order.userId);

    const remainingQtyScaled = quantityScaled - executedQtyScaled;
    const executedQty = fromScaledNumber(executedQtyScaled);
    order.filled = executedQty;

    let restingLockedScaled = 0n;
    if (remainingQtyScaled > 0n) {
      restingLockedScaled =
        order.side === "buy"
          ? mulScaledCeil(priceScaled, remainingQtyScaled)
          : remainingQtyScaled;

      const node: OrderNode = {
        orderId: order.orderId,
        userId: order.userId,
        side: order.side,
        priceScaled,
        quantityScaled,
        filledScaled: executedQtyScaled,
        lockedRemainingScaled: restingLockedScaled,
        prev: null,
        next: null,
      };
      this.insertRestingOrder(node);
    }

    return {
      executedQty,
      executedQtyScaled,
      remainingQtyScaled,
      restingLockedScaled,
      fills,
    };
  }

  private matchBidScaled(
    limitPriceScaled: bigint,
    quantityScaled: bigint,
    takerUserId: string
  ): { fills: Fill[]; executedQtyScaled: bigint } {
    const fills: Fill[] = [];
    let executedQtyScaled = 0n;

    let levelIdx = 0;
    while (levelIdx < this.askPrices.length && executedQtyScaled < quantityScaled) {
      const askPrice = this.askPrices[levelIdx];
      if (askPrice > limitPriceScaled) {
        // Asks are sorted ascending; no further price level can match
        break;
      }

      const level = this.askLevels.get(askPrice);
      if (!level) {
        levelIdx++;
        continue;
      }

      let curr = level.head;
      while (curr && executedQtyScaled < quantityScaled) {
        const next = curr.next;

        // Self-trade prevention
        if (curr.userId === takerUserId) {
          curr = next;
          continue;
        }

        const askRemaining = curr.quantityScaled - curr.filledScaled;
        const fillQtyScaled = minBigInt(
          quantityScaled - executedQtyScaled,
          askRemaining
        );

        executedQtyScaled += fillQtyScaled;
        curr.filledScaled += fillQtyScaled;
        level.totalRemainingScaled -= fillQtyScaled;

        const newAskRemaining = curr.quantityScaled - curr.filledScaled;
        const makerLockedReleasedScaled = fillQtyScaled; // Sell order locks base qty
        curr.lockedRemainingScaled = newAskRemaining;

        const quoteCostScaled = mulScaledFloor(askPrice, fillQtyScaled);

        this.currentPriceScaled = askPrice;
        this.currentPrice = fromScaledNumber(askPrice);

        fills.push({
          price: fromScaled(askPrice),
          qty: fromScaledNumber(fillQtyScaled),
          qtyScaled: fillQtyScaled,
          priceScaled: askPrice,
          quoteCostScaled,
          makerLockedReleasedScaled,
          tradeId: this.lastTradeId++,
          otherUserId: curr.userId,
          markerOrderId: curr.orderId,
        });

        if (newAskRemaining === 0n) {
          // Level totalRemaining already decremented above
          this.removeRestingNode(curr, false);
        }

        curr = next;
      }

      // Only advance index if this price level was not deleted during removal
      if (this.askPrices[levelIdx] === askPrice) {
        levelIdx++;
      }
    }

    return { fills, executedQtyScaled };
  }

  private matchAskScaled(
    limitPriceScaled: bigint,
    quantityScaled: bigint,
    takerUserId: string
  ): { fills: Fill[]; executedQtyScaled: bigint } {
    const fills: Fill[] = [];
    let executedQtyScaled = 0n;

    let levelIdx = 0;
    while (levelIdx < this.bidPrices.length && executedQtyScaled < quantityScaled) {
      const bidPrice = this.bidPrices[levelIdx];
      if (bidPrice < limitPriceScaled) {
        // Bids are sorted descending; no further price level can match
        break;
      }

      const level = this.bidLevels.get(bidPrice);
      if (!level) {
        levelIdx++;
        continue;
      }

      let curr = level.head;
      while (curr && executedQtyScaled < quantityScaled) {
        const next = curr.next;

        // Self-trade prevention
        if (curr.userId === takerUserId) {
          curr = next;
          continue;
        }

        const bidRemaining = curr.quantityScaled - curr.filledScaled;
        const fillQtyScaled = minBigInt(
          quantityScaled - executedQtyScaled,
          bidRemaining
        );

        executedQtyScaled += fillQtyScaled;
        curr.filledScaled += fillQtyScaled;
        level.totalRemainingScaled -= fillQtyScaled;

        const newBidRemaining = curr.quantityScaled - curr.filledScaled;
        const newBidLockedNeeded = mulScaledCeil(bidPrice, newBidRemaining);
        const makerLockedReleasedScaled =
          curr.lockedRemainingScaled - newBidLockedNeeded;
        curr.lockedRemainingScaled = newBidLockedNeeded;

        const quoteCostScaled = mulScaledFloor(bidPrice, fillQtyScaled);

        this.currentPriceScaled = bidPrice;
        this.currentPrice = fromScaledNumber(bidPrice);

        fills.push({
          price: fromScaled(bidPrice),
          qty: fromScaledNumber(fillQtyScaled),
          qtyScaled: fillQtyScaled,
          priceScaled: bidPrice,
          quoteCostScaled,
          makerLockedReleasedScaled,
          tradeId: this.lastTradeId++,
          otherUserId: curr.userId,
          markerOrderId: curr.orderId,
        });

        if (newBidRemaining === 0n) {
          this.removeRestingNode(curr, false);
        }

        curr = next;
      }

      if (this.bidPrices[levelIdx] === bidPrice) {
        levelIdx++;
      }
    }

    return { fills, executedQtyScaled };
  }

  /**
   * O(P) aggregated & sorted depth directly from price-level totals.
   * Bids sorted descending, asks sorted ascending.
   */
  getDepth(): { bids: [string, string][]; asks: [string, string][] } {
    const bids: [string, string][] = [];
    for (const price of this.bidPrices) {
      const level = this.bidLevels.get(price);
      if (level && level.totalRemainingScaled > 0n) {
        bids.push([fromScaled(price), fromScaled(level.totalRemainingScaled)]);
      }
    }

    const asks: [string, string][] = [];
    for (const price of this.askPrices) {
      const level = this.askLevels.get(price);
      if (level && level.totalRemainingScaled > 0n) {
        asks.push([fromScaled(price), fromScaled(level.totalRemainingScaled)]);
      }
    }

    return { bids, asks };
  }

  getDepthAtPrice(side: "buy" | "sell", priceScaled: bigint): [string, string] {
    const level =
      side === "buy"
        ? this.bidLevels.get(priceScaled)
        : this.askLevels.get(priceScaled);
    return [
      fromScaled(priceScaled),
      level ? fromScaled(level.totalRemainingScaled) : "0",
    ];
  }

  getOpenOrders(userId: string): Order[] {
    const orderIds = this.userOrders.get(userId);
    if (!orderIds) return [];

    const orders: Order[] = [];
    for (const id of orderIds) {
      const node = this.orderIndex.get(id);
      if (node) {
        orders.push(this.toPublicOrder(node));
      }
    }
    return orders;
  }

  /**
   * O(1) order cancellation with ownership check.
   */
  cancelOrder(orderId: string, userId?: string): CancelledOrderResult {
    const node = this.orderIndex.get(orderId);
    if (!node) {
      throw new Error("Order not found");
    }
    if (userId !== undefined && node.userId !== userId) {
      throw new Error("Unauthorized: cannot cancel another user's order");
    }

    const remainingQtyScaled = node.quantityScaled - node.filledScaled;
    const result: CancelledOrderResult = {
      orderId: node.orderId,
      userId: node.userId,
      side: node.side,
      price: fromScaled(node.priceScaled),
      priceScaled: node.priceScaled,
      executedQty: fromScaledNumber(node.filledScaled),
      executedQtyScaled: node.filledScaled,
      remainingQty: fromScaledNumber(remainingQtyScaled),
      remainingQtyScaled,
      lockedRefundScaled: node.lockedRemainingScaled,
    };

    this.removeRestingNode(node, true);
    return result;
  }

  cancelBid(order: Order): number | undefined {
    const node = this.orderIndex.get(order.orderId);
    if (!node || node.side !== "buy") return undefined;
    const price = fromScaledNumber(node.priceScaled);
    this.removeRestingNode(node, true);
    return price;
  }

  cancelAsk(order: Order): number | undefined {
    const node = this.orderIndex.get(order.orderId);
    if (!node || node.side !== "sell") return undefined;
    const price = fromScaledNumber(node.priceScaled);
    this.removeRestingNode(node, true);
    return price;
  }
}
