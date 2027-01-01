import runtimes from "./runtimes.json" with { type: "json" };

export const limits = Object.freeze({
  run_timeout: 2000, compile_timeout: 2000,
  run_cpu_time: 2000, compile_cpu_time: 2000,
  run_memory_limit: 134217728, compile_memory_limit: 134217728,
});

export function buildJob(input) {
  if (!input || Object.keys(input).some(key => !["language", "code", "stdin"].includes(key))) {
    throw new Error("unexpected job fields");
  }
  const { language, code, stdin } = input;
  if (typeof language !== "string" || !Object.hasOwn(runtimes, language)) throw new Error("unsupported runtime");
  if (typeof code !== "string" || !code || Buffer.byteLength(code) > 65536) throw new Error("invalid code");
  // 100,000 ten-digit timestamps plus spaces and the header.
  if (typeof stdin !== "string" || Buffer.byteLength(stdin) > 1200000) throw new Error("invalid stdin");
  return {
    language, version: runtimes[language].version,
    files: [{ name: language === "python" ? "solution.py" : "solution.js", content: code }],
    stdin, ...limits,
  };
}

export function classify(run) {
  if (["OL", "EL"].includes(run.status) || Buffer.byteLength(run.stdout) > 1048576 ||
    Buffer.byteLength(run.stderr) > 1048576) return "output_limit";
  if (run.status === "TO") return "timeout";
  if (run.status || run.signal || run.code !== 0) return "runtime_error";
  return "ok";
}

// Private transport for the Phase 0 verifier. No browser-facing code execution.
export async function execute(input, remaining = limits.run_timeout) {
  const job = buildJob(input);
  if (!Number.isInteger(remaining) || remaining < 1) throw Error("invalid time budget");
  job.run_timeout = Math.min(remaining, limits.run_timeout);
  job.run_cpu_time = Math.min(remaining, limits.run_cpu_time);
  const response = await fetch("http://piston:2000/api/v2/execute", {
    method: "POST", redirect:"error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(job), signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`execution HTTP ${response.status}`);
  const { run } = await response.json();
  return { status: classify(run), run };
}
