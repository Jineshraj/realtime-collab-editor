// Use a fresh local stack so the smoke test never edits someone's existing arena.
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env, USAGE_HMAC_SECRET: randomBytes(32).toString("hex"), ARENA_URL:"http://localhost:3318",
  BENCH_OPENAI_API_KEY: "", FREE_AI_DAILY_GLOBAL_CAP: "0", BENCH_ORIGIN:"http://localhost:3318" };
const name = "bench-smoke-" + randomUUID().slice(0,8);
function compose(...args) {
  execFileSync("docker", ["compose", "-p", name, "-f", "docker-compose.yml", "-f", "arena.compose.yml", ...args],
    { cwd, env, stdio:"inherit", timeout:120000 });
}
try {
  compose("up","-d","--no-build","app");
  let healthy = false;
  for (let i=0; i<45; i++) {
    const res = await fetch(env.ARENA_URL + "/health", { signal:AbortSignal.timeout(1500) }).catch(() => null);
    if (res?.ok) {
      healthy = true;
      break;
    }
    await delay(1000);
  }
  if (!healthy) throw Error("Arena health check failed");
  execFileSync(process.execPath, ["Backend/scripts/smoke.mjs"], { cwd, env, stdio:"inherit", timeout:180000 });
} finally {
  compose("down","--volumes","--timeout","5");
}
