import assert from "node:assert/strict";
import { readFile, mkdir, readdir } from "node:fs/promises";
import { once } from "node:events";
import { chromium } from "playwright";
import { createApp } from "../services/app.js";
import { problems } from "../services/problems.js";

const external = process.env.ARENA_URL;
const origin = external || "http://localhost:3349";
const releaseTest = origin === "https://127.0.0.1:3319";
assert(releaseTest || ["http://localhost:3349","http://localhost:3318"].includes(origin));
const calls = [];
if (!external) {
  // Verify browser assets independently of the API allowlist.
  const dist = new URL("../../Frontend/dist/", import.meta.url);
  const hidden = [...problems.values()].flatMap(p => p.testCases.filter(t => t.isHidden));
  for (const file of await readdir(dist, {recursive:true})) {
    if (!/\.(?:js|json|html|map)$/.test(file)) continue;
    const content = await readFile(new URL(file.replaceAll("\\", "/"), dist), "utf8");
    for (const test of hidden) {
      for (const v of [test.input, test.expectedOutput].filter(v => v.length >= 24)) {
        assert(!content.includes(v) && !content.includes(JSON.stringify(v).slice(1,-1)), "Private fixture in " + file);
      }
    }
  }
}
// Ordinary CI tests the browser and server without a privileged executor.
const app = external ? null : createApp(origin, { runCase: async ({code, language, stdin}) => {
  calls.push([code, language]);
  const test = [...problems.values()].flatMap(p => p.testCases).find(t => t.input === stdin);
  return { status: "ok", run: { stdout: test.expectedOutput, stderr: "" } };
}});
if (app) {
  app.server.listen(3349, "127.0.0.1");
  await once(app.server, "listening");
}
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === "win32" ? "chrome" : undefined });
  const page = await browser.newPage({ ignoreHTTPSErrors:releaseTest, viewport: { width: 1380, height: 850 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => {
    if (app && msg.location().url === origin+"/api/run" && msg.text().includes("503")) return;
    if (msg.type() === "error") errors.push(msg.text().slice(0, 150));
  });
  const button = name => page.getByRole("button", { name });
  const see = text => page.getByText(text, { exact: true }).first().waitFor();
  const shot = async name => {
    if (!process.env.BENCH_SCREENSHOTS) return;
    await mkdir("test-results", {recursive:true});
    await page.screenshot({path: "test-results/" + name + ".png"});
  };
  await page.goto(origin);
  await see("Start round");
  await shot("lobby");
  for (const [id,language] of [["rate-limiter-bug","javascript"],["merge-intervals","python"]]) {
    const p = problems.get(id);
    const source = await readFile(new URL("../problems/reference/" + id + (language === "python" ? ".py" : ".js"), import.meta.url), "utf8");
    await button(new RegExp(p.title)).click();
    await button(language === "python" ? "Python" : "JavaScript").click();
    await button("Start round").click();
    await see("Connected");
    await see(language === "python" ? "Python highlighting · Ready" : "JavaScript worker · Ready");
    await page.locator(".monaco-editor .view-lines").first().click({position:{x:65,y:13},force:true});
    await page.keyboard.press("Control+a");
    // Send a paste to Monaco without using the host clipboard. Typing a
    // multiline string would trigger automatic indentation on each line.
    await page.evaluate(text => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", {
        clipboardData: data, bubbles: true, cancelable: true,
      }));
    }, source.trimEnd());
    let attempts = 0;
    if (app) await page.route("**/api/run",async route => {
      if (route.request().postDataJSON().mode === "sample" && ++attempts === 1)
        return route.fulfill({status:503,headers:{"Retry-After":"2"},json:{error:"busy"}});
      return route.continue();
    });
    await button(/^Run/).click();
    const samples = p.testCases.filter(t => !t.isHidden).length;
    await see(samples + "/" + samples + " passed");
    if (app) {
      assert.equal(attempts,2);
      await page.unroute("**/api/run");
    }
    await shot(language);
    // Reload an active attempt too. A lost edit must not grade as the starter.
    await page.reload();
    await button(/History/).click();
    await button("Resume").first().click();
    await see("Connected");
    await button(/^Submit/).click();
    await button("Submit code").click();
    await see("Grading complete");
    await see(p.testCases.length + "/" + p.testCases.length + " passed");
    await button("Open debrief").click();
    await see("Round debrief");
    await see(p.checklist[0].label);
    await button("Done").click();
    await button(/Lobby/).click();
    await page.reload();
    await button(/History/).click();
    await button("Review").first().click();
    await see("Grading complete");
    await see("Connected");
    await button(/Lobby/).click();
    await button("Problems").click();
    if (app) {
      const rounds = calls.filter(([,l]) => l === language);
      assert.equal(rounds.length, p.testCases.length + samples);
      for (const [code] of rounds) {
        const expected = source.replaceAll("\r\n","\n").trimEnd();
        assert(code === expected, "Editor mismatch at offset " + [...expected].findIndex((c,i) => c !== code[i])
          + ", lengths " + code.length + "/" + expected.length);
      }
    }
    console.log(language, p.roundType, "edit, run, submit, debrief and resume passed");
  }
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem("bench.rounds.v1")));
  assert.equal(history.length, 2);
  for (const entry of history) {
    assert.deepEqual(Object.keys(entry).sort(), ["expiresAt","language","mode","roomId","score","title"]);
  }
  await button("Paper").click();
  await page.setViewportSize({width:390,height:840});
  await shot("mobile");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await button(/History/).click();
  await button("Clear local history").click();
  await see("Start a round to see it here.");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await app?.close();
}
