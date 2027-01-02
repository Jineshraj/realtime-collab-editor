import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

function render(host) {
  const cwd = fileURLToPath(new URL("./",import.meta.url));
  const image = "example.invalid/bench@sha256:" + "a".repeat(64);
  const raw = execFileSync("docker",["compose","-f",host+".compose.yml","--profile","maintenance",
    "config","--no-env-resolution","--format","json"],{cwd,encoding:"utf8",
    env:{...process.env,BENCH_ENVIRONMENT:"test",AWS_REGION:"us-east-1",
      APP_IMAGE:image,GATEWAY_IMAGE:image,PISTON_IMAGE:image}});
  const config = JSON.parse(raw);
  for (const service of Object.values(config.services)) {
    assert.equal(service.pull_policy,"never");
    assert.equal(service.image,image);
    assert(!service.build);
    assert(!service.volumes?.some(v => v.source.includes("docker.sock")));
  }
  return config;
}
const runner = render("runner");
const {piston,gateway} = runner.services;
assert.deepEqual(Object.keys(runner.services).sort(),["gateway","piston"]);
assert.equal(runner.networks.sandbox.internal,true);
assert.deepEqual(Object.keys(piston.networks),["sandbox"]);
assert(!piston.ports && !piston.volumes);
assert.equal(gateway.ports.length,1);
assert.equal(gateway.ports[0].host_ip,"10.64.2.10");
assert.equal(gateway.ports[0].target,8443);
assert.equal(gateway.volumes.length,1);
assert(gateway.volumes[0].read_only && gateway.volumes[0].target === "/run/tls");
assert(!gateway.privileged && !gateway.env_file && !piston.env_file);
const {app,snapshot} = render("app").services;
assert.equal(app.environment.HOST,"127.0.0.1");
assert.equal(app.environment.NODE_ENV,"production");
assert.equal(app.environment.BENCH_AI_MODE,"local");
assert.equal(app.environment.OPENAI_API_KEY,"");
assert.equal(app.environment.FREE_AI_DAILY_GLOBAL_CAP,"0");
assert.equal(app.environment.RUNNER_URL,"https://runner.bench.internal:8443");
assert.equal(snapshot.network_mode,"none");
assert(!app.volumes.some(m => m.target.includes("backup")));
assert(!app.privileged && !snapshot.privileged);
console.log("Verified host layouts, gateway-only ingress, isolated Piston, loopback app and offline snapshot job.");
