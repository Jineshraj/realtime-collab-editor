import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { setImmediate as pause } from "node:timers/promises";
import { gateway } from "../../runner/server.mjs";
import { privateRunner } from "../../runner/transport.mjs";
import { backup, restore, prune } from "../services/backup.js";
import { openDatabase } from "../services/database.js";
import { switches } from "../services/operations.js";
import { localhostTLS } from "./tls.js";
import { fake, fixture } from "./roomFixture.js";

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(),"bench-release-"));
  t.after(() => rm(path,{recursive:true,force:true}));
  return path;
}

test("encrypted live WAL snapshot, authenticated rollback into a fresh DB, expiry and retention",async t=>{
  const dir = await mkdtemp(join(tmpdir(),"bench-recovery-"));
  const database = join(dir,"active.sqlite");
  const now = Date.now();
  const {room,run,api} = await fixture(t,{database,now:()=>now});
  t.after(() => rm(dir,{recursive:true,force:true}));
  const active = await room(),expired = await room();
  const result = await (await run(active)).json();
  await run(expired);
  await api("rooms/"+active.roomId+"/sync/lease",active,{action:"acquire",clientKind:"cli"});
  const db = openDatabase(database);
  db.prepare("UPDATE rooms SET expiresAt=? WHERE id=?").run(now+50,expired.roomId);
  db.close();
  const key = randomBytes(32);
  const file = await backup(database,dir,key,now);
  assert(!(await readFile(file)).includes(active.roomId));
  const after = await room();
  const target = join(dir,"restore.sqlite");
  await assert.rejects(restore(file,database,key),/fresh/);
  await assert.rejects(restore(file,target,randomBytes(32)));
  assert(!existsSync(target));
  await restore(file,target,key,now+100);
  const restored = openDatabase(target);
  try {
    assert.deepEqual(restored.prepare("SELECT id FROM rooms").all().map(r=>r.id),[active.roomId]);
    assert(!restored.prepare("SELECT id FROM rooms WHERE id=?").get(after.roomId));
    assert.equal(restored.prepare("SELECT id FROM submissions").get().id,result.submissionId);
    assert.equal(restored.prepare("SELECT count(*) n FROM debriefs").get().n,1);
    assert.equal(restored.prepare("SELECT count(*) n FROM sync_leases").get().n,0);
    assert(!restored.prepare("PRAGMA foreign_key_check").get());
  } finally { restored.close(); }
  await prune(dir,now+86400000);
  assert(!existsSync(file));
});

test("local-only staging rejects hosted and personal keys while preserving local prompts",async t=>{
  let calls = 0;
  const {room,api,run,snapshot} = await fixture(t,{
    loopbackProxy:true,
    ai:{localOnly:true,apiKey:"fixture-hosted-key",dailyCap:5,transport:async()=>{ calls++; }},
  });
  assert.deepEqual(await (await api("config")).json(),{localAIOnly:true});
  const a = await room();
  assert.equal(a.quota.enabled,false);
  const path = "rooms/"+a.roomId;
  const hint = {action:"hint",revision:0};
  const key = {"x-forwarded-proto":"https","x-ai-key":"fixture-personal-key","x-ai-provider":"groq"};
  const blocked = async (action,body,headers={}) => {
    const response = await api(path+action,a,body,{"Idempotency-Key":"unique",...headers});
    assert.equal(response.status,503);
    assert.equal((await response.json()).error,"ai_paused");
  };
  await blocked("/ai",hint);
  await blocked("/ai",hint,key);
  assert.equal((await api(path+"/ai/local",a,hint)).status,200);
  await run(a);
  await pause();
  await blocked("/debrief/generate",{});
  await blocked("/debrief/regenerate",{},key);
  assert.equal((await api(path+"/debrief/local",a,{})).status,200);
  assert.equal(calls,0);
  assert.equal(snapshot(true).AICalls,0);
});

