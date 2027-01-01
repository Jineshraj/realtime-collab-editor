import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../services/app.js";
import { openDatabase } from "../services/database.js";
import { buildPrompt } from "../services/aiPartner.js";
import { problems } from "../services/problems.js";
import { localhostTLS } from "./tls.js";

const hosted = "fake-test-credential";
const personal = "fake-personal-test-key";
const sections = { approach:"Linear time", verification:"Check the boundary", nextStep:"Add a test" };
const hint = { action:"hint", revision:0 };
const response = value => Response.json({
  status:"completed", usage:{input_tokens:123, output_tokens:45},
  output:[{type:"message", content:[{type:"output_text", text:JSON.stringify(value)}]}],
});

async function fixture(t, config = {}, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bench-test-"));
  const database = join(dir,"arena.sqlite");
  const calls = [];
  let app;
  const origin = "http://localhost:3370";
  const tls = options.tls;
  const transport = async (url, init) => {
    calls.push({url,init,body:JSON.parse(init.body)});
    if (config.reply) return config.reply(init);
    await delay(15);
    return response(calls.at(-1).body.text.format.schema.required.includes("answer") ? {answer:"A hint"} : sections);
  };
  async function start() {
    app = createApp(origin, { database, usageSecret:"stable-test-secret",
      runCase: async ({stdin}) => ({status:"ok",run:{stdout:stdin, stderr:"private stderr", wall_time:3}}),
      ai: {apiKey:hosted, dailyCap:50, ...config, transport}, ...options });
    app.server.listen(0, "127.0.0.1");
    await once(app.server,"listening");
  }
  async function stop() { await app.close(); app = null; }
  t.after(async () => {
    if (app) await stop();
    for (const file of readdirSync(dir)) unlinkSync(join(dir,file));
    rmdirSync(dir);
  });
  await start();
  function inspect(sql) {
    const db = openDatabase(database);
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  async function send(path, auth, data, key = randomUUID(), byok, provider) {
    const headers = {origin, "content-type":"application/json", authorization:"Bearer " + auth?.roomToken};
    if (key) headers["Idempotency-Key"] = key;
    if (byok) headers["x-ai-key"] = byok;
    if (provider) headers["x-ai-provider"] = provider;
    const method = data ? "POST" : "GET";
    const url = (tls ? "https" : "http") + "://127.0.0.1:" + app.server.address().port + "/api/" + path;
    const body = JSON.stringify(data);
    if (tls) return new Promise((resolve,reject) => {
      const req = https.request(url, {headers, method, ca:tls.cert}, res => {
        let value = "";
        res.on("data", chunk => { value += chunk; });
        res.on("end", () => resolve({status:res.statusCode, data:JSON.parse(value)}));
      });
      req.on("error",reject);
      req.end(body);
    });
    const res = await fetch(url,{method, headers, body});
    return {status:res.status, data:await res.json()};
  }
  async function create(problemId="rate-limiter-bug") {
    const created = await send("rooms",null,{problemId,language:"javascript",minutes:30});
    assert.equal(created.status,201);
    const {roomId,roomToken} = created.data;
    const auth = {roomId,roomToken};
    const api = (path, ...args) => send("rooms/" + roomId + "/" + path, auth, ...args);
    const run = (mode="submit") => send("run", auth, {roomId,mode,revision:0});
    const review = async () => (await api("debrief")).data;
    return {auth, api, run, review};
  }
  return {database, calls, create, inspect, start, stop, tick: () => app.tick()};
}

test("Classic rejects assistance, all rooms require completed grading and explicit generation", async t => {
  const { create, calls, inspect } = await fixture(t);
  const { api,run,review } = await create("merge-intervals");
  assert.equal((await api("ai",hint)).status,403);
  assert.equal((await api("debrief")).status,409);
  for (const action of ["generate","regenerate"]) assert.equal((await api("debrief/"+action,{})).status,409);
  await run();
  const original = await review();
  assert.equal(original.status,"done");
  assert.equal((await api("debrief/generate",{},null)).status,400);
  assert.equal((await api("debrief/regenerate",{})).status,403);
  assert.equal((await api("debrief/generate",{baseURL:"https://example.org"})).status,400);
  for (let i=0;i<4;i++) assert.deepEqual(await review(),original);
  assert.equal(calls.length,0);
  const responses = await Promise.all(["abc","abc","xyz","other"].map(k => api("debrief/generate",{},k)));
  for (const res of responses) assert.deepEqual(res.data.generated,sections);
  assert.deepEqual((await api("debrief/generate",{})).data.generated,sections);
  assert.equal(calls.length,1);
  assert.equal((await review()).quota.debrief,0);
  assert.equal(inspect("SELECT * FROM usage WHERE scope LIKE 'ai:debrief:%'").length,1);
  const [record] = inspect("SELECT * FROM ai_requests");
  assert.equal(record.inputTokens,123);
  assert.equal(record.outputTokens,45);
  const [{url,init,body}] = calls;
  assert.equal(url,"https://api.openai.com/v1/responses");
  assert.equal(init.redirect,"error");
  assert.equal(body.store,false);
  assert.equal(body.max_output_tokens,600);
  assert.equal(body.stream,false);
  assert.equal(JSON.parse(body.input).code,inspect("SELECT frozenCode FROM submissions")[0].frozenCode);
  for (const p of problems.values()) for (const c of p.testCases.filter(c=>c.isHidden)) {
    assert(!body.input.includes(JSON.stringify(c.input).slice(1,-1)));
    assert(!body.input.includes(c.id));
  }
  assert(!body.input.includes("private stderr"));
});

test("failed sample context, duplicate hints, daily IP and per-room budgets survive restart", async t => {
  const { create, calls, stop, start } = await fixture(t);
  const room = await create();
  const { api,run } = room;
  const explain = { ...hint,action:"explain" };
  assert.equal((await api("ai",explain)).status,409);
  assert.equal((await api("ai",hint,"insecure",personal)).status,400);
  assert.equal((await api("ai",{...hint,revision:77})).status,409);
  await run("sample");
  const pair = await Promise.all([api("ai",explain,"a"),api("ai",explain,"a")]);
  assert.deepEqual(pair[0].data,pair[1].data);
  assert.equal(calls.length,1);
  assert(JSON.parse(calls[0].body.input).failedSamples.length > 0);
  assert.equal((await api("ai",{...hint,action:"complexity"})).data.answer,"A hint");
  for (let i=0;i<3;i++) await api("ai",hint);
  await stop();
  await start();
  assert.equal((await api("ai",hint)).data.status,"unavailable_quota");
  await run();
  assert.equal((await api("ai",hint)).status,410);
  assert.equal((await api("debrief/generate",{})).data.generation,"done");
  for (let i=0;i<3;i++) {
    const another = await create();
    for (let j=0;j<5;j++) await another.api("ai",hint);
  }
  assert.equal(calls.length,20);
  const extra = await create();
  assert.equal((await extra.api("ai",hint)).data.status,"unavailable_quota");
});

test("hosted AI fails closed and respects the rolling global ceilings", async t => {
  const disabled = await fixture(t,{dailyCap:undefined});
  const off = await disabled.create();
  await off.run();
  assert.equal((await off.api("debrief/generate",{})).data.generation,"unavailable_quota");
  assert.equal(disabled.calls.length,0);
  let clock = Date.now();
  const {create,calls} = await fixture(t,{minuteCap:1,dailyCap:2},{now:()=>clock});
  const a = await create(), b = await create();
  await a.api("ai",hint);
  assert.equal((await b.api("ai",hint)).data.status,"unavailable_quota");
  clock += 61000;
  await b.api("ai",hint);
  clock += 61000;
  assert.equal((await a.api("ai",hint)).data.status,"unavailable_quota");
  assert.equal(calls.length,2);
});

test("timeout keeps the deterministic review and consumes one reservation", async t => {
  const {create,calls} = await fixture(t,{timeout:30,reply:async ({signal})=>{
    await delay(1000, null, {signal});
  }});
  const {run,api,review} = await create();
  await run();
  const original = await review();
  const result = await api("debrief/generate",{});
  assert.equal(result.data.generation,"provider_unavailable");
  assert.deepEqual(result.data.checklist,original.checklist);
  assert.equal((await api("debrief/generate",{})).data.generation,"unavailable_quota");
  assert.equal(calls.length,1);
});

test("HTTPS personal regeneration is bounded, preserves earlier success and keeps credentials out of storage", async t => {
  let fail = false;
  const {create,calls,inspect,stop,database} = await fixture(t,{dailyCap:0,reply:async init=>{
    assert.equal(init.headers.Authorization,"Bearer " + personal);
    if (fail) throw Error(personal);
    await delay(50);
    return response(sections);
  }},{tls:localhostTLS()});
  const {run,api,review} = await create();
  await run();
  const regen = key => api("debrief/regenerate",{},key,personal);
  assert.equal((await api("debrief/regenerate",{},null,personal)).status,400);
  assert.equal((await api("debrief/generate",{},"generate",personal)).data.version,1);
  await Promise.all([regen("r1"),regen("r2")]);
  assert.equal((await regen("r2")).data.version,2);
  assert.equal(calls.length,2);
  fail = true;
  const failed = (await regen("r3")).data;
  assert.equal(failed.generation,"provider_unavailable");
  assert(!JSON.stringify(failed).includes(personal));
  assert.deepEqual((await review()).generated,sections);
  assert.equal((await review()).version,2);
  await regen("r4");
  assert.equal((await regen("r5")).data.generation,"rate_limited");
  assert.equal(inspect("SELECT * FROM usage WHERE scope LIKE 'ai:%'").length,0);
  assert.equal(inspect("SELECT * FROM ai_requests WHERE byok=1").length,4);
  await stop();
  for (const token of [hosted,personal]) assert(!readFileSync(database).includes(token));
});

test("a hard stop after dispatch marks generation interrupted and never retries it on startup", async t => {
  const {database,create,stop,start,calls,inspect} = await fixture(t);
  const {auth,run,review,api} = await create();
  await run();
  const checklist = (await review()).checklist;
  await stop();
  const child = spawnSync(process.execPath,[fileURLToPath(new URL("./ai-crash-child.mjs",import.meta.url)),database],
    {windowsHide:true,timeout:15000,input:JSON.stringify(auth)});
  assert.ifError(child.error);
  assert.notEqual(child.status,0);
  assert.equal(inspect("SELECT status FROM ai_requests")[0].status,"running");
  for (const value of [auth.roomToken,hosted]) assert(!child.stderr.includes(value) && !child.stdout.includes(value));
  await start();
  assert.equal((await review()).generation,"interrupted");
  assert.deepEqual((await review()).checklist,checklist);
  assert.equal((await review()).quota.debrief,0);
  for (const key of ["crash","new"]) assert.equal((await api("debrief/generate",{},key)).data.generation,"interrupted");
  assert.equal(calls.length,0);
});

test("long source removes narrative first and signals truncation", () => {
  const {body,truncated} = buildPrompt({action:"hint",problem:problems.get("rate-limiter-bug"),
    code:"😁".repeat(15000),language:"python",failures:[]});
  assert(truncated);
  assert(JSON.parse(body.input).codeTruncated);
  assert(!JSON.parse(body.input).description);
  assert(Buffer.byteLength(body.input)+Buffer.byteLength(body.instructions)<6000);
});

test("pending and failed grades reject both generation routes without spending", async t => {
  let time = Date.now();
  const {create,calls,inspect,tick} = await fixture(t,{},{
    now:()=>time, runCase:async () => { throw Error("offline"); },
  });
  const {api,run,review} = await create();
  await run();
  for (const status of ["grading_pending","grading_failed"]) {
    assert.deepEqual(await review(),{status});
    for (const op of ["generate","regenerate"]) assert.equal((await api("debrief/" + op,{})).status,409);
    if (status === "grading_pending") {
      for (let n=1; n<10; n++) {
        time += 31000;
        tick();
        await new Promise(resolve => setImmediate(resolve));
      }
    }
  }
  assert.equal(calls.length,0);
  assert.equal(inspect("SELECT * FROM ai_requests").length,0);
});

test("existing agent feedback takes precedence and survives BYOK regeneration", async t => {
  const {create,inspect,calls} = await fixture(t, {}, {tls:localhostTLS()});
  const {api,run} = await create();
  await run();
  inspect("UPDATE debriefs SET agentNotes='Review the loop invariant' RETURNING submissionId");
  const cached = (await api("debrief/generate",{})).data;
  assert.equal(cached.agentNotes,"Review the loop invariant");
  assert.equal(calls.length,0);
  const fresh = (await api("debrief/regenerate",{},"new-review",personal)).data;
  assert.deepEqual(fresh.generated,sections);
  assert.equal(fresh.agentNotes,cached.agentNotes);
  assert.equal(fresh.quota.debrief,1);
});

test("each personal provider uses only its endpoint and key, accounts for usage and preserves reviews on failure",async t => {
  let invalid = false;
  const {create,calls,inspect} = await fixture(t,{reply:init => {
    const body = JSON.parse(init.body);
    const schema = body.output_config?.format.schema ?? body.response_format.json_schema.schema;
    const text = invalid ? "bad output" : JSON.stringify(schema.required.includes("answer") ? {answer:"A hint"} : sections);
    if (body.output_config) return Response.json({stop_reason:"end_turn",content:[{type:"text",text}],
      usage:{input_tokens:18,output_tokens:9}});
    return Response.json({choices:[{finish_reason:"stop",message:{content:text}}],
      usage:{prompt_tokens:18,completion_tokens:9}});
  }},{tls:localhostTLS()});
  const endpoints = {
    groq:"https://api.groq.com/openai/v1/chat/completions",
    gemini:"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    anthropic:"https://api.anthropic.com/v1/messages",
    openrouter:"https://openrouter.ai/api/v1/chat/completions",
  };
  for (const [provider,endpoint] of Object.entries(endpoints)) {
    const {api,run,review} = await create();
    const key = personal + provider;
    assert.equal((await api("ai",hint,"missing",null,provider)).status,403);
    const interactive = await api("ai",hint,"first",key,provider);
    assert.equal(interactive.data.answer,"A hint");
    assert.equal(interactive.data.quota.interactive,5);
    const {url,init,body} = calls.at(-1);
    assert.equal(url,endpoint);
    assert.equal(init.redirect,"error");
    assert.equal(body.stream,false);
    assert.equal(body.max_tokens,600);
    assert.equal(init.headers[provider==="anthropic" ? "x-api-key" : "Authorization"],
      provider==="anthropic" ? key : "Bearer " + key);
    assert(!JSON.stringify(body).includes(key));
    await run();
    const saved = (await api("debrief/generate",{},"first",key,provider)).data;
    assert.deepEqual(saved.generated,sections);
    assert(saved.source.toLowerCase().startsWith(provider+" · "));
    assert.equal(saved.quota.debrief,1);
    invalid = true;
    assert.equal((await api("debrief/regenerate",{},"second",key,provider)).data.generation,"provider_unavailable");
    assert.deepEqual((await review()).generated,sections);
    invalid = false;
  }
  const {api} = await create();
  assert.equal((await api("ai",hint,"other",personal,"__proto__")).status,400);
  assert.equal((await api("ai",{...hint,baseURL:"http://localhost"},"url",personal,"groq")).status,400);
  assert.equal(calls.length,12);
  const rows = inspect("SELECT * FROM ai_requests");
  assert(rows.every(row => row.byok && row.inputTokens===18 && row.outputTokens===9));
  assert(!JSON.stringify(rows).includes(personal));
});

test("local prompts enforce round mode, revisions, grading and data minimization without cloud calls",async t => {
  const {create,calls,inspect} = await fixture(t);
  const debug = await create();
  assert.equal((await debug.api("ai/local",{...hint,revision:42})).status,409);
  assert.equal((await debug.api("ai/local",{...hint,action:"explain"})).status,409);
  assert.deepEqual((await debug.api("ai/local",hint)).data.schema.required,["answer"]);
  const classic = await create("merge-intervals");
  assert.equal((await classic.api("ai/local",hint)).status,403);
  assert.equal((await classic.api("debrief/local",{})).status,409);
  await classic.run();
  const {data} = await classic.api("debrief/local",{});
  const input = JSON.parse(data.input);
  assert.equal(input.code,inspect("SELECT frozenCode FROM submissions")[0].frozenCode);
  for (const row of input.grading) assert.deepEqual(Object.keys(row).sort(),["hidden","passed","skipped"]);
  for (const example of problems.get("merge-intervals").testCases.filter(t => t.isHidden))
    assert(!data.input.includes(JSON.stringify(example.input).slice(1,-1)));
  assert.equal(calls.length,0);
  assert.equal(inspect("SELECT * FROM ai_requests").length,0);
});
