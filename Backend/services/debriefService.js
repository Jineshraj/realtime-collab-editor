import { randomUUID } from "node:crypto";
import { reserveInTransaction, transaction } from "./database.js";
import { digest, solution } from "./rooms.js";
import { problems } from "./problems.js";
import { askCloud, providers, buildPrompt, failedSamples, model } from "./aiPartner.js";

const day = 86400000;
const minute = 60000;
const positive = n => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : 0;

export function attachFeedback(app, db, submission, now, config = {}) {
  const { apiKey, transport, timeout } = config;
  const daily = positive(config.dailyCap);
  const perMinute = positive(config.minuteCap ?? 30);
  const enabled = !config.localOnly && !!(apiKey && daily && perMinute);
  const pending = new Map();
  // Single server only. A prior dispatch may have succeeded upstream.
  db.exec("UPDATE ai_requests SET status='interrupted' WHERE status='running'");

  function quota(id) {
    const count = db.prepare("SELECT count(*) AS n FROM usage WHERE scope=? AND at>?");
    const left = (kind, limit) => enabled ?
      Math.max(0, limit - count.get("ai:" + kind + ":" + id, now() - day).n) : 0;
    return { provider: "OpenAI", model, enabled, interactive: left("interactive", 5), debrief: left("debrief", 1) };
  }

  function read(room) {
    const job = submission(room);
    if (!job) return null;
    if (job.status !== "done") return { status: job.status };
    const row = db.prepare("SELECT * FROM debriefs WHERE submissionId=?").get(job.submissionId);
    const latest = db.prepare("SELECT status FROM ai_requests WHERE submissionId=? ORDER BY rowid DESC LIMIT 1")
      .get(job.submissionId);
    return {
      ...job, checklist: JSON.parse(row.sections), agentNotes: row.agentNotes,
      generated: JSON.parse(row.generated), version: row.version, truncated: !!row.truncated,
      source: row.source, generation: latest?.status ?? "idle", quota: quota(room.id),
    };
  }

  function counters(room, ip, byok, action) {
    if (byok) return action === "regenerate" ?
      [["regen:room:" + room.id, 3, minute], ["regen:ip:" + ip, 10, minute]] : [];
    return [
      action === "interactive" ? ["ai:interactive:" + room.id, 5, day] : ["ai:debrief:" + room.id, 1, day],
      ["ai:ip:" + ip, 20, day], ["ai:minute", perMinute, minute], ["ai:day", daily, day],
    ];
  }

  function reserve({ room, ip, byok, action, submissionId, keyHash, truncated }) {
    return transaction(db, () => {
      const current = submissionId && db.prepare("SELECT id FROM ai_requests WHERE submissionId=? AND status='running'")
        .get(submissionId);
      const id = current?.id ?? randomUUID();
      if (!current) {
        const time = now();
        if (!reserveInTransaction(db, counters(room, ip, byok, action), time)) return null;
        db.prepare(`INSERT INTO ai_requests(id,roomId,submissionId,action,status,byok,createdAt,truncated)
          VALUES (?,?,?,?,'running',?,?,?)`).run(id, room.id, submissionId, action, +byok, time, +truncated);
      }
      // Bind every concurrent key to the winning dispatch, even for regeneration.
      db.prepare("INSERT INTO ai_keys VALUES (?,?,?)").run(room.id, keyHash, id);
      return { id, joined: !!current };
    });
  }

  async function dispatch(id, key, prompt, submissionId, provider, byok) {
    config.count("AICalls");
    let result;
    try {
      result = await askCloud({ provider, id, apiKey: key, body: prompt.body, transport, timeout });
    } catch {
      // Never log request headers, provider errors, code or response bodies.
    }
    const sections = result?.sections;
    const status = sections ? "done" : "provider_unavailable";
    const [inputTokens, outputTokens] = result?.usage ?? [null, null];
    config.count("InputTokens",inputTokens ?? 0);
    config.count("OutputTokens",outputTokens ?? 0);
    if (!byok) {
      if (inputTokens === null || outputTokens === null ||
        !(config.inputPrice > 0 && config.outputPrice > 0)) config.count("UnpricedCalls");
      else config.count("EstimatedHostedUSD",(inputTokens*config.inputPrice+outputTokens*config.outputPrice)/1e6);
    }
    transaction(db, () => {
      const updated = db.prepare(`UPDATE ai_requests SET status=?,inputTokens=?,outputTokens=?
        WHERE id=? AND status='running'`).run(status, inputTokens, outputTokens, id);
      if (updated.changes && submissionId && sections) {
        db.prepare(`UPDATE debriefs SET generated=?,version=version+1,truncated=?,source=?
          WHERE submissionId=?`).run(JSON.stringify(sections), +prompt.truncated,
            providers[provider].name + " · " + providers[provider].model, submissionId);
      }
    });
    return { status, answer: sections?.answer, truncated: prompt.truncated };
  }

  const base = "/api/rooms/:id";
  app.get(base + "/debrief", ({ room }, res) => {
    const report = read(room);
    if (!report) return res.status(409).json({ error: "not_submitted" });
    res.json(report);
  });

  function post(action, local = false) {
    return async (req, res) => {
      const { room } = req;
      const fail = (status, error) => res.status(status).json({ error });
      const interactive = action === "interactive";
      const regeneration = action === "regenerate";
      const body = req.body ?? {};
      if (interactive && room.roundType !== "debug") return fail(403, "classic");
      if (interactive && (room.status !== "active" || now() >= room.endsAt)) return fail(410, "time_up");
      const report = interactive ? null : read(room);
      if (!interactive && report?.status !== "done") return fail(409, "grading_incomplete");
      if (typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(k => !interactive || !["action", "revision"].includes(k))) return fail(400, "invalid_request");
      if (interactive && !["hint","complexity","explain"].includes(body.action)) return fail(400, "invalid_request");
      const key = req.get("x-ai-key");
      const provider = req.get("x-ai-provider") ?? "openai";
      if (!Object.hasOwn(providers, provider)) return fail(400,"invalid_provider");
      const byok = key !== undefined;
      if (local && (byok || req.get("x-ai-provider"))) return fail(400,"invalid_request");
      if (!byok && provider !== "openai") return fail(403,"key_required");
      if (byok && !req.secure) return fail(400, "https_required");
      if (byok && !/^[a-zA-Z0-9_.-]{10,512}$/.test(key)) return fail(400, "invalid_key");
      if (regeneration && !byok) return fail(403, "key_required");
      const nonce = req.get("Idempotency-Key");
      if (!local && (!nonce || !/^[a-zA-Z0-9_-]{1,128}$/.test(nonce))) return fail(400, "idempotency_required");
      const submissionId = report?.submissionId ?? null;
      const keyHash = digest((submissionId ?? "interactive") + "/" + nonce);
      const previous = !local && db.prepare(`SELECT r.* FROM ai_keys k JOIN ai_requests r ON r.id=k.requestId
        WHERE k.roomId=? AND k.keyHash=?`).get(room.id, keyHash);
      const send = result => {
        if (interactive) return res.json({ ...result, quota: quota(room.id) });
        const latest = read(room);
        if (!latest) return fail(410, "expired");
        return res.json({ ...latest, generation: result.status });
      };
      if (previous) {
        const task = pending.get(previous.id);
        if (task) return send(await task);
        return send({ status: interactive && previous.status === "done" ? "already_requested" : previous.status });
      }
      if (!local && report && !regeneration) {
        if (report.agentNotes || report.generated) return res.json(report);
        if (report.generation === "interrupted") return res.json(report);
      }
      if (!local && (config.localOnly || config.paused?.())) return fail(503,"ai_paused");
      if (!local && !byok && !enabled) return send({ status: "unavailable_quota" });
      if (interactive && body.revision !== room.revision) return fail(409, "out_of_sync");
      const problem = problems.get(room.problemId);
      const failures = interactive ? (room.sampleRevision === room.revision ? JSON.parse(room.failedSamples) : [])
        : failedSamples(problem, report.results);
      if (body.action === "explain" && !failures.length) return fail(409, "sample_required");
      const code = interactive ? solution(room) :
        db.prepare("SELECT frozenCode FROM submissions WHERE id=?").get(submissionId).frozenCode;
      const prompt = buildPrompt({ action: interactive ? body.action : "debrief", problem,
        code, language: room.language, failures, results: report?.results });
      if (local) {
        const {instructions,input,text} = prompt.body;
        return res.json({instructions,input,schema:text.format.schema,truncated:prompt.truncated});
      }
      const reservation = reserve({ room, ip: req.ipKey, byok, action, submissionId, keyHash, truncated: prompt.truncated });
      if (!reservation) {
        config.count("QuotaDenials");
        return send({ status: byok ? "rate_limited" : "unavailable_quota" });
      }
      const { id, joined } = reservation;
      if (!joined) {
        const task = dispatch(id, key ?? apiKey, prompt, submissionId, provider, byok).finally(() => pending.delete(id));
        pending.set(id, task);
      }
      return send(await pending.get(id));
    };
  }

  app.post(base + "/ai", post("interactive"));
  app.post(base + "/ai/local", post("interactive",true));
  app.post(base + "/debrief/local", post("generate",true));
  app.post(base + "/debrief/generate", post("generate"));
  app.post(base + "/debrief/regenerate", post("regenerate"));
  return { quota };
}
