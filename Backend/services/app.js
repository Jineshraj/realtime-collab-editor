import express from "express";
import helmet from "helmet";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { fileURLToPath } from "node:url";
import { attachRooms, secret, digest, solution } from "./rooms.js";
import { problems, publicProblem } from "./problems.js";
import { openDatabase, reserve } from "./database.js";
import { createGrader } from "./grading.js";
import { attachFeedback } from "./debriefService.js";
import { failedSamples } from "./aiPartner.js";
import { attachSync, sampleReport } from "./syncService.js";
import { monitor } from "./operations.js";

const fail = (res, status, error) => res.status(status).json({ error });
const cookie = id => ({ path: "/api/rooms/" + id, httpOnly: true, secure: true, sameSite: "strict" });

export function createApp(origin, options = {}) {
  const { now = Date.now, database = ":memory:", usageSecret = secret() } = options;
  const app = express();
  if (options.loopbackProxy) app.set("trust proxy","loopback");
  const server = options.tls ? createSecureServer(options.tls, app) : createServer(app);
  const db = openDatabase(database);
  const telemetry = monitor(db,options);
  const grader = createGrader(db, {...options,monitor:telemetry});
  const rooms = attachRooms(server, origin, db, grader, options);
  app.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: {
    defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
    fontSrc: ["'self'"], imgSrc: ["'self'", "data:"], workerSrc: ["'self'"],
    connectSrc: ["'self'", origin.replace(/^http/, "ws"),"http://localhost:11434"], frameAncestors: ["'none'"],
    baseUri: ["'none'"], formAction: ["'none'"],
  } } }));
  app.get("/health", (_, res) => res.json({ success: true }));
  let readiness;
  app.get("/ready", async (_,res) => {
    if (!readiness || now() >= readiness.until) {
      const check = options.runnerHealthy || (async () => true);
      readiness = {until:now()+3000,probe:check().catch(() => false)};
    }
    const ready = !options.executionPaused?.() && await readiness.probe;
    res.set("Cache-Control","no-store").status(ready ? 200 : 503).json({ready});
  });
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET" && req.get("origin") !== origin) return fail(res, 403, "origin");
    req.ipKey = createHmac("sha256", usageSecret).update(req.ip).digest("hex");
    next();
  }, express.json({ limit: "512kb" }));
  app.get("/api/config", (_, res) => res.json({localAIOnly:!!options.ai?.localOnly}));
  app.get("/api/problems", (_, res) => res.json([...problems.values()].map(publicProblem)));

  function submission(room) {
    const job = db.prepare("SELECT id,status,result FROM submissions WHERE roomId=?").get(room.id);
    if (!job) return null;
    const status = { done: "done", failed: "grading_failed" }[job.status] ?? "grading_pending";
    return { submissionId: job.id, status, results: JSON.parse(job.result) };
  }
  function describe(room) {
    return {
      roomId: room.id, language: room.language, problem: publicProblem(problems.get(room.problemId)),
      serverNow: now(), endsAt: room.endsAt, expiresAt: room.expiresAt, submission: submission(room),
      quota: feedback.quota(room.id),
    };
  }

  app.post("/api/rooms", (req, res) => {
    const { problemId, language, minutes } = req.body ?? {};
    const problem = problems.get(problemId);
    if (!problem || !["javascript", "python"].includes(language) || ![30,45].includes(minutes))
      return fail(res, 400, "invalid_round");
    if (!reserve(db, [["create:" + req.ipKey, 10, 3600000]], now())) return fail(res, 429, "room_limit");
    const { room, roomToken, resume } = rooms.create(problem, language, minutes);
    res.cookie("bench", resume, { ...cookie(room.id), maxAge: room.expiresAt - now() });
    res.status(201).json({ ...describe(room), roomToken });
  });

  app.post("/api/rooms/:id/renew", (req, res) => {
    const room = rooms.get(req.params.id);
    const raw = req.headers.cookie?.match(/(?:^|;\s*)bench=([\w-]+)/)?.[1];
    if (!room || !raw || room.resumeHash !== digest(raw)) {
      if (room) res.clearCookie("bench", cookie(room.id));
      return fail(res, 401, "resume_expired");
    }
    const roomToken = secret();
    db.prepare("UPDATE rooms SET tokenHash=? WHERE id=?").run(digest(roomToken), room.id);
    rooms.disconnect(room.id);
    res.json({ ...describe(room), roomToken });
  });

  function authorize(req, res, next) {
    const room = rooms.get(req.params.id ?? req.body?.roomId);
    const token = req.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1];
    if (!room || !token) return fail(res, 401, "unauthorized");
    const hash = digest(token);
    const syncRoute = req.params.id && ((req.method === "GET" && req.path === "/icm") ||
      (req.method === "POST" && req.path.startsWith("/sync/")));
    req.master = room.tokenHash === hash;
    if (!req.master && !(syncRoute && room.syncTokenHash === hash)) return fail(res, 401, "unauthorized");
    req.room = room;
    next();
  }
  app.use("/api/rooms/:id", authorize, (req, res, next) => {
    if (/^\/(?:ai|hint|sync|icm|partner)(?:\/|$)/i.test(req.path)) {
      if (req.room.roundType === "classic") return fail(res, 403, "classic");
    }
    next();
  });
  app.get("/api/rooms/:id", (req, res) => res.json(describe(req.room)));
  app.post("/api/rooms/:id/sign-out", ({ room }, res) => {
    db.prepare("UPDATE rooms SET tokenHash=NULL,resumeHash=NULL,syncTokenHash=NULL WHERE id=?").run(room.id);
    db.prepare("DELETE FROM sync_leases WHERE roomId=?").run(room.id);
    rooms.disconnect(room.id);
    res.clearCookie("bench", cookie(room.id)).sendStatus(204);
  });
  const feedback = attachFeedback(app, db, submission, now, {...options.ai,count:telemetry.count});
  attachSync(app, db, rooms, now, telemetry.count);
  app.post("/api/rooms/:id/retry", (req, res) => {
    if (!reserve(db, [["retry:" + req.room.id, 3, 60000]], now())) return fail(res, 429, "retry_limit");
    const changed = db.prepare(`UPDATE submissions SET status='pending', attempts=0,nextRetry=0,attemptId=NULL,queuedAt=?
      WHERE roomId=? AND status='failed'`).run(now(),req.room.id);
    if (!changed.changes) return fail(res, 409, "not_failed");
    grader.pump();
    res.json(submission(req.room));
  });
  app.post("/api/run", authorize, async (req, res) => {
    const { room, body } = req;
    if (!["submit","sample"].includes(body.mode) ||
      Object.keys(body).some(k => !["mode","roomId","revision"].includes(k))) return fail(res, 400, "invalid_request");
    if (room.status !== "active") return body.mode === "submit" ?
      res.json(submission(room)) : fail(res, 410, "frozen");
    if (body.revision !== room.revision) return fail(res, 409, "out_of_sync");
    if (body.mode === "submit") {
      rooms.submit(room);
      return res.status(202).json(submission(room));
    }
    if (now() >= room.endsAt) return fail(res, 410, "time_up");
    if (options.executionPaused?.()) return fail(res,503,"execution_paused");
    if (!reserve(db, [["sample:" + req.ipKey, 15, 60000], ["room:" + room.id, 20, 60000]], now()))
      return fail(res, 429, "run_limit");
    try {
      const task = grader.sample({ ...room, frozenCode: solution(room) });
      if (!task) {
        telemetry.count("BusySamples");
        return fail(res.set("Retry-After", "2"), 503, "busy");
      }
      const results = await task;
      const failures = failedSamples(problems.get(room.problemId), results);
      db.prepare(`UPDATE rooms SET sampleRevision=?,failedSamples=?,sampleReport=?
        WHERE id=? AND status='active' AND revision=?`)
        .run(room.revision, JSON.stringify(failures), sampleReport(results, room.revision), room.id, room.revision);
      res.json({ results });
    } catch { fail(res, 503, "sandbox_unavailable"); }
  });
  app.use("/api", (_, res) => fail(res, 404, "not_found"));
  app.use(express.static(fileURLToPath(new URL("../public/", import.meta.url))));
  app.use(express.static(fileURLToPath(new URL("../../Frontend/dist/", import.meta.url))));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    fail(res, err.status ?? 500, "request_failed");
  });
  return { server, tick:rooms.tick, snapshot:telemetry.snapshot,
    async close() { telemetry.stop(); await rooms.close(); } };
}
