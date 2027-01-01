import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execute } from "../../runner/gateway.mjs";
import { problems, normalize } from "../services/problems.js";

const intervals = Array.from({ length: 10000 }, (_, i) =>
  [900000000 + i * 2, 900000001 + i * 2].join(" ")).join("\n");
const maximum = {
  "rate-limiter-bug": ["1 10\n" + "1000000000 ".repeat(100000).trim(), "true" + " false".repeat(99999)],
  "lru-cache-bug": ["2000 20000\nPUT 1 1000000000\n" + "GET 1\n".repeat(19999), "1000000000\n".repeat(19999).trim()],
  "cron-next-run-bug": ["5000\n" + "23 59 1\n".repeat(5000), "00:00\n".repeat(5000).trim()],
  "merge-intervals": ["10000\n" + intervals, intervals],
  "min-window-substring": ["A".repeat(50000) + "\n" + "A".repeat(50000), "A".repeat(50000)],
};

assert.equal(problems.size, 5);
const samples = JSON.stringify([...problems.values()].flatMap(p => p.testCases.filter(t => !t.isHidden)));
for (const p of problems.values()) {
  const visible = p.testCases.filter(t => !t.isHidden);
  const hidden = p.testCases.filter(t => t.isHidden);
  assert(visible.length && hidden.length);
  for (const t of hidden) {
    assert([t.input, t.expectedOutput].some(v => v.length >= 24 && !samples.includes(JSON.stringify(v).slice(1,-1))));
  }
  for (const [language, ext] of [["javascript", "js"], ["python", "py"]]) {
    const read = type => readFile(new URL(`../problems/${type}/${p.id}.${ext}`, import.meta.url), "utf8");
    async function check(code, t) {
      const { status, run } = await execute({ language, code, stdin: t.input });
      assert.equal(status, "ok", `${p.id} ${language} ${t.id} ${status}`);
      return normalize(run.stdout) === normalize(t.expectedOutput);
    }
    const reference = await read("reference");
    for (const t of p.testCases) assert(await check(reference, t), p.id + " " + t.id);
    if (p.roundType === "debug") {
      const partial = await read("partial");
      const starter = p.starterCode[language];
      const outcomes = new Set();
      for (const t of visible) {
        outcomes.add(await check(starter, t));
        assert(await check(partial, t));
      }
      assert.equal(outcomes.size, 2);
      const missed = new Set();
      let incomplete = false;
      for (const t of hidden) {
        if (!await check(starter, t)) missed.add(t.bugClass);
        if (!await check(partial, t)) incomplete = true;
      }
      assert.deepEqual(missed, new Set(hidden.map(t => t.bugClass)));
      assert(incomplete);
    }
    const [stdin, expected] = maximum[p.id];
    const { run, status } = await execute({ language, code: reference, stdin });
    assert.equal(status, "ok");
    assert(run.stdout === expected + "\n", p.id + " maximum output mismatch, received " + Buffer.byteLength(run.stdout));
    console.log(p.id, language, "passed, maximum output bytes", Buffer.byteLength(run.stdout));
  }
}
