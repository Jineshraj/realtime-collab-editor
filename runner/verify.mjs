import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { buildJob, execute, limits } from "./gateway.mjs";
import runtimes from "./runtimes.json" with { type: "json" };

const api = "http://piston:2000/api/v2";
async function ready() {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(api + "/runtimes", { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (res?.ok) return res.json();
    await delay(1000);
  }
  throw Error("Piston not ready after startup");
}

const installed = await ready();
console.log("Installed runtimes", installed);
const snippets = {
  javascript: {
    echo: "console.log(require('fs').readFileSync(0,'utf8').trim())",
    large: "console.log(Array(100000).fill('false').join(' '))",
    overflow: "console.log('x'.repeat(1048577))",
    slow: "setTimeout(() => console.log('late'), 3000)",
    memory: "console.log(Buffer.alloc(160*1024*1024, 1).length)",
    isolation: `const fs = require('fs');
const interfaces = Object.keys(require('os').networkInterfaces());
if (interfaces.some(i => i !== 'lo') || ['/app/data', '/var/run/docker.sock', '/piston_api'].some(p => fs.existsSync(p))) process.exit(1);
const processes = process.report.getReport().userLimits.max_user_processes;
if (!(processes.soft > 0 && processes.soft <= 64)) throw Error(JSON.stringify(processes));
console.log('isolated');`,
  },
  python: {
    echo: "import sys\nprint(sys.stdin.read().strip())",
    large: "print(' '.join(['false'] * 100000))",
    overflow: "print('x' * 1048577)",
    slow: "import time\ntime.sleep(3)",
    memory: "print(len(bytearray(160 * 1024 * 1024)))",
    isolation: `import os, socket, resource
assert all(name == 'lo' for _, name in socket.if_nameindex())
assert not any(os.path.exists(p) for p in ('/app/data', '/var/run/docker.sock', '/piston_api'))
assert 0 < resource.getrlimit(resource.RLIMIT_NPROC)[0] <= 64
print('isolated')`,
  },
};

for (const [language, runtime] of Object.entries(runtimes)) {
  assert(installed.some(r => r.version === runtime.version && [r.language, ...r.aliases].includes(language)), language);
  const scripts = snippets[language];
  const input = { language, code: scripts.echo, stdin: "hello\n42\n" };
  for (const phase of ["cold", "warm"]) {
    const started = performance.now();
    const { status, run } = await execute(input);
    const ms = Math.round(performance.now() - started);
    console.log({ language, phase, ms, status, memory: run.memory });
    assert.equal(status, "ok", run.stderr.slice(0, 200));
    assert.equal(run.stdout, input.stdin);
    if (phase === "warm") assert(ms < 2000);
  }

  for (const [key, max] of Object.entries(limits)) {
    const res = await fetch(api + "/execute", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...buildJob(input), [key]: max + 1 }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(res.status, 400, key);
    assert.match((await res.json()).message, new RegExp(key + " cannot exceed"));
  }

  for (const [name, expected] of Object.entries({
    large: "ok", isolation: "ok", overflow: "output_limit", slow: "timeout", memory: "runtime_error",
  })) {
    const { run, status } = await execute({ ...input, code: scripts[name] });
    console.log({ language, name, status, memory: run.memory, code: run.code, signal: run.signal });
    assert.equal(status, expected, run.stderr.slice(0, 200) || name);
    if (name === "large") assert(run.stdout === "false ".repeat(99999) + "false\n");
    if (name === "isolation") assert.equal(run.stdout, "isolated\n");
    if (name === "memory") {
      // A runtime launched via a shell can report 128 + SIGKILL instead of a signal.
      assert(run.memory >= limits.run_memory_limit * 0.95 && run.memory <= limits.run_memory_limit * 1.03);
      assert(run.signal === "SIGKILL" || run.code === 137 || /MemoryError|allocation failed|killed/i.test(run.stderr),
        JSON.stringify({ code: run.code, signal: run.signal, stderr: run.stderr.slice(0, 180) }));
    }
  }
}
console.log("All Phase 0 runner checks passed.");
