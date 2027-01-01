import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import * as Y from "yjs";
import { fixture } from "./roomFixture.js";
import { problems } from "../services/problems.js";
import { digest } from "../services/rooms.js";
import { mergeDraft } from "../services/syncService.js";

const acquire = {action:"acquire",clientKind:"browser"};
async function setup(t,fields = {}) {
  let time = Date.now();
  const env = await fixture(t,{now:() => time});
  const master = await env.room(fields);
  const path = "rooms/" + master.roomId;
  const call = (route,body,auth = master,headers) => env.api(path + route,auth,body,headers);
  const response = await call("/sync/lease",acquire);
  assert.equal(response.status,200);
  const {syncLeaseId,syncToken,expiresAt} = await response.json();
  assert.equal(expiresAt,time+15000);
  const auth = {...master,roomToken:syncToken};
  const get = headers => call("/icm",null,auth,{"x-sync-lease-id":syncLeaseId,...headers});
  const push = (content,base,extra) => call("/sync/workspace",{
    content,baseRevision:base?.revision,baseHash:base?.hash,syncLeaseId,...extra,
  },auth);
  const notes = (content,baseHash) => call("/sync/debrief",{content,baseHash,syncLeaseId},auth);
  const read = async () => (await (await get()).json()).solution;
  return {...env,master,auth,call,get,push,notes,read,syncLeaseId,advance:ms => {time += ms;}};
}

test("leases renew even on 304, require IDs, expire and invalidate stale writers on takeover", async t => {
  const {call,get,push,advance,syncLeaseId,auth} = await setup(t);
  const first = await get();
  const {solution} = await first.json();
  const lease = (action,id = syncLeaseId) => call("/sync/lease",{clientKind:"browser",action,syncLeaseId:id},auth);
  assert.equal((await call("/icm")).status,409);
  assert.equal((await lease("release","wrong")).status,409);
  assert.equal((await lease("renew")).status,200);
  advance(14000);
  const cached = await get({"if-none-match":first.headers.get("etag")});
  assert.equal(cached.status,304);
  assert.equal(cached.headers.get("x-lease-ttl"),"15000");
  advance(14000);
  assert.equal((await call("/sync/lease",acquire)).status,409);
  const next = await (await call("/sync/lease",{...acquire,takeover:true})).json();
  assert.notEqual(next.syncLeaseId,syncLeaseId);
  for (const response of [await get(),await push("stale",solution),await lease("release"),await lease("renew")]) {
    assert.equal(response.status,409);
    assert.equal((await response.json()).error,"lease_lost");
  }
  assert.equal((await lease("release",next.syncLeaseId)).status,204);
  const last = await (await call("/sync/lease",acquire,auth)).json();
  advance(15000);
  assert.equal((await lease("renew",last.syncLeaseId)).status,409);
  assert.equal((await push("expired",solution,{syncLeaseId:last.syncLeaseId})).status,409);
});

test("scoped tokens cannot read room, execute, join the editor, use AI or cross rooms", async t => {
  const {room,call,api,run,auth,master,socket,get} = await setup(t);
  for (const route of ["/ai","/retry","/debrief/generate","/sign-out"]) {
    assert.equal((await call(route,{},auth)).status,401);
  }
  assert.equal((await call("",null,auth)).status,401);
  for (const mode of ["sample","submit"]) assert.equal((await run(auth,mode)).status,401);
  await once(socket(auth),"connect_error");
  const other = await room();
  assert.equal((await api("rooms/"+other.roomId+"/sync/lease",auth,acquire)).status,401);
  const classic = await room({problemId:"merge-intervals"});
  for (const route of ["icm","sync/lease","sync/workspace","sync/debrief"]) {
    assert.equal((await api("rooms/"+classic.roomId+"/"+route,classic,route === "icm" ? null : acquire)).status,403);
  }
  assert.equal((await call("/sign-out",{},master)).status,204);
  assert.equal((await get()).status,401);
});

