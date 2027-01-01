import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJob, classify, limits } from "./gateway.mjs";

const input = { language: "javascript", code: "console.log(1)", stdin: "" };

test("gateway pins runtime versions, filenames and server budgets", () => {
  assert.equal(buildJob(input).version, "20.11.1");
  assert.equal(buildJob({ ...input, language: "python" }).version, "3.12.0");
  assert.equal(buildJob(input).run_timeout, 2000);
  assert.equal(buildJob(input).run_memory_limit, 128 * 1024 * 1024);
  for (const key of [...Object.keys(limits), "args", "version", "files", "command", "max_process_count", "output_max_size"]) {
    assert.throws(() => buildJob({ ...input, [key]: 999999999 }), /unexpected/);
  }
  for (const language of ["constructor", "__proto__", "bash", ["python"]]) {
    assert.throws(() => buildJob({ ...input, language }), /unsupported/);
  }
  assert.throws(() => buildJob({ ...input, code: "é".repeat(32769) }), /invalid code/);
});

test("timeout and output truncation cannot be mistaken for success", () => {
  const result = { code: 0, stdout: "false ".repeat(100000), stderr: "" };
  assert.equal(classify(result), "ok");
  assert.equal(classify({ ...result, status: "OL" }), "output_limit");
  assert.equal(classify({ ...result, stderr: "x".repeat(1048577) }), "output_limit");
  assert.equal(classify({ ...result, status: "TO" }), "timeout");
  assert.equal(classify({ ...result, signal: "SIGKILL" }), "runtime_error");
});
