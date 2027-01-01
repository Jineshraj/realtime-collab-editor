import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const project = "bench-probe-" + randomUUID().slice(0, 8);
function docker(args, capture = false) {
  return execFileSync("docker", args, {
    cwd, encoding: "utf8", timeout: 120000, stdio: capture ? "pipe" : "inherit",
  })?.trim();
}
const compose = (args, capture) => docker(["compose", "-f", "docker-compose.yml", "-p", project, ...args], capture);
const config = JSON.parse(compose(["config", "--format", "json"], true));
assert.equal(config.networks.sandbox.internal, true);
for (const service of Object.values(config.services)) {
  assert.equal(service.pull_policy, "never");
  assert.deepEqual(Object.keys(service.networks), ["sandbox"]);
  assert(!service.ports?.length && !service.volumes?.length);
}
if (process.argv.includes("--config-only")) {
  console.log("Validated internal-only network, no published ports or mounted volumes.");
} else {
  // The unique project name prevents a check or its teardown touching another stack.
  try {
    compose(["up", "-d", "--no-build", "piston"]);
    const id = compose(["ps", "-q", "piston"], true);
    assert(id, "Piston did not start");
    const [runner] = JSON.parse(docker(["inspect", id], true));
    assert.equal(runner.HostConfig.Memory, 1024 ** 3);
    assert.equal(runner.HostConfig.NanoCpus, 2e9);
    assert.equal(runner.HostConfig.PidsLimit, 256);
    assert.equal(Object.keys(runner.HostConfig.PortBindings || {}).length, 0);
    assert(runner.Mounts.every(mount => mount.Type === "tmpfs"));
    const networks = Object.keys(runner.NetworkSettings.Networks);
    assert.equal(networks.length, 1);
    assert.equal(docker(["network", "inspect", networks[0], "--format", "{{.Internal}}"], true), "true");
    console.log("Verified private runner", runner.Image);
    compose(["run", "--rm", "--no-deps", "verify"]);
    if (process.argv.includes("--problems")) compose(["run", "--rm", "--no-deps", "problems"]);
  } catch (error) {
    compose(["logs", "--no-color", "--tail", "30", "piston"]);
    throw error;
  } finally {
    compose(["down", "--timeout", "5"]);
  }
}
