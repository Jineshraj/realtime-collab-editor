import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Server } from "socket.io";
import { Document } from "y-socket.io/dist/server";
import * as Y from "yjs";
import { transaction } from "./database.js";

const UPDATE_LIMIT = 256 * 1024;
const STATE_LIMIT = 512 * 1024;
const FILE_LIMIT = 64 * 1024;
const prefix = "/yjs|";

// Each room has one editor and no peer presence. Only accept the monaco text.
// A malformed or oversized update must not touch the broadcasting Document.
export function validateUpdate(doc, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > UPDATE_LIMIT) {
    throw new Error("update_limit");
  }
  const candidate = new Y.Doc();
  try {
    const text = candidate.getText("monaco");
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(candidate, bytes);
    if (candidate.share.size !== 1 || candidate.store.pendingStructs || candidate.store.pendingDs) {
      throw new Error("invalid_update");
    }
    if (Buffer.byteLength(text.toString()) > FILE_LIMIT) throw new Error("file_limit");
    const state = Y.encodeStateAsUpdate(candidate);
    if (state.length > STATE_LIMIT) throw new Error("state_limit");
    return state;
  } finally {
    candidate.destroy();
  }
}


export const secret = () => randomBytes(32).toString("base64url");
export const digest = token => createHash("sha256").update(token).digest("hex");

export function solution(room) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, room.state);
  const text = doc.getText("monaco").toString();
  doc.destroy();
  return text;
}

export function attachRooms(server, origin, db, grader, { now = Date.now, ttl = 86400000 }) {
  const docs = new Map();
  const io = new Server(server, {
    transports: ["websocket"], serveClient: false, maxHttpBufferSize: UPDATE_LIMIT,
    allowRequest: (req, done) => done(null, req.headers.origin === origin),
    cleanupEmptyChildNamespaces: true,
  });
  io.use((_, next) => next(new Error("Unauthorized")));

  function create(problem, language, minutes) {
    const id = randomUUID(), roomToken = secret(), resume = secret();
    const doc = new Y.Doc();
    doc.getText("monaco").insert(0, problem.starterCode[language]);
    db.prepare(`INSERT INTO rooms(id,tokenHash,resumeHash,problemId,version,language,roundType,endsAt,expiresAt,state)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, digest(roomToken), digest(resume), problem.id, problem.version,
        language, problem.roundType, now() + minutes * 60000, now() + ttl, Y.encodeStateAsUpdate(doc));
    doc.destroy();
    return { room: get(id), roomToken, resume };
  }

  function submit(room) {
    if (room.status !== "active") return;
    const frozenCode = solution(room);
    transaction(db, () => {
      const changed = db.prepare("UPDATE rooms SET status='submitted' WHERE id=? AND status='active' AND revision=?")
        .run(room.id, room.revision);
      if (!changed.changes) throw Error("stale room");
      db.prepare(`INSERT INTO submissions(id,roomId,frozenCode,language,problemId,version,queuedAt)
        VALUES (?,?,?,?,?,?,?)`).run(randomUUID(), room.id, frozenCode, room.language, room.problemId, room.version, now());
    });
    room.status = "submitted";
    docs.get(room.id)?.namespace.emit("frozen", frozenCode);
    grader.pump();
  }

  function get(id) {
    if (typeof id !== "string") return;
    const room = db.prepare("SELECT * FROM rooms WHERE id=? AND expiresAt>?").get(id, now());
    if (room && now() >= room.endsAt + 15000) submit(room);
    return room;
  }

  function authorize(name, auth) {
    if (typeof auth?.token !== "string" || typeof auth.roomId !== "string" || name !== prefix + auth.roomId) return;
    const room = get(auth.roomId);
    return room?.tokenHash === digest(auth.token) ? room : null;
  }
  const channels = io.of((name, auth, next) => next(null, !!authorize(name, auth)));
  channels.use((socket, next) => next(authorize(socket.nsp.name, socket.handshake.auth) ? undefined : Error("Unauthorized")));
  channels.on("connection", socket => {
    const current = () => authorize(socket.nsp.name, socket.handshake.auth);
    const reject = () => socket.disconnect(true);
    const room = current();
    if (!room) return reject();
    let doc = docs.get(room.id);
    if (!doc) {
      doc = new Document(room.id, socket.nsp);
      docs.set(room.id, doc);
      Y.applyUpdate(doc, room.state);
    }
    doc.namespace = socket.nsp;
    // Checkpoint before broadcasting. No deferred write can race the freeze.
    function accept(bytes) {
      const live = current();
      if (!live) return reject();
      if (live.status !== "active") return socket.emit("frozen", solution(live));
      try {
        const state = validateUpdate(doc, bytes);
        if (Buffer.from(state).equals(live.state)) return;
        const updated = db.prepare(`UPDATE rooms SET state=?,revision=revision+1 WHERE id=? AND status='active'
          AND revision=? AND endsAt+15000>? AND expiresAt>?`).run(state, room.id, live.revision, now(), now());
        if (!updated.changes) return reject();
        Y.applyUpdate(doc, bytes, socket);
      } catch { reject(); }
    }
    socket.on("sync-update", accept);
    socket.on("sync-step-1", (vector, reply) => {
      if (!current() || !(vector instanceof Uint8Array) || typeof reply !== "function") return reject();
      try { reply(Y.encodeStateAsUpdate(doc, vector)); } catch { reject(); }
    });
    socket.on("checkpoint", reply => {
      const live = current();
      if (!live || typeof reply !== "function") return reject();
      reply({ revision: live.revision });
    });
    socket.emit("clock", { serverNow: now(), endsAt: room.endsAt });
    socket.emit("sync-step-1", Y.encodeStateVector(doc), accept);
    if (room.status !== "active") socket.emit("frozen", solution(room));
  });

  function disconnect(id) {
    docs.get(id)?.destroy();
    docs.delete(id);
  }

  function tick() {
    const time = now();
    for (const { id } of db.prepare("SELECT id FROM rooms WHERE expiresAt<=?").all(time)) {
      disconnect(id);
      db.prepare("DELETE FROM rooms WHERE id=?").run(id);
    }
    for (const { id } of db.prepare("SELECT id FROM rooms WHERE status='active' AND endsAt<=?").all(time - 15000)) get(id);
    grader.pump();
  }

  tick();
  const timer = setInterval(tick, 250).unref();
  const prune = () => db.prepare("DELETE FROM usage WHERE at<?").run(now() - 48 * 3600000);
  prune();
  const daily = setInterval(prune, 86400000).unref();
  return {
    create, submit, get, disconnect, tick,
    publishAgentUpdate(id, delta) {
      const doc = docs.get(id);
      if (doc) Y.applyUpdate(doc, delta, "agent");
    },
    async close() {
      clearInterval(timer);
      clearInterval(daily);
      for (const id of docs.keys()) disconnect(id);
      await io.close();
      await grader.stop();
      db.close();
    },
  };
}
