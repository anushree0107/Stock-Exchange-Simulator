export type LogLevel = "debug" | "info" | "warn" | "error";

export function log(
  level: LogLevel,
  service: string,
  message: string,
  meta?: Record<string, unknown>
) {
  if (process.env.NODE_ENV === "test" && level !== "error") {
    return;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service,
    message,
    ...(meta || {}),
  };
  const serialized = JSON.stringify(entry);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}
