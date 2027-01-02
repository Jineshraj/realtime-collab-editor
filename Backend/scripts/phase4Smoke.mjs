import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createApp } from "../services/app.js";
import { localhostTLS } from "../tests/tls.js";
import { fake } from "../tests/roomFixture.js";

const release = process.env.ARENA_URL === "https://127.0.0.1:3319";
const origin = release ? process.env.ARENA_URL : "https://127.0.0.1:3353";
const tls = release ? {cert:await readFile(join(process.env.BENCH_TEST_DIR,"web","fullchain.pem"))} : localhostTLS();
const dir = await mkdtemp(join(tmpdir(),"bench-phase4-"));
const cloud = [];
const app = release ? null : createApp(origin,{
  tls,runCase:fake,ai:{transport:async (url,init) => {
    cloud.push({url,key:init.headers.Authorization});
    return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({answer:"Cloud hint"})}}]});
  }},
});
let browser, page, child;
const faults = [];
let output = "";
try {
  if (app) {
    app.server.listen(3353,"127.0.0.1");
    await once(app.server,"listening");
  }
  browser = await chromium.launch({channel:process.platform === "win32" ? "chrome" : undefined});
  page = await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1380,height:850}});
  page.setDefaultTimeout(13000);
  page.on("pageerror",error => faults.push(error.name));
  const click = name => page.getByRole("button",{name,exact:typeof name === "string"}).click();
  const see = text => page.getByText(text,{exact:true}).first().waitFor();
  const shot = async name => {
    if (!process.env.BENCH_SCREENSHOTS) return;
    await mkdir("test-results",{recursive:true});
    await page.screenshot({path:"test-results/"+name+".png"});
  };
  // Exercise the fallback even in a browser that normally has a native picker.
  await page.addInitScript(() => {
    Object.defineProperty(window,"showDirectoryPicker",{value:undefined});
    Object.defineProperty(navigator,"clipboard",{value:undefined});
  });
  let allowed = false;
  const local = [];
  await page.route("http://localhost:11434/**",async route => {
    const req = route.request();
    const headers = req.headers();
    assert(!headers.authorization && !headers.cookie && !headers["x-ai-key"]);
    if (!allowed) return route.abort("blockedbyclient");
    const cors = {"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"content-type",
      "Access-Control-Allow-Methods":"GET,POST,OPTIONS"};
    if (req.method() === "OPTIONS") return route.fulfill({status:204,headers:cors});
    if (req.url().endsWith("/api/tags")) return route.fulfill({headers:cors,
      json:{models:[{name:"fixture-local"},{name:"remote:cloud"},{name:"remote",remote_host:"remote"}]}});
    assert.equal(req.url(),"http://localhost:11434/api/chat");
    const data = req.postDataJSON();
    assert.equal(data.stream,false);
    assert.equal(data.options.num_predict,600);
    assert.equal(data.model,"fixture-local");
    const input = JSON.parse(data.messages[1].content);
    local.push(input);
    const value = input.grading ? {approach:"Local review text",verification:"Check edges",nextStep:"Try a test"} : {answer:"Local hint"};
    return route.fulfill({headers:cors,json:{done:true,message:{content:JSON.stringify(value)}}});
  });
  await page.goto(origin);
  const picker = page.getByRole("combobox",{name:/Provider/});
  if (!release) {
    await click("Settings");
    await picker.selectOption("groq");
    await page.getByLabel("Personal API key").fill("fixture-groq-key");
    await picker.selectOption("gemini");
    assert.equal(await page.getByLabel("Personal API key").inputValue(),"");
    await page.getByLabel("Personal API key").fill("fixture-gemini-key");
    await click("Save");
  }
  const created = page.waitForResponse(r => r.url() === origin+"/api/rooms");
  await click("Start round");
  const {roomId} = await (await created).json();
  await see("Connected");
  await click("Partner");
  if (release) {
    assert(await page.getByRole("button",{name:"Request hint"}).isDisabled());
  } else {
    await click("Request hint");
    await see("Cloud hint");
    assert.deepEqual(cloud,[{url:"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key:"Bearer fixture-gemini-key"}]);
  }
  await click("Settings");
  if (release) {
    await page.getByText(/Cloud AI is disabled/).waitFor();
    assert.deepEqual(await picker.locator("option").evaluateAll(options => options.map(o => o.value)),["ollama"]);
    assert.equal(await page.getByLabel("Personal API key").count(),0);
  }
  await picker.selectOption("ollama");
  await click("Connect to Ollama");
  await page.getByText(/Cannot reach Ollama/).waitFor();
  await shot("ollama-fallback");
  allowed = true;
  await click("Connect to Ollama");
  await page.getByRole("combobox",{name:/Local model/}).waitFor();
  assert.equal(await page.locator("select").last().locator("option").count(),1);
  await shot("ollama-settings");
  await click("Save");
  assert.equal(local.length,0);
  await click("Request hint");
  await see("Local hint");
  await click("Folder sync");
  await page.getByRole("combobox",{name:/Shell/}).selectOption("posix");
  assert.match(await page.locator(".cli-sync pre").innerText(),/^export BENCH_ORIGIN=/);
  await shot("cli");
  const download = page.waitForEvent("download");
  await page.getByText("Download sync.mjs",{exact:true}).click();
  const file = join(dir,"sync.mjs");
  await (await download).saveAs(file);
  assert((await readFile(file)).equals(await readFile(new URL("../../Frontend/public/cli/sync.mjs",import.meta.url))));
  await click("Copy sync token");
  const token = await page.getByLabel("Sync token").inputValue();
  assert.match(token,/^[a-f0-9]{64}$/);
  const stored = await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]));
  assert(!stored.includes(token) && !stored.includes("fixture-gemini-key"));
  console.log("Provider isolation, blocked Ollama fallback, direct hint and CLI download passed");

  const ca = join(dir,"localhost.pem");
  await writeFile(ca,tls.cert);
  child = spawn(process.execPath,[file,roomId],{cwd:dir,windowsHide:true,env:{
    ...process.env,USERPROFILE:dir,HOME:dir,BENCH_ORIGIN:origin,SYNC_TOKEN:token,NODE_EXTRA_CA_CERTS:ca,
  }});
  child.stdout.on("data",chunk => { output += chunk; });
  child.stderr.on("data",chunk => { output += chunk; });
  async function waitFor(check) {
    for (let i=0;i<120;i++) {
      if (child.exitCode !== null) throw Error("CLI exited during sync");
      if (await check()) return;
      await delay(100);
    }
    throw Error("CLI timed out");
  }
  await waitFor(() => output.includes("Syncing arena-room-"));
  const root = join(dir,"arena-room-"+roomId);
  const solution = join(root,"02-workspace","solution.js");
  await writeFile(solution,"// cliMergedDraft\n");
  await page.locator(".view-lines").getByText("cliMergedDraft",{exact:false}).first().waitFor();
  await click(/^Run/);
  await waitFor(async () => (await readFile(join(root,"03-evaluation","latest-run.md"),"utf8")).includes("Solution revision"));
  await click(/^Submit/);
  await click("Submit code");
  await click("Open debrief");
  await waitFor(() => output.includes("Solution frozen"));
  await writeFile(solution,"// neverSubmitted\n");
  await writeFile(join(root,"04-debrief","debrief.md"),"CLI notes after submit");
  await see("CLI notes after submit");
  await click("Generate local feedback");
  await see("Local review text");
  assert.equal(local.length,2);
  assert.equal(local[1].code,"// cliMergedDraft\n");
  assert.equal(cloud.length,release ? 0 : 1);
  assert(!output.includes(token));
  assert.deepEqual(faults,[]);
  console.log("Standalone HTTPS CLI, sample report, frozen grade, agent notes and direct local debrief passed");
} catch (err) {
  if (page) console.error(await page.locator("[role=alert]").allTextContents());
  if (child) console.error("CLI exit",child.exitCode,output.replace(/[a-f0-9]{32,}/gi,"[redacted]").slice(-240));
  throw err;
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child,"exit");
    child.kill();
    await exited;
  }
  await browser?.close();
  await app?.close();
  await rm(dir,{recursive:true,force:true});
}
