import "dotenv/config";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createApp } from "./services/app.js";
import { switches } from "./services/operations.js";
import { privateRunner } from "../runner/transport.mjs";

const port = Number(process.env.PORT || 3000);
const origin = new URL(process.env.APP_ORIGIN || `http://localhost:${port}`).origin;
const { OPENAI_API_KEY, FREE_AI_DAILY_GLOBAL_CAP, FREE_AI_PER_MIN_CAP, USAGE_HMAC_SECRET,
  TLS_CERT_FILE, TLS_KEY_FILE } = process.env;
if (OPENAI_API_KEY && FREE_AI_DAILY_GLOBAL_CAP && !USAGE_HMAC_SECRET)
  throw Error("Configure a stable USAGE_HMAC_SECRET for hosted AI quotas");
const tls = TLS_CERT_FILE || TLS_KEY_FILE ?
  { cert: readFileSync(TLS_CERT_FILE), key: readFileSync(TLS_KEY_FILE) } : undefined;
const {RUNNER_URL, RUNNER_TLS_DIR, BENCH_CONTROLS, BENCH_ENVIRONMENT} = process.env;
const production = process.env.NODE_ENV === "production";
const loopbackProxy = process.env.BENCH_PROXY === "loopback";
if (loopbackProxy && (process.env.HOST !== "127.0.0.1" || tls)) throw Error("Proxy mode requires loopback HTTP");
if (origin.startsWith("https:") !== !!(tls || loopbackProxy)) throw Error("APP_ORIGIN must match TLS configuration");
if (production && (!RUNNER_URL || !BENCH_CONTROLS || !BENCH_ENVIRONMENT || !USAGE_HMAC_SECRET || !origin.startsWith("https:")))
  throw Error("Production requires a private runner, pause controls, environment name, HTTPS and a usage secret");
if (BENCH_ENVIRONMENT && !/^[a-zA-Z0-9-]{1,48}$/.test(BENCH_ENVIRONMENT)) throw Error("Invalid environment name");
const read = name => readFileSync(RUNNER_TLS_DIR + "/" + name);
const runner = RUNNER_URL && privateRunner(RUNNER_URL,{ca:read("ca.pem"),cert:read("app.pem"),key:read("app.key")});
const aiMode = process.env.BENCH_AI_MODE ?? (production ? "local" : "all");
if (!["local","all"].includes(aiMode)) throw Error("Invalid BENCH_AI_MODE");
const localOnly = aiMode === "local";
const {executionPaused,aiPaused} = switches(BENCH_CONTROLS);
const { server, close } = createApp(origin, {
  loopbackProxy,executionPaused,runCase:runner?.runCase,runnerHealthy:runner?.healthy,
  metrics:BENCH_ENVIRONMENT && {environment:BENCH_ENVIRONMENT,write:entry => console.log(JSON.stringify(entry))},
  database: process.env.ARENA_DB || fileURLToPath(new URL("./data/arena.sqlite", import.meta.url)),
  usageSecret: USAGE_HMAC_SECRET, tls,
  ai: { localOnly, apiKey: localOnly ? undefined : OPENAI_API_KEY,
    dailyCap: localOnly ? 0 : FREE_AI_DAILY_GLOBAL_CAP, minuteCap: FREE_AI_PER_MIN_CAP,
    paused:() => localOnly || aiPaused(),inputPrice:Number(process.env.HOSTED_INPUT_USD_PER_MILLION),
    outputPrice:Number(process.env.HOSTED_OUTPUT_USD_PER_MILLION) },
});
process.once("SIGTERM",async () => {
  await close();
  runner?.close();
});
server.listen(port, process.env.HOST || "127.0.0.1", () => {
  console.log(`Bench listening on port ${port} for ${origin}`);
});
