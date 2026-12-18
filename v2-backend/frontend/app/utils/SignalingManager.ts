import { Ticker, Trade } from "./types";

// Connects to this application's own WebSocket server (not external Backpack WS)
export const BASE_URL =
  process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:3001";

type CallbackEntry = {
  callback: (data: any) => void;
  id: string;
};

export class SignalingManager {
  private ws!: WebSocket;
  private static instance: SignalingManager;
  private bufferedMessages: any[] = [];
  private callbacks: Record<string, CallbackEntry[]> = {};
  private activeChannels: Set<string> = new Set();
  private id: number = 1;
  private initialized: boolean = false;
  private reconnectAttempts: number = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private hasConnectedOnce: boolean = false;

  private constructor() {
    this.connect();
  }

  public static getInstance() {
    if (!this.instance) {
      this.instance = new SignalingManager();
    }
    return this.instance;
  }

  private connect() {
    if (typeof window === "undefined") return;

    this.ws = new WebSocket(BASE_URL);

    this.ws.onopen = () => {
      this.initialized = true;
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempts = 0;

      // Flush buffered messages
      while (this.bufferedMessages.length > 0) {
        const message = this.bufferedMessages.shift();
        this.ws.send(JSON.stringify(message));
      }

      // On reconnect, re-subscribe active channels & notify listeners to resync snapshots
      if (isReconnect) {
        if (this.activeChannels.size > 0) {
          this.ws.send(
            JSON.stringify({
              method: "SUBSCRIBE",
              params: Array.from(this.activeChannels),
              id: this.id++,
            })
          );
        }
        this.callbacks["reconnect"]?.forEach(({ callback }) => callback({}));
      }
    };

    this.ws.onmessage = (event) => {
      let message: any;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }

      const type = message?.data?.e;
      if (!type || !this.callbacks[type]) return;

      this.callbacks[type].forEach(({ callback }) => {
        if (type === "ticker") {
          const newTicker: Partial<Ticker> = {
            lastPrice: message.data.c,
            high: message.data.h,
            low: message.data.l,
            volume: message.data.v,
            quoteVolume: message.data.V,
            symbol: message.data.s,
          };
          callback(newTicker);
        } else if (type === "depth") {
          callback({
            bids: message.data.b || [],
            asks: message.data.a || [],
          });
        } else if (type === "trade") {
          const trade: Trade = {
            id: Number(message.data.t),
            isBuyerMaker: Boolean(message.data.m),
            price: String(message.data.p),
            quantity: String(message.data.q),
            quoteQuantity: (
              Number(message.data.p) * Number(message.data.q)
            ).toString(),
            timestamp: Date.now(),
          };
          callback(trade);
        }
      });
    };

    this.ws.onclose = () => {
      this.initialized = false;
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.ws.close();
    };
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    const delayMs = Math.min(1000 * 2 ** this.reconnectAttempts, 15000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  sendMessage(message: any) {
    if (message?.method === "SUBSCRIBE" && Array.isArray(message.params)) {
      message.params.forEach((p: string) => this.activeChannels.add(p));
    }
    if (message?.method === "UNSUBSCRIBE" && Array.isArray(message.params)) {
      message.params.forEach((p: string) => this.activeChannels.delete(p));
    }

    const messageToSend = {
      ...message,
      id: this.id++,
    };

    if (!this.initialized || this.ws.readyState !== WebSocket.OPEN) {
      this.bufferedMessages.push(messageToSend);
      return;
    }
    this.ws.send(JSON.stringify(messageToSend));
  }

  async registerCallback(type: string, callback: any, id: string) {
    this.callbacks[type] = this.callbacks[type] || [];
    // Prevent duplicate registrations with the same id
    this.callbacks[type] = this.callbacks[type].filter((cb) => cb.id !== id);
    this.callbacks[type].push({ callback, id });
  }

  async deRegisterCallback(type: string, id: string) {
    if (this.callbacks[type]) {
      this.callbacks[type] = this.callbacks[type].filter((cb) => cb.id !== id);
    }
  }
}
