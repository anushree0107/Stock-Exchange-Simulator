import { createClient } from "redis";
import { log } from "./logger";
import { RedisManager } from "./RedisManager";
import { Engine } from "./trade/Engine";

async function main() {
  const engine = new Engine();
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";

  const redisClient = createClient({
    url: redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 100, 3000),
    },
  });

  redisClient.on("error", (err) => {
    log("error", "engine", "Redis consumer error", { error: err.message });
  });
  redisClient.on("reconnecting", () => {
    log("warn", "engine", "Redis consumer reconnecting");
  });
  redisClient.on("ready", () => {
    log("info", "engine", "Redis consumer ready", { redisUrl });
  });

  await redisClient.connect();

  let running = true;
  const shutdown = async (signal: string) => {
    log("info", "engine", "Graceful shutdown initiated", { signal });
    running = false;
    try {
      engine.saveSnapshot();
      await redisClient.quit();
      await RedisManager.getInstance().disconnect();
    } catch (err: any) {
      log("error", "engine", "Error during shutdown", { error: err?.message });
    }
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  while (running) {
    try {
      // Blocking pop eliminates CPU-burning busy-wait polling
      const response = await redisClient.brPop("messages", 2);
      if (!response) {
        continue;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(response.element);
      } catch (parseErr: any) {
        log("error", "engine", "Malformed JSON message routed to DLQ", {
          error: parseErr?.message,
        });
        RedisManager.getInstance().pushDeadLetter(
          response.element,
          "MALFORMED_JSON"
        );
        continue;
      }

      if (!parsed || !parsed.clientId || !parsed.message?.type) {
        log("error", "engine", "Invalid envelope routed to DLQ");
        RedisManager.getInstance().pushDeadLetter(
          response.element,
          "INVALID_ENVELOPE"
        );
        continue;
      }

      engine.process(parsed);
    } catch (err: any) {
      if (!running) break;
      log("error", "engine", "Consumer loop error; backing off", {
        error: err?.message,
      });
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

main().catch((err) => {
  log("error", "engine", "Fatal engine error", { error: err?.message });
  process.exit(1);
});
