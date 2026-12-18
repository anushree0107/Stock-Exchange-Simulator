import fs from "fs";
import path from "path";

export type EngineEvent =
  | {
      seq: number;
      timestamp: number;
      type: "ORDER_CREATED";
      data: {
        orderId: string;
        market: string;
        price: string;
        quantity: string;
        side: "buy" | "sell";
        userId: string;
        idempotencyKey?: string;
      };
    }
  | {
      seq: number;
      timestamp: number;
      type: "ORDER_CANCELLED";
      data: {
        orderId: string;
        market: string;
        userId: string;
      };
    }
  | {
      seq: number;
      timestamp: number;
      type: "ON_RAMP";
      data: {
        userId: string;
        amount: string;
        txnId: string;
      };
    }
  | {
      seq: number;
      timestamp: number;
      type: "TRADE_EXECUTED";
      data: {
        market: string;
        tradeId: number;
        price: string;
        quantity: string;
        quoteQuantity: string;
        makerOrderId: string;
        takerOrderId: string;
        makerUserId: string;
        takerUserId: string;
        takerSide: "buy" | "sell";
      };
    }
  | {
      seq: number;
      timestamp: number;
      type: "BALANCE_CHANGED";
      data: {
        userId: string;
        asset: string;
        available: string;
        locked: string;
        reason: string;
      };
    };

export type NewEngineEvent =
  | {
      type: "ORDER_CREATED";
      timestamp?: number;
      data: Extract<EngineEvent, { type: "ORDER_CREATED" }>["data"];
    }
  | {
      type: "ORDER_CANCELLED";
      timestamp?: number;
      data: Extract<EngineEvent, { type: "ORDER_CANCELLED" }>["data"];
    }
  | {
      type: "ON_RAMP";
      timestamp?: number;
      data: Extract<EngineEvent, { type: "ON_RAMP" }>["data"];
    }
  | {
      type: "TRADE_EXECUTED";
      timestamp?: number;
      data: Extract<EngineEvent, { type: "TRADE_EXECUTED" }>["data"];
    }
  | {
      type: "BALANCE_CHANGED";
      timestamp?: number;
      data: Extract<EngineEvent, { type: "BALANCE_CHANGED" }>["data"];
    };

export class EventLog {
  private readonly filePath: string;
  private lastSeq: number = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.lastSeq = this.detectLastSeq();
  }

  private detectLastSeq(): number {
    if (!fs.existsSync(this.filePath)) {
      return 0;
    }
    const events = this.readAll();
    return events.length > 0 ? events[events.length - 1].seq : 0;
  }

  public getLastSeq(): number {
    return this.lastSeq;
  }

  public append(event: NewEngineEvent): EngineEvent {
    const seq = ++this.lastSeq;
    const fullEvent: EngineEvent = {
      ...event,
      seq,
      timestamp: event.timestamp ?? Date.now(),
    } as EngineEvent;

    fs.appendFileSync(this.filePath, JSON.stringify(fullEvent) + "\n", {
      encoding: "utf8",
    });
    return fullEvent;
  }

  public readAll(): EngineEvent[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const content = fs.readFileSync(this.filePath, "utf8");
    const lines = content.split("\n").filter((l) => l.trim().length > 0);
    const events: EngineEvent[] = [];

    for (const line of lines) {
      try {
        events.push(JSON.parse(line) as EngineEvent);
      } catch {
        // Ignore truncated trailing line caused by an unclean power loss mid-write
        break;
      }
    }
    return events;
  }

  public readAfter(afterSeq: number): EngineEvent[] {
    return this.readAll().filter((e) => e.seq > afterSeq);
  }
}
