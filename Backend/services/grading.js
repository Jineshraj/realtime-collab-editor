import { randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { normalize, problems } from "./problems.js";
import { execute } from "../../runner/gateway.mjs";

export async function evaluate(job, samplesOnly, runCase) {
  const problem = problems.get(job.problemId);
  if (problem.version !== job.version) throw Error("problem version unavailable");
  let remaining = 10000;
  const results = [];
  for (const t of problem.testCases) {
    const { id, isHidden } = t;
    if (samplesOnly && isHidden) continue;
    if (remaining < 1) {
      results.push({ id, isHidden, passed: false, elapsedMs: 0, status: "not_run" });
      continue;
    }
    const start = performance.now();
    // Empty submissions still get an ordinary wrong answer.
    const { run, status } = await runCase({
      language: job.language, code: job.frozenCode || "\n", stdin: t.input,
    }, Math.min(remaining, 2000));
    const elapsedMs = Math.ceil(run.wall_time ?? (performance.now() - start));
    remaining -= Math.max(1, elapsedMs);
    const passed = status === "ok" && normalize(run.stdout) === normalize(t.expectedOutput);
    const result = { id, isHidden, passed, elapsedMs };
    if (!isHidden) Object.assign(result, {
      status: status === "ok" && !passed ? "wrong_answer" : status,
      stdout: run.stdout.slice(0, 4096), stderr: run.stderr.slice(0, 4096),
    });
    results.push(result);
  }
  return results;
}

export function createGrader(db, { runCase = execute, now = Date.now, checkpoint = () => {},
  executionPaused = () => false, monitor }) {
  const observed = monitor ? monitor.observe(runCase) : runCase;
  function dispatch(input, budget) {
    if (executionPaused()) throw Error("execution_paused");
    return observed(input, budget);
  }
  const active = new Set();
  let stopped = false;
  db.exec("UPDATE submissions SET status='pending', attemptId=NULL WHERE status='running'");

  async function grade(job) {
    let results;
    try {
      checkpoint("before");
      results = await evaluate(job, false, dispatch);
    } catch {
      if (executionPaused()) {
        db.prepare("UPDATE submissions SET status='pending',attempts=attempts-1,attemptId=NULL WHERE id=? AND attemptId=?")
          .run(job.id,job.attemptId);
        return;
      }
      monitor?.count("GradingRetries");
      const next = now() + Math.min(30000, 2000 * 2 ** (job.attempts - 1));
      db.prepare(`UPDATE submissions SET status=?,nextRetry=? WHERE id=? AND status='running' AND attemptId=?`)
        .run(job.attempts >= 10 ? "failed" : "pending", next, job.id, job.attemptId);
      return;
    }
    checkpoint("executed");
    const feedback = problems.get(job.problemId).checklist.map(({ label, linkedTestId }) => {
      const test = results.find(t => t.id === linkedTestId);
      return { label, passed: test.passed, skipped: test.status === "not_run" };
    });
    transaction(db, () => {
      const updated = db.prepare(`UPDATE submissions SET status='done',result=?
        WHERE id=? AND status='running' AND attemptId=?`).run(JSON.stringify(results), job.id, job.attemptId);
      if (updated.changes) db.prepare(`INSERT INTO debriefs(submissionId,source,status,sections,agentNotes)
        SELECT ?,'deterministic','done',?,nullif(agentDraft,'') FROM rooms WHERE id=?`)
        .run(job.id, JSON.stringify(feedback), job.roomId);
    });
    checkpoint("committed");
  }

  function track(task) {
    active.add(task);
    const release = () => { active.delete(task); pump(); };
    task.then(release, release);
    return task;
  }

  function pump() {
    while (!stopped && active.size < 3 && !executionPaused()) {
      const job = db.prepare(`UPDATE submissions SET status='running',attempts=attempts+1,attemptId=?
        WHERE id=(SELECT id FROM submissions WHERE status='pending' AND nextRetry<=?
          ORDER BY nextRetry,rowid LIMIT 1) AND status='pending' RETURNING *`).get(randomUUID(), now());
      if (!job) break;
      track(grade(job));
    }
  }

  return {
    pump,
    sample(job) {
      pump();
      if (active.size >= 3 || stopped || executionPaused()) return null;
      return track(evaluate(job, true, dispatch));
    },
    async stop() { stopped = true; await Promise.allSettled(active); },
  };
}
