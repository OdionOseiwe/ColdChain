import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  // Never log secrets even if they end up in an object by mistake.
  redact: ["*.privateKey", "*.REPORTER_PRIVATE_KEY", "*.apiKey", "req.headers.authorization", "req.headers['x-internal-token']"],
});
