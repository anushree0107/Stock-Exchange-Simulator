import { WebSocket } from "ws";
import { IncomingMessage, SUBSCRIBE, UNSUBSCRIBE } from "./types/in";
import { OutgoingMessage } from "./types/out";
import { SubscriptionManager } from "./SubscriptionManager";

export class User {
  private id: string;
  private ws: WebSocket;
  private subscriptions: Set<string> = new Set();

  constructor(id: string, ws: WebSocket) {
    this.id = id;
    this.ws = ws;
    this.addListeners();
  }

  public getId(): string {
    return this.id;
  }

  public subscribe(subscription: string) {
    this.subscriptions.add(subscription);
  }

  public unsubscribe(subscription: string) {
    this.subscriptions.delete(subscription);
  }

  public emit(message: OutgoingMessage) {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private addListeners() {
    this.ws.on("message", (raw: Buffer | string) => {
      let parsedMessage: IncomingMessage;
      try {
        parsedMessage = JSON.parse(raw.toString());
      } catch {
        // Ignore malformed client frames without crashing the WS server
        return;
      }

      if (!parsedMessage || !Array.isArray(parsedMessage.params)) {
        return;
      }

      if (parsedMessage.method === SUBSCRIBE) {
        parsedMessage.params.forEach((channel) => {
          if (typeof channel === "string" && channel.trim()) {
            this.subscribe(channel);
            SubscriptionManager.getInstance().subscribe(this.id, channel);
          }
        });
      }

      if (parsedMessage.method === UNSUBSCRIBE) {
        // Fixed bug: unsubscribe each requested channel (previously always unsubscribed params[0])
        parsedMessage.params.forEach((channel) => {
          if (typeof channel === "string" && channel.trim()) {
            this.unsubscribe(channel);
            SubscriptionManager.getInstance().unsubscribe(this.id, channel);
          }
        });
      }
    });
  }
}
