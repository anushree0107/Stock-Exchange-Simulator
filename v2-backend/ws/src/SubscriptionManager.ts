import { RedisClientType, createClient } from "redis";
import { UserManager } from "./UserManager";

export class SubscriptionManager {
  private static instance: SubscriptionManager;
  private subscriptions: Map<string, Set<string>> = new Map();
  private reverseSubscriptions: Map<string, Set<string>> = new Map();
  private redisClient: RedisClientType;
  private userLookup: (userId: string) => { emit: (msg: any) => void } | undefined;

  private constructor(
    redisClient?: RedisClientType,
    userLookup?: (userId: string) => { emit: (msg: any) => void } | undefined
  ) {
    this.userLookup =
      userLookup ?? ((id) => UserManager.getInstance().getUser(id));

    if (redisClient) {
      this.redisClient = redisClient;
    } else {
      const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
      this.redisClient = createClient({
        url: redisUrl,
        socket: {
          reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
        },
      });
      this.redisClient.on("error", (err) => {
        console.error("[ws-redis] Redis error:", err.message);
      });
      this.redisClient.on("ready", () => {
        // Re-subscribe all active channels after a Redis reconnect
        for (const channel of this.reverseSubscriptions.keys()) {
          this.redisClient
            .subscribe(channel, this.redisCallbackHandler)
            .catch(() => {});
        }
      });
      this.redisClient.connect().catch((err) => {
        console.error("[ws-redis] Initial connect failed:", err.message);
      });
    }
  }

  public static getInstance() {
    if (!this.instance) {
      this.instance = new SubscriptionManager();
    }
    return this.instance;
  }

  public static createForTest(
    redisClient: RedisClientType,
    userLookup: (userId: string) => { emit: (msg: any) => void } | undefined
  ) {
    return new SubscriptionManager(redisClient, userLookup);
  }

  public subscribe(userId: string, subscription: string) {
    let userSubs = this.subscriptions.get(userId);
    if (!userSubs) {
      userSubs = new Set();
      this.subscriptions.set(userId, userSubs);
    }
    if (userSubs.has(subscription)) {
      return;
    }
    userSubs.add(subscription);

    let channelUsers = this.reverseSubscriptions.get(subscription);
    if (!channelUsers) {
      channelUsers = new Set();
      this.reverseSubscriptions.set(subscription, channelUsers);
    }
    channelUsers.add(userId);

    if (channelUsers.size === 1) {
      this.redisClient
        .subscribe(subscription, this.redisCallbackHandler)
        .catch((err) => {
          console.error(
            `[ws-redis] Failed to subscribe to ${subscription}:`,
            err?.message
          );
        });
    }
  }

  public redisCallbackHandler = (message: string, channel: string) => {
    let parsedMessage: any;
    try {
      parsedMessage = JSON.parse(message);
    } catch {
      return;
    }
    const subscribers = this.reverseSubscriptions.get(channel);
    if (!subscribers) return;
    for (const userId of subscribers) {
      this.userLookup(userId)?.emit(parsedMessage);
    }
  };

  public unsubscribe(userId: string, subscription: string) {
    const userSubs = this.subscriptions.get(userId);
    if (userSubs) {
      userSubs.delete(subscription);
      if (userSubs.size === 0) {
        this.subscriptions.delete(userId);
      }
    }

    const channelUsers = this.reverseSubscriptions.get(subscription);
    if (channelUsers) {
      channelUsers.delete(userId);
      if (channelUsers.size === 0) {
        this.reverseSubscriptions.delete(subscription);
        this.redisClient.unsubscribe(subscription).catch(() => {});
      }
    }
  }

  public userLeft(userId: string) {
    const userSubs = this.subscriptions.get(userId);
    if (!userSubs) return;
    // Copy to array before mutating the Set
    for (const channel of Array.from(userSubs)) {
      this.unsubscribe(userId, channel);
    }
  }

  public getSubscriptions(userId: string): string[] {
    return Array.from(this.subscriptions.get(userId) || []);
  }
}
