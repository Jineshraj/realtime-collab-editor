import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { io } from "socket.io-client";
import { createApp } from "../services/app.js";
import { openDatabase } from "../services/database.js";
import { solution } from "../services/rooms.js";

for (const target of ["before", "executed", "committed"]) {
  test("hard stop at " + target + " preserves one durable submission and result", async t => {
    const origin = "http://localhost:3360";
    const dir = mkdtempSync(join(tmpdir(), "bench-crash-"));
    const database = join(dir, "arena.sqlite");
    t.after(() => {
      for (const suffix of ["","-wal","-shm"]) if (existsSync(database + suffix)) unlinkSync(database + suffix);
      rmdirSync(dir);
    });
    const app = createApp(origin, { database });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const url = `http://127.0.0.1:${app.server.address().port}`;
    const response = await fetch(url + "/api/rooms", {
      method: "POST", headers: { origin, "content-type":"application/json" },
      body: JSON.stringify({ problemId:"merge-intervals", language:"python", minutes:30 }),
    });
    const { roomId, roomToken, endsAt } = await response.json();
    const client = io(url + "/yjs|" + roomId, {
      auth: { roomId, token:roomToken }, extraHeaders:{ origin }, transports:["websocket"], reconnection:false,
    });
    const doc = new Y.Doc();
    try {
      await once(client, "connect");
      Y.applyUpdate(doc, await client.timeout(2000).emitWithAck("sync-step-1", Y.encodeStateVector(doc)));
      const code = doc.getText("monaco");
      code.insert(code.length, "\nprint(1234)");
      client.emit("sync-update", Y.encodeStateAsUpdate(doc));
      assert.equal((await client.timeout(2000).emitWithAck("checkpoint")).revision, 1);
    } finally {
      client.disconnect();
      await app.close();
    }
    const expected = doc.getText("monaco").toString();
    const child = spawnSync(process.execPath, [
      fileURLToPath(new URL("./crash-child.mjs", import.meta.url)), database, String(endsAt + 15000), target,
    ], { timeout: 15000, windowsHide:true });
    assert.ifError(child.error);
    assert.notEqual(child.status, 0);
    const inspect = () => {
      const db = openDatabase(database);
      const jobs = db.prepare("SELECT * FROM submissions").all();
      const room = db.prepare("SELECT * FROM rooms").get();
      const rows = db.prepare("SELECT * FROM debriefs").all();
      db.close();
      assert.equal(jobs.length,1);
      assert.equal(jobs[0].frozenCode, expected);
      assert.equal(solution(room), expected);
      return { job:jobs[0], rows };
    };
    const prior = inspect().job;
    assert.equal(prior.status, target === "committed" ? "done" : "running");
    let executions = 0;
    const recovered = createApp(origin, { database, now: () => endsAt + 20000,
      runCase: async ({ code }) => {
        assert.equal(code, expected);
        executions++;
        return { status:"ok", run:{stdout:"",stderr:""} };
      },
    });
    await delay(10);
    await recovered.close();
    const { job, rows } = inspect();
    assert.equal(job.status, "done");
    assert.equal(job.id, prior.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].submissionId, job.id);
    assert.equal(JSON.parse(job.result).length, 3);
    assert.equal(executions, target === "committed" ? 0 : 3);
    if (prior.result) assert.equal(job.result, prior.result);
  });
}
