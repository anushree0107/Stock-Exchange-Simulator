import { RedisClientType, createClient } from "redis";
import { log } from "./logger";
import { ORDER_UPDATE, TRADE_ADDED } from "./types";
import { MessageToApi } from "./types/toApi";
import { WsMessage } from "./types/toWs";

export type DbMessage =
  | {
      type: typeof TRADE_ADDED;
      data: {
        id: string;
        isBuyerMaker: boolean;
        price: string;
        quantity: string;
        quoteQuantity: string;
        timestamp: number;
        market: string;
      };
    }
  | {
      type: typeof ORDER_UPDATE;
      data: {
        orderId: string;
        executedQty: number;
        market?: string;
        price?: string;
        quantity?: string;
        side?: "buy" | "sell";
        userId?: string;
        status?: "OPEN" | "PARTIALLY_FILLED" | "FILLED" | "CANCELLED";
      };
    };

export class RedisManager {
  private client: RedisClientType;
  private static instance: RedisManager;
  private connected = false;

  private constructor() {
    const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
    this.client = createClient({
      url: redisUrl,
      socket: {
        reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
      },
    });

    this.client.on("ready", () => {
      this.connected = true;
      log("info", "engine-redis", "Redis publisher connected", { redisUrl });
    });

    this.client.on("end", () => {
      this.connected = false;
      log("warn", "engine-redis", "Redis publisher disconnected");
    });

    this.client.on("reconnecting", () => {
      this.connected = false;
      log("warn", "engine-redis", "Redis publisher reconnecting");
    });

    this.client.on("error", (err) => {
      log("error", "engine-redis", "Redis publisher error", {
        error: err.message,
      });
    });

    this.client.connect().catch((err) => {
      log("error", "engine-redis", "Initial Redis connect failed", {
        error: err.message,
      });
    });
  }

  public static getInstance() {
    if (!this.instance) {
      this.instance = new RedisManager();
    }
    return this.instance;
  }

  public isConnected() {
    return this.connected && this.client.isReady;
  }

  public pushMessage(message: DbMessage) {
    if (!this.client.isReady) {
      log("warn", "engine-redis", "Dropping db_processor push while Redis disconnected", {
        type: message.type,
      });
      return;
    }
    this.client.lPush("db_processor", JSON.stringify(message)).catch((err) => {
      log("error", "engine-redis", "Failed to push DB message", {
        error: err.message,
      });
    });
  }

  public publishMessage(channel: string, message: WsMessage) {
    if (!this.client.isReady) {
      return;
    }
    this.client.publish(channel, JSON.stringify(message)).catch((err) => {
      log("error", "engine-redis", "Failed to publish WS message", {
        channel,
        error: err.message,
      });
    });
  }

  public sendToApi(clientId: string, message: MessageToApi) {
    if (!this.client.isReady) {
      log("error", "engine-redis", "Cannot reply to API: Redis disconnected", {
        clientId,
      });
      return;
    }
    this.client.publish(clientId, JSON.stringify(message)).catch((err) => {
      log("error", "engine-redis", "Failed to send reply to API", {
        clientId,
        error: err.message,
      });
    });
  }

  public pushDeadLetter(rawPayload: string, reason: string) {
    if (!this.client.isReady) return;
    this.client
      .lPush(
        "messages:dlq",
        JSON.stringify({
          timestamp: Date.now(),
          reason,
          rawPayload,
        })
      )
      .catch((err) => {
        log("error", "engine-redis", "Failed to write to DLQ", {
          error: err.message,
        });
      });
  }

  public async disconnect() {
    if (this.client.isOpen) {
      await this.client.quit();
    }
  }
}
