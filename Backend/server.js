import "dotenv/config";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createApp } from "./services/app.js";

const port = Number(process.env.PORT || 3000);
const origin = new URL(process.env.APP_ORIGIN || `http://localhost:${port}`).origin;
const { OPENAI_API_KEY, FREE_AI_DAILY_GLOBAL_CAP, FREE_AI_PER_MIN_CAP, USAGE_HMAC_SECRET,
  TLS_CERT_FILE, TLS_KEY_FILE } = process.env;
if (OPENAI_API_KEY && FREE_AI_DAILY_GLOBAL_CAP && !USAGE_HMAC_SECRET)
  throw Error("Configure a stable USAGE_HMAC_SECRET for hosted AI quotas");
const tls = TLS_CERT_FILE || TLS_KEY_FILE ?
  { cert: readFileSync(TLS_CERT_FILE), key: readFileSync(TLS_KEY_FILE) } : undefined;
if (origin.startsWith("https:") !== !!tls) throw Error("APP_ORIGIN must match the server TLS configuration");
const { server } = createApp(origin, {
  database: process.env.ARENA_DB || fileURLToPath(new URL("./data/arena.sqlite", import.meta.url)),
  usageSecret: USAGE_HMAC_SECRET, tls,
  ai: { apiKey: OPENAI_API_KEY, dailyCap: FREE_AI_DAILY_GLOBAL_CAP, minuteCap: FREE_AI_PER_MIN_CAP },
});
server.listen(port, process.env.HOST || "127.0.0.1", () => {
  console.log(`Bench listening on port ${port} for ${origin}`);
});
