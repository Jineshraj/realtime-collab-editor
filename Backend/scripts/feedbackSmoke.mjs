import { chromium } from "playwright";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createApp } from "../services/app.js";
import { problems } from "../services/problems.js";
import { localhostTLS } from "../tests/tls.js";

const origin = "https://127.0.0.1:3351";
const personal = "personal-key-test-only";
const hidden = [...problems.values()].flatMap(p => p.testCases.filter(t => t.isHidden));
const unsafe = '**Trace the queue.** <img src=x onerror="alert(1)"> [link](https://example.org) ![image](https://example.org/image)';
const calls = [];
const app = createApp(origin, {
  tls: localhostTLS(),
  runCase: async ({stdin}) => ({status:"ok",run:{stdout:stdin,stderr:"",wall_time:4}}),
  ai: {
    apiKey:"hosted-test-only", dailyCap:20,
    async transport(url, {body,headers}) {
      const request = JSON.parse(body);
      calls.push({personal:headers.Authorization === "Bearer " + personal, input: request.input});
      const fields = request.text.format.schema.required;
      const result = Object.fromEntries(fields.map(field=>[field,unsafe]));
      return Response.json({status:"completed",output:[{type:"message",
        content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    },
  },
});
let browser;
try {
  app.server.listen(3351,"127.0.0.1");
  await once(app.server,"listening");
  browser = await chromium.launch({channel: process.platform === "win32" ? "chrome" : undefined});
  const page = await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1380,height:850}});
  page.setDefaultTimeout(12000);
  const errors = [], keyedPaths = [];
  page.on("pageerror", e => errors.push(e.name));
  page.on("console", msg => { if (msg.type() === "error") errors.push("console error"); });
  page.on("dialog", async d => { errors.push("unexpected dialog"); await d.dismiss(); });
  page.on("request", req => {
    if (req.headers()["x-ai-key"]) keyedPaths.push(new URL(req.url()).pathname.split("/").at(-1));
    if (!req.url().startsWith(origin) && !req.url().startsWith("blob:")) errors.push("external request");
  });
  const button = name => page.getByRole("button",{name,exact:typeof name === "string"});
  const see = text => page.getByText(text,{exact:true}).first().waitFor();
  const shot = async name => {
    if (!process.env.BENCH_SCREENSHOTS) return;
    await mkdir("test-results",{recursive:true});
    await page.screenshot({path:"test-results/" + name + ".png"});
  };
  const stored = () => page.evaluate(() => JSON.stringify([localStorage,sessionStorage]));
  const save = async remember => {
    await page.getByLabel("Personal API key").fill(personal);
    if (remember) await page.getByRole("checkbox").check();
    await button("Save").click();
  };
  async function download() {
    const event = page.waitForEvent("download");
    await button("Export Markdown").click();
    const file = await event;
    const text = await readFile(await file.path(),"utf8");
    assert(text.includes("Test checklist"));
    assert(!text.includes(personal));
    assert(!text.includes("example.org") && !text.includes("<img") && !text.includes("onerror"));
    for (const c of hidden) assert(!text.includes(c.input));
    return text;
  }
  await page.goto(origin);
  await button("Start round").click();
  await see("Connected");
  await button("Partner").click();
  assert(await button("Explain failure").isDisabled());
  await button("Request hint").click();
  await see("Trace the queue.");
  await button(/^Run/).click();
  await button("Explain failure").click();
  await see("3 of 5 hosted requests left");
  await shot("partner");
  assert.equal(await page.locator(".feedback-text a, .feedback-text img").count(),0);
  await button("Settings").click();
  await save(false);
  assert(!(await stored()).includes(personal));
  await button("Check complexity").click();
  await page.locator(".msg-entry").nth(2).waitFor();
  assert.deepEqual(calls.map(c=>c.personal),[false,false,true]);
  await button(/^Submit/).click();
  await button("Submit code").click();
  await button("Open debrief").click();
  await see("Round debrief");
  assert.equal(calls.length,3);
  assert(!(await download()).includes("Trace the queue"));
  await button("Generate feedback").click();
  await see("Actionable Next Step");
  assert((await download()).includes("Trace the queue"));
  await button("Regenerate with my key").click();
  await see("OpenAI · gpt-5.4-mini · Version 2");
  await shot("review");
  assert.deepEqual(keyedPaths,["ai","generate","regenerate"]);
  assert.equal(await page.locator(".feedback-text a, .feedback-text img").count(),0);
  await button("Done").click();
  await button("Open debrief").click();
  await see("Actionable Next Step");
  assert.equal(calls.length,5);
  await button("Settings").click();
  await save(true);
  assert((await stored()).includes(personal));
  await page.reload();
  await button("Settings").click();
  await button("Forget key").click();
  assert(!(await stored()).includes(personal));
  await button(/Merge Overlapping/).click();
  await button("Python").click();
  await button("Start round").click();
  await see("Connected");
  assert.equal(await button("Partner").count(),0);
  await button(/^Submit/).click();
  await button("Submit code").click();
  await button("Open debrief").click();
  await button("Generate feedback").click();
  await see("Actionable Next Step");
  assert.equal(calls.length,6);
  assert(!calls.at(-1).personal);
  for (const {input} of calls) {
    assert(!input.includes(personal));
    for (const t of hidden) assert(!input.includes(JSON.stringify(t.input).slice(1,-1)));
  }
  assert.deepEqual(errors,[]);
  console.log("HTTPS partner, key storage, Classic restrictions, cached reviews and safe Markdown exports passed");
} finally {
  await browser?.close();
  await app.close();
}
