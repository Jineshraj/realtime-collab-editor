// Trusted fixtures on an isolated disposable Docker host only.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { localhostTLS } from "../Backend/tests/tls.js";

const cwd = fileURLToPath(new URL("../",import.meta.url));
const dir = mkdtempSync(join(tmpdir(),"bench-smoke-"));
const origin = "https://127.0.0.1:3319";
const project = "bench-gate-"+randomUUID().slice(0,8);
const env = {...process.env,ARENA_URL:origin,BENCH_TEST_DIR:dir,BENCH_TEST_SECRET:randomBytes(32).toString("hex")};
function compose(...args) {
  execFileSync("docker",["compose","-p",project,"-f","deploy/verify.compose.yml",...args],
    {cwd,env,stdio:"inherit",timeout:100000});
}
const web = localhostTLS(),gateway = localhostTLS(),client = localhostTLS();
function api(path,auth,body) {
  return new Promise((resolve,reject)=>{
    // During an outage the gateway client can spend 18s waiting for a failed
    // connection. Allow the API to return its 503 before aborting the probe.
    const timeout = path === "/api/run" && body?.mode === "sample" ? 22000 : 5000;
    const req = request(origin+path,{ca:web.cert,signal:AbortSignal.timeout(timeout),
      headers:{Origin:origin,"Content-Type":"application/json",...(auth && {Authorization:"Bearer "+auth.roomToken})},
      method:body ? "POST":"GET"}, res=>{
      let data = "";
      res.on("data",part=>{ data += part; });
      res.on("end",()=>{ try { resolve({status:res.statusCode,data:JSON.parse(data)}); } catch { reject(Error("Invalid response")); } });
    });
    req.on("error",reject);
    req.end(body && JSON.stringify(body));
  });
}
async function waitFor(check) {
  for (let i=0;i<45;i++) {
    if (await check().catch(()=>false)) return;
    await delay(1000);
  }
  throw Error("Release check timed out");
}
const ready = async () => (await api("/ready")).status === 200;
try {
  for (const folder of ["app","gateway","controls"]) mkdirSync(join(dir,folder),{mode:0o755});
  for (const [path,data] of Object.entries({
    "app/app.key":client.key,"app/app.pem":client.cert,"app/ca.pem":gateway.cert,
    "app/web.pem":web.cert,"app/web.key":web.key,"gateway/app.pem":client.cert,
    "gateway/runner.key":gateway.key,"gateway/runner.pem":gateway.cert,"gateway/ca.pem":client.cert,
  })) writeFileSync(join(dir,path),data,{mode:0o444});
  compose("up","-d","--no-build");
  await waitFor(ready);
  const {data:room} = await api("/api/rooms",null,{language:"python",minutes:30,problemId:"merge-intervals"});
  const run = mode => api("/api/run",room,{roomId:room.roomId,mode,revision:0});
  compose("stop","gateway");
  await waitFor(async()=> (await api("/ready")).status===503);
  assert.equal((await run("sample")).status,503);
  const flag = join(dir,"controls","execution.paused");
  writeFileSync(flag,"");
  const {data:pending} = await run("submit");
  assert.equal(pending.status,"grading_pending");
  compose("restart","app");
  compose("start","gateway");
  await waitFor(async()=> (await api("/health")).status===200);
  const review = async()=> (await api("/api/rooms/"+room.roomId+"/debrief",room)).data;
  assert.equal((await review()).status,"grading_pending");
  unlinkSync(flag);
  await waitFor(ready);
  await waitFor(async()=> (await review()).status==="done");
  assert.equal((await review()).submissionId,pending.submissionId);
  console.log("Verified gateway outage, paused submission, restart and recovery");
  for (const suite of ["smoke","syncSmoke","phase4Smoke"]) {
    execFileSync(process.execPath,["Backend/scripts/"+suite+".mjs"],{cwd,env,stdio:"inherit",timeout:180000});
  }
} finally {
  try { compose("down","--volumes","--timeout","5"); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