test("operator brakes preserve queued grading, paid quota and aggregate-only reporting",async t=>{
  const dir = await temp(t);
  const {executionPaused,aiPaused} = switches(dir);
  const execution = join(dir,"execution.paused"), ai = join(dir,"ai.paused");
  await writeFile(execution,"");
  const opts = {executionPaused,runnerHealthy:async()=>true,ai:{
    paused:aiPaused,apiKey:"fixture-hosted-key",dailyCap:1,inputPrice:2,outputPrice:5,
    transport:async()=>Response.json({status:"completed",usage:{input_tokens:20,output_tokens:10},
      output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({answer:"private feedback"})}]}]}),
  }};
  const {room,run,api,snapshot,tick,url} = await fixture(t,opts);
  const a = await room(),b = await room();
  assert.equal((await fetch(url+"/ready")).status,503);
  assert.equal((await fetch(url+"/health")).status,200);
  assert.equal((await (await run(a,"sample")).json()).error,"execution_paused");
  assert.equal((await (await run(a)).json()).status,"grading_pending");
  assert.equal(snapshot(false).Pending,1);
  await unlink(execution);
  await writeFile(ai,"");
  tick();
  await pause();
  assert.equal((await fetch(url+"/ready")).status,200);
  assert.equal(snapshot(true).Pending,0);
  assert.equal((await (await api("rooms/"+a.roomId+"/debrief",a)).json()).status,"done");
  const hint = id => api("rooms/"+b.roomId+"/ai",b,{action:"hint",revision:0},{"Idempotency-Key":id});
  assert.equal((await (await hint("one")).json()).error,"ai_paused");
  assert.equal(snapshot(true).HostedCapPercent,0);
  assert.equal((await run(b,"sample")).status,200);
  await unlink(ai);
  assert.equal((await (await hint("one")).json()).status,"done");
  await hint("two");
  const report = snapshot(true);
  assert.equal(report.QuotaDenials,1);
  assert.equal(report.HostedCapPercent,100);
  assert.equal(report.EstimatedHostedUSD,0.00009);
  assert(report.JavaScriptLatencyMs>=0);
  for (const value of [a.roomId,b.roomToken,"private feedback","fixture-hosted-key","127.0.0.1"])
    assert(!JSON.stringify(report).includes(value));
});

test("mutual TLS authenticates both hosts, pins the app and limits requests and response fields",async t=>{
  const app = localhostTLS(), host = localhostTLS(), other = localhostTLS();
  const input = {code:"code",stdin:"test",language:"python"};
  const calls = [];
  const server = gateway({...host,ca:[app.cert,other.cert],clientCert:app.cert},async (input,budget)=>{
    calls.push({input,budget});
    return {...await fake(input),secret:"omitted"};
  },async()=>true);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin = "https://127.0.0.1:"+server.address().port;
  const runner = privateRunner(origin,{...app,ca:host.cert});
  t.after(()=>{ runner.close(); server.close(); server.closeAllConnections(); });
  assert.equal(await runner.healthy(),true);
  assert.deepEqual(await runner.runCase(input,500),{status:"ok",run:{stdout:"test",stderr:"",wall_time:5}});
  const post = (path,client,fields={}) => new Promise((resolve,reject)=>{
    const req = request(origin+path,{method:"POST",agent:false,ca:host.cert,...client,headers:{"Content-Type":"application/json"}},res=>{
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error",reject);
    req.end(JSON.stringify({...input,remaining:500,...fields}));
  });
  await assert.rejects(post("/execute",{}));
  assert.equal(await post("/execute",other),403);
  assert.equal(await post("/api/v2/packages",app),404);
  for (const extra of [{expectedOutput:"x"},{remaining:2001},{remaining:0},{language:"bash"},{code:"a".repeat(65537)}])
    assert.equal(await post("/execute",app,extra),400);
  assert.deepEqual(calls,[{input,budget:500}]);
  const wrongCA = privateRunner(origin,{...app,ca:other.cert});
  assert.equal(await wrongCA.healthy(),false);
  wrongCA.close();
  assert.throws(()=>privateRunner("http://runner",app));
});
