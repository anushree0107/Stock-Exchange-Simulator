import crypto from "crypto";
import { RedisClientType, createClient } from "redis";
import { MessageFromOrderbook } from "./types";
import { MessageToEngine } from "./types/to";

export class EngineTimeoutError extends Error {
  public readonly statusCode = 504;
  public readonly code = "ENGINE_TIMEOUT";
  constructor(timeoutMs: number) {
    super(`Matching engine did not respond within ${timeoutMs}ms`);
    this.name = "EngineTimeoutError";
  }
}

export class RedisUnavailableError extends Error {
  public readonly statusCode = 503;
  public readonly code = "REDIS_UNAVAILABLE";
  constructor(message = "Messaging layer (Redis) is currently unavailable") {
    super(message);
    this.name = "RedisUnavailableError";
  }
}

export class RedisManager {
  private subscriber: RedisClientType;
  private publisher: RedisClientType;
  private static instance: RedisManager;
  private readonly defaultTimeoutMs: number;

  private constructor(
    subscriber?: RedisClientType,
    publisher?: RedisClientType,
    timeoutMs?: number
  ) {
    this.defaultTimeoutMs =
      timeoutMs ?? Number(process.env.ENGINE_REQUEST_TIMEOUT_MS || 5000);

    const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
    const clientOptions = {
      url: redisUrl,
      socket: {
        reconnectStrategy: (retries: number) => Math.min(retries * 100, 3000),
      },
    };

    this.subscriber = subscriber ?? createClient(clientOptions);
    this.publisher = publisher ?? createClient(clientOptions);

    if (!subscriber) {
      this.attachListeners(this.subscriber, "api-subscriber");
      this.subscriber.connect().catch((err) => {
        console.error("[api-redis] Subscriber initial connect failed:", err.message);
      });
    }

    if (!publisher) {
      this.attachListeners(this.publisher, "api-publisher");
      this.publisher.connect().catch((err) => {
        console.error("[api-redis] Publisher initial connect failed:", err.message);
      });
    }
  }

  private attachListeners(client: RedisClientType, role: string) {
    client.on("ready", () => console.log(`[api-redis] ${role} ready`));
    client.on("reconnecting", () =>
      console.warn(`[api-redis] ${role} reconnecting...`)
    );
    client.on("error", (err) =>
      console.error(`[api-redis] ${role} error:`, err.message)
    );
  }

  public static getInstance() {
    if (!this.instance) {
      this.instance = new RedisManager();
    }
    return this.instance;
  }

  /** Exposed for unit testing with mock Redis clients */
  public static createForTest(
    subscriber: RedisClientType,
    publisher: RedisClientType,
    timeoutMs = 200
  ) {
    return new RedisManager(subscriber, publisher, timeoutMs);
  }

  public isHealthy(): boolean {
    return Boolean(this.subscriber.isReady && this.publisher.isReady);
  }

  public async sendAndAwait(
    message: MessageToEngine,
    timeoutMs = this.defaultTimeoutMs
  ): Promise<MessageFromOrderbook> {
    if (!this.isHealthy()) {
      throw new RedisUnavailableError();
    }

    const clientId = this.getRandomClientId();

    return new Promise<MessageFromOrderbook>(async (resolve, reject) => {
      let settled = false;

      const cleanup = async () => {
        clearTimeout(timer);
        try {
          if (this.subscriber.isReady) {
            await this.subscriber.unsubscribe(clientId);
          }
        } catch {
          // Ignore unsubscribe errors during reconnect/disconnect
        }
      };

      const timer = setTimeout(async () => {
        if (settled) return;
        settled = true;
        await cleanup();
        reject(new EngineTimeoutError(timeoutMs));
      }, timeoutMs);

      try {
        // Await subscription BEFORE pushing to queue so responses can never race ahead of subscribe
        await this.subscriber.subscribe(clientId, async (rawMessage) => {
          if (settled) return;
          settled = true;
          await cleanup();
          try {
            resolve(JSON.parse(rawMessage));
          } catch {
            reject(new Error("Invalid JSON response from matching engine"));
          }
        });

        await this.publisher.lPush(
          "messages",
          JSON.stringify({ clientId, message })
        );
      } catch (err) {
        if (!settled) {
          settled = true;
          await cleanup();
          reject(err);
        }
      }
    });
  }

  public getRandomClientId(): string {
    return crypto.randomUUID();
  }
}
