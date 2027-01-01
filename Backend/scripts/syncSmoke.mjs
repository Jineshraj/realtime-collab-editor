import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { createApp } from "../services/app.js";
import { localhostTLS } from "../tests/tls.js";

const release = process.env.ARENA_URL === "https://127.0.0.1:3319";
const origin = release ? process.env.ARENA_URL : "https://127.0.0.1:3352";
const app = release ? null : createApp(origin, {
  tls: localhostTLS(),
  runCase: async ({stdin}) => ({status:"ok",run:{stdout:stdin,stderr:"",wall_time:4}}),
});
let browser, page;
try {
  if (app) {
    app.server.listen(3352,"127.0.0.1");
    await once(app.server,"listening");
  }
  browser = await chromium.launch({channel: process.platform === "win32" ? "chrome" : undefined});
  page = await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1380,height:850}});
  page.setDefaultTimeout(14000);
  const errors = [], runs = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", req => {
    if (req.url().endsWith("/api/run")) runs.push(req.postDataJSON().mode);
  });
  // Replace just the native chooser. Use real Chromium directory handles,
  // streams, file snapshots and IndexedDB in an isolated browser profile.
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle("empty-room",{create:true});
    window.disk = async (path,text) => {
      let directory = await window.showDirectoryPicker();
      const parts = path.split("/");
      if (parts.length === 2) directory = await directory.getDirectoryHandle(parts.shift());
      const file = await directory.getFileHandle(parts[0],{create:text !== undefined});
      if (text !== undefined) {
        const writer = await file.createWritable();
        await writer.write(text);
        await writer.close();
      }
      return (await file.getFile()).text();
    };
  });
  const button = name => page.getByRole("button",{name,exact:typeof name === "string"});
  const click = name => button(name).click();
  const see = text => page.getByText(text,{exact:true}).first().waitFor();
  const read = name => page.evaluate(path => window.disk(path),name);
  const write = (path,text) => page.evaluate(args => window.disk(...args),[path,text]);
  async function waitFile(name,value) {
    for (let i = 0; i < 60; i++) {
      if ((await read(name)).includes(value)) return;
      await new Promise(resolve => setTimeout(resolve,200));
    }
    assert.fail("Timed out waiting for " + name + " containing " + value + ". Got " + await read(name));
  }
  const editor = text => page.locator(".view-lines").getByText(text,{exact:false}).first().waitFor();
  const shot = async name => {
    if (!process.env.BENCH_SCREENSHOTS) return;
    await mkdir("test-results",{recursive:true});
    await page.screenshot({path:"test-results/" + name + ".png"});
  };
  const solution = "02-workspace/solution.js", notes = "04-debrief/debrief.md";
  const report = "03-evaluation/latest-run.md";
  await page.goto(origin);
  await click("Start round");
  await see("Connected");
  await click("Partner");
  await click("Folder sync");
  await write("existing.txt","keep");
  await click("Sync to Local Folder");
  await see("Choose an empty subfolder. No files were changed.");
  assert.equal(await read("existing.txt"),"keep");
  await page.evaluate(async () => (await window.showDirectoryPicker()).removeEntry("existing.txt"));
  const acquired = page.waitForResponse(r => r.url().endsWith("/sync/lease") && r.ok());
  await click("Sync to Local Folder");
  await see("Folder connected");
  const rules = await read("AGENTS.md");
  for (const pointer of ["CLAUDE.md","GEMINI.md"]) {
    const target = (await read(pointer)).trim();
    assert.equal(target,"@./AGENTS.md");
    assert.equal(await read(target.slice(3)),rules);
  }
  assert.match(rules,/Conflicts/);
  assert(JSON.parse(await read("01-problem/sample-cases.json")).length);
  assert((await read("01-problem/prompt.md")).includes("Constraints"));
  assert.equal(await read(notes),"");
  await shot("folder");
  console.log("Verified empty-folder setup, file tree and relative instruction paths");
  const lease = await acquired;
  const other = await page.request.post(lease.url(),{
    headers:{Origin:origin,Authorization:"Bearer " + (await lease.json()).syncToken},
    data:{action:"acquire",clientKind:"browser",takeover:true},
  });
  assert.equal(other.status(),200);
  await see("Folder paused");
  await write("CLAUDE.md","preserved until takeover");
  await click("Reconnect Folder");
  await see("Another client is syncing this room.");
  assert.equal(await read("CLAUDE.md"),"preserved until takeover");
  page.once("dialog",d => d.accept());
  await click("Take over sync");
  await see("Folder connected");
  await waitFile("CLAUDE.md","@./AGENTS.md");
  console.log("Verified stale writer stops and takeover requires confirmation");
  await page.getByLabel("Auto-run sample tests on agent edit").check();
  await write("GEMINI.md","tamper");
  await write(solution,"// firstAgentEdit\n// secondLine\n");
  await editor("firstAgentEdit");
  await waitFile(report,"Solution revision");
  await waitFile("GEMINI.md","@./AGENTS.md");
  assert.deepEqual(runs,["sample"]);
  await page.getByLabel("Auto-run sample tests on agent edit").uncheck();
  await page.evaluate(async () => {
    const dir = await (await window.showDirectoryPicker()).getDirectoryHandle("02-workspace");
    await (await dir.getFileHandle("solution.js")).move("solution.tmp");
    await new Promise(resolve => setTimeout(resolve,1600));
    if (await Array.fromAsync(dir.keys()).then(keys => keys.includes("solution.js"))) throw Error("Recreated missing file");
    await (await dir.getFileHandle("solution.tmp")).move("solution.js");
  });
  console.log("Verified sample auto-run, file restoration and rename gap");
  await click("Disconnect");
  await write(solution,"// offlineEdit\n// secondLine\n");
  await page.locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.insertText(" browserEdit");
  await click("Reconnect Folder");
  await editor("offlineEdit");
  await waitFile(solution,"browserEdit");
  assert.equal(await read(solution),"// offlineEdit\n// secondLine browserEdit\n");
  await click("Disconnect");
  await write(solution,"// localConflict\n// secondLine browserEdit\n");
  await page.locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.insertText(" serverConflict");
  await click("Reconnect Folder");
  await see("Folder conflict");
  await shot("conflict");
  assert.match(await read(solution),/localConflict/);
  await editor("serverConflict");
  await page.locator(".view-lines").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.insertText(" updated");
  await click("Keep local");
  await page.getByText(/Copies changed/).waitFor();
  await editor("updated");
  assert.match(await read(solution),/localConflict/);
  await click("Merge manually");
  await page.getByLabel("Merged draft").fill("// resolvedDraft\n");
  await click("Apply merge");
  await see("Folder connected");
  await editor("resolvedDraft");
  assert.equal(await read(solution),"// resolvedDraft\n");
  const backups = await page.evaluate(async () => {
    const dir = await (await window.showDirectoryPicker()).getDirectoryHandle("02-workspace");
    const files = [];
    for await (const [name,handle] of dir.entries())
      if (name.includes(".conflict-")) files.push(await (await handle.getFile()).text());
    return files;
  });
  assert.equal(backups.length,2);
  for (const value of ["localConflict","serverConflict"]) assert(backups.some(text => text.includes(value)));
  console.log("Verified offline merge, conflict pause, manual resolution and backups");
  await click("Disconnect");
  await page.evaluate(async () => new Promise((resolve,reject) => {
    const open = indexedDB.open("bench-folders");
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("rooms","readwrite");
      const req = tx.objectStore("rooms").openCursor();
      req.onsuccess = () => {
        const row = req.result;
        const value = row.value;
        delete value.base;
        row.update(value);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  await write(solution,"// unknownBase\n");
  await page.reload();
  await click(/History/);
  await click("Resume");
  await see("Connected");
  await click("Partner");
  await click("Folder sync");
  await click("Reconnect Folder");
  await see("Folder conflict");
  assert.match(await page.locator(".conflict-box").innerText(),/No verified common revision/);
  await click("Keep server");
  await see("Folder connected");
  assert.equal(await read(solution),"// resolvedDraft\n");
  const noteUpload = page.waitForResponse(r => r.url().endsWith("/sync/debrief") && r.ok());
  await write(notes,"NotesBeforeGrading");
  await noteUpload;
  await click(notes);
  assert.equal(await page.getByText("NotesBeforeGrading").count(),0);
  await click(/^Submit/);
  await click("Submit code");
  await click("Open debrief");
  await see("NotesBeforeGrading");
  await write(solution,"// frozenEdit\n");
  await write(notes,"NotesAfterGrading");
  await see("NotesAfterGrading");
  await click("Done");
  assert.equal(await read(solution),"// frozenEdit\n");
  await editor("resolvedDraft");
  assert.deepEqual(runs,["sample","submit"]);
  await click("Disconnect");
  await click("Forget folder");
  await see("No folder connected");
  assert.equal(await read(notes),"NotesAfterGrading");
  assert.deepEqual(errors,[]);
  console.log("Verified missing base after resume, frozen solution, debrief updates and forgetting");
} catch (error) {
  if (page) console.error(await page.locator(".sync-body").innerText({timeout:1000}).catch(() => "No panel"));
  throw error;
} finally {
  await browser?.close();
  await app?.close();
}
