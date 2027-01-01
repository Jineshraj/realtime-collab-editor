import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { fixture, fake, request } from "./roomFixture.js";
import * as Y from "yjs";

import { validateUpdate } from "../services/rooms.js";

import { problems, publicProblem } from "../services/problems.js";
import { evaluate } from "../services/grading.js";

function update(value) {
  const doc = new Y.Doc();
  doc.getText("monaco").insert(0, value);
  return Y.encodeStateAsUpdate(doc);
}

test("reject unauthorized joins before sending any data, even on an active namespace", async t => {
  const { room, socket, url } = await fixture(t);
  const a = await room(), b = await room();
  const client = socket(a);
  const [, reply] = await once(client, "sync-step-1");
  reply(update("private"));
  await client.timeout(2000).emitWithAck("checkpoint");
  for (const args of [[{ ...a, roomToken: "" }], [b, a.roomId],
    [{ ...a, roomToken: b.roomToken }], [a, b.roomId], [a, a.roomId, "https://wrong.example"]]) {
    const invalid = socket(...args);
    const seen = [];
    invalid.onAny(event => seen.push(event));
    await once(invalid, "connect_error");
    assert.deepEqual(seen, []);
  }
  assert.equal((await fetch(url + "/api/rooms", { method: "POST" })).status, 403);
  const csp = (await fetch(url + "/health")).headers.get("content-security-policy");
  assert.match(csp, /worker-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test("manual submit and delayed expiry freeze once and ignore stale socket edits", async t => {
  let time = Date.now();
  const { room, socket, run, tick } = await fixture(t, { now: () => time });
  const auth = await room();
  const client = socket(auth);
  const [, ack] = await once(client, "sync-step-1");
  ack(update("original"));
  const { revision } = await client.timeout(2000).emitWithAck("checkpoint");
  assert.equal(revision, 1);
  assert.equal((await run(auth)).status, 409);
  time = auth.endsAt;
  assert.equal((await run(auth, "sample", revision)).status, 410);
  client.emit("sync-update", update("in-flight"));
  assert.equal((await client.timeout(2000).emitWithAck("checkpoint")).revision, 2);
  const frozen = once(client, "frozen");
  time += 15000;
  const first = run(auth,"submit",2);
  tick();
  const [code] = await frozen;
  assert.match(code, /original/);
  assert.match(code, /in-flight/);
  client.emit("sync-update", update("late"));
  assert.equal((await client.timeout(2000).emitWithAck("checkpoint")).revision, 2);
  const id = (await (await first).json()).submissionId;
  assert(id);
  assert.equal((await (await run(auth)).json()).submissionId, id);
  const reconnect = socket(auth);
  await once(reconnect, "connect");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await reconnect.timeout(1500).emitWithAck("sync-step-1", Y.encodeStateVector(doc)));
  assert.equal(doc.getText("monaco").toString(), code);
});

test("reject malformed, oversized and out-of-scope edits before modifying the document", async t => {
  const { room, socket } = await fixture(t);
  const auth = await room();
  for (const [initial, bytes] of [[true, update("a".repeat(65537))],
    [false, Buffer.from([255])], [false, Buffer.alloc(262145)]]) {
    const client = socket(auth);
    const [, reply] = await once(client, "sync-step-1");
    const gone = once(client, "disconnect");
    if (initial) reply(bytes);
    else client.emit("sync-update", bytes);
    await gone;
  }
  const client = socket(auth);
  await once(client, "connect");
  assert.deepEqual(await client.timeout(1500).emitWithAck("checkpoint"), { revision: 0 });
  const base = new Y.Doc();
  validateUpdate(base, update("a".repeat(65536)));
  assert.throws(() => validateUpdate(base, update("é".repeat(32769))), /file_limit/);
  assert.throws(() => validateUpdate(base, Buffer.alloc(262145)), /update_limit/);
  const other = new Y.Doc();
  other.getText("other").insert(0, "no");
  assert.throws(() => validateUpdate(base, Y.encodeStateAsUpdate(other)), /invalid_update/);
  const bloated = new Y.Doc();
  bloated.getText("monaco").insert(0, "a", { format: "x".repeat(524288) });
  assert.throws(() => validateUpdate(bloated, update("b")), /state_limit/);
});

test("expired rooms disconnect and refuse re-entry", async t => {
  let time = Date.now();
  const { room, socket, tick } = await fixture(t, { ttl: 350, now: () => time });
  const auth = await room();
  const client = socket(auth);
  await once(client, "connect");
  const disconnected = once(client, "disconnect");
  time += 351;
  tick();
  await disconnected;
  await once(socket(auth), "connect_error");
});


test("room credentials, Classic restrictions, renewal and revocation", async t => {
  const { api, room } = await fixture(t);
  const res = await api("rooms", null, { ...request, problemId: "merge-intervals" });
  const a = await res.json(), b = await room();
  const path = "rooms/" + a.roomId;
  assert.equal((await api(path, b)).status, 401);
  for (const op of ["/sync/lease","/ai","/icm"]) assert.equal((await api(path + op, a, {})).status, 403);
  assert.equal((await api(path + "/debrief", a)).status, 409);
  const raw = res.headers.get("set-cookie");
  for (const flag of ["HttpOnly", "Secure","SameSite=Strict","Path=/api/" + path]) assert(raw.includes(flag));
  const cookie = raw.split(";")[0];
  const renew = headers => api(path + "/renew", null, {}, { cookie, ...headers });
  assert.equal((await renew({ origin: "https://example.com" })).status, 403);
  const fresh = await (await renew()).json();
  assert.notEqual(fresh.roomToken, a.roomToken);
  assert.equal((await api(path, a)).status, 401);
  assert.equal((await api(path + "/sign-out", fresh, {})).status, 204);
  assert.equal((await renew()).status, 401);
  for (let i = 0; i < 8; i++) await room();
  assert.equal((await api("rooms", null, request)).status, 429);
});

test("only allowlisted fields leave the server, even if the runner echoes private stdin", async t => {
  const { api, room, socket, run } = await fixture(t);
  const keys = (obj, names) => assert.deepEqual(Object.keys(obj).sort(), names.split(" ").sort());
  const catalog = await (await api("problems")).json();
  const captured = [catalog];
  for (const p of catalog) {
    keys(p,"id title difficulty roundType tags promptMarkdown constraints starterCode testCases");
    for (const c of p.testCases) keys(c,c.isHidden ? "id isHidden" : "id isHidden input expectedOutput");
    assert.deepEqual(publicProblem({ ...problems.get(p.id), leak: 1 }),p);
    const a = await room({ problemId:p.id });
    assert.deepEqual(a.problem,p);
    captured.push(a);
    const client = socket(a);
    client.onAny((...args) => captured.push(args.map(value =>
      value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : value)));
    await once(client,"sync-step-1");
    const sample = await (await run(a,"sample")).json();
    assert(sample.results.every(c => !c.isHidden));
    captured.push(sample, await (await run(a)).json());
    const path = "rooms/" + a.roomId;
    const report = await (await api(path + "/debrief",a)).json();
    assert.equal(report.status,"done");
    for (const c of report.results) keys(c,c.isHidden ? "id isHidden passed elapsedMs" :
      "id isHidden passed elapsedMs stdout stderr status");
    captured.push(report, await (await api(path,a)).json());
    assert.equal((await run(a,"sample")).status,410);
    assert.equal((await api(path + "/retry",a,{})).status,409);
  }
  const wire = JSON.stringify(captured);
  for (const p of problems.values()) for (const c of p.testCases.filter(t => t.isHidden)) {
    assert(!wire.includes(JSON.stringify(c.input).slice(1,-1)));
    if (c.expectedOutput.length >= 24) assert(!wire.includes(JSON.stringify(c.expectedOutput).slice(1,-1)));
  }
});

test("execution budget bounds each job and marks skipped cases", async () => {
  const p = problems.get(request.problemId);
  const budgets = [];
  const result = await evaluate({ ...request, version:p.version, frozenCode:"code" }, false, async (input, ms) => {
    budgets.push(ms);
    return { status:"timeout", run:{stdout:"",stderr:"",wall_time:5000} };
  });
  assert.deepEqual(budgets,[2000,2000]);
  assert.equal(result[2].status,"not_run");
});

test("outages stop after ten attempts and require an authenticated explicit retry", async t => {
  let time = Date.now(), calls = 0;
  const { room, run, api, tick } = await fixture(t, { now: () => time, runCase: async input => {
    if (++calls <= 10) throw Error("offline");
    return fake(input);
  }});
  const a = await room(), path = "rooms/" + a.roomId;
  const first = await (await run(a)).json();
  for (let i=1; i<=10; i++) {
    await new Promise(resolve => setImmediate(resolve));
    time += 31000;
    tick();
  }
  assert.equal(calls,10);
  assert.deepEqual(await (await api(path + "/debrief",a)).json(),{status:"grading_failed"});
  assert.equal((await api(path + "/retry",null,{})).status,401);
  const retried = await (await api(path + "/retry",a,{})).json();
  assert.equal(retried.submissionId,first.submissionId);
  assert.equal((await (await api(path + "/debrief",a)).json()).status,"done");
});

test("three busy slots reject samples and give the next opening to grading", async t => {
  const blockers = [];
  let count = 0;
  const { room, run, api } = await fixture(t, { runCase: async input => {
    if (++count <= 3) await new Promise(resolve => blockers.push(resolve));
    return fake(input);
  }});
  const a = await room(), b = await room();
  const samples = Array.from({length:3}, () => run(a, "sample"));
  try {
    while (blockers.length < 3) await new Promise(resolve => setImmediate(resolve));
    const busy = await run(a, "sample");
    assert.equal(busy.status,503);
    assert.equal(busy.headers.get("retry-after"), "2");
    assert.equal((await (await run(b)).json()).status,"grading_pending");
    blockers.shift()();
    await Promise.race(samples);
    assert.equal((await (await api("rooms/" + b.roomId + "/debrief", b)).json()).status, "done");
  } finally {
    blockers.forEach(resolve => resolve());
    await Promise.all(samples);
  }
});