test("three-way merge preserves adjacent independent edits and rejects overlapping replacements", async t => {
  assert.equal(mergeDraft("A\nb\n","a\nb\n","a\nB\n"),"A\nB\n");
  assert.equal(mergeDraft("A\nb","a\nb","X\nb"),null);
  const {read,push,socket,master} = await setup(t);
  const base = (await (await push("a\nb\n",await read())).json()).solution;
  const editor = socket(master);
  await once(editor,"sync-step-1");
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc,await editor.timeout(2000).emitWithAck("sync-step-1",Y.encodeStateVector(doc)));
  const text = doc.getText("monaco");
  const vector = Y.encodeStateVector(doc);
  text.delete(0,1);
  text.insert(0,"A");
  editor.emit("sync-update",Y.encodeStateAsUpdate(doc,vector));
  const {revision} = await editor.timeout(2000).emitWithAck("checkpoint");
  assert.equal(revision,base.revision+1);
  const echo = once(editor,"sync-update");
  const {solution,changed} = await (await push("a\r\nB\r\n",base)).json();
  assert(changed);
  Y.applyUpdate(doc,(await echo)[0]);
  assert.equal(text.toString(),"A\nB\n");
  assert.deepEqual(solution,{text:"A\nB\n",hash:digest("A\nB\n"),revision:revision+1});
  for (const request of [push("C\nb\n",base),push("a\nb\n",base,{resolve:true})]) {
    const result = await request;
    assert.equal(result.status,409);
    assert.deepEqual(await result.json(),{error:"merge_conflict",solution});
  }
  assert.deepEqual(await read(),solution);
});

test("missing, corrupt and evicted baselines preserve the current version and byte limits", async t => {
  const {read,push,notes} = await setup(t);
  const first = await read();
  let last = first;
  for (let i = 1; i <= 10; i++) last = (await (await push("rev"+i,last)).json()).solution;
  for (const base of [undefined,{...last,hash:"wrong"},first]) {
    const result = await push("lost",base);
    assert.equal(result.status,409);
    assert.deepEqual(await result.json(),{error:"base_unavailable",solution:last});
  }
  for (const text of ["é".repeat(32769),"\ud800",{}]) {
    assert.equal((await push(text,last)).status,413);
    assert.equal((await notes(text)).status,413);
  }
  assert.deepEqual(await read(),last);
  assert.equal((await push("rev1",{revision:1,hash:digest("rev1")})).status,200);
});

test("manifest exposes visible samples only, report ETag and notes change independently of the frozen solution", async t => {
  const {get,master,run,auth,syncLeaseId,notes,push,call,advance} = await setup(t,{language:"python"});
  const first = await get();
  const {solution,files,hashes} = await first.json();
  assert.match(files["AGENTS.md"],/solution\.py/);
  assert.equal(Object.keys(files).length,7);
  for (const [name,text] of Object.entries(files)) assert.equal(digest(text),hashes[name]);
  assert.equal((await run(master,"sample")).status,200);
  const result = await get({"if-none-match":first.headers.get("etag"),"x-sync-hashes":Object.values(hashes).join(",")});
  assert.equal(result.status,200);
  const manifest = await result.json();
  assert.deepEqual(Object.keys(manifest.files),["03-evaluation/latest-run.md"]);
  assert.deepEqual(manifest.solution,solution);
  assert.equal((await notes("early")).status,200);
  assert.equal((await notes("stale",digest(""))).status,409);
  assert.equal((await call("/debrief")).status,409);
  await run(master);
  const frozen = await (await get()).json();
  assert(frozen.frozen);
  assert.equal((await push("late",solution)).status,410);
  const wire = JSON.stringify(frozen);
  for (const secret of [master.roomToken,auth.roomToken,syncLeaseId]) assert(!wire.includes(secret));
  for (const testCase of problems.get(master.problem.id).testCases.filter(t => t.isHidden)) {
    assert(!wire.includes(JSON.stringify(testCase.input).slice(1,-1)));
    assert(!wire.includes(JSON.stringify(testCase.id)));
  }
  const review = async () => (await (await call("/debrief")).json()).agentNotes;
  assert.equal(await review(),"early");
  assert.equal((await notes("later")).status,200);
  assert.equal(await review(),"later");
  advance(86400000);
  assert.equal((await notes("expired")).status,401);
});
