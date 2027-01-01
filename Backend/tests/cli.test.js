import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, symlink, rename, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sync, hiddenToken } from "../../Frontend/public/cli/sync.mjs";
import { fixture } from "./roomFixture.js";

async function client(t) {
  const env = await fixture(t);
  const master = await env.room();
  const {roomId} = master;
  const base = "rooms/"+roomId;
  const lease = data => env.api(base+"/sync/lease",master,{clientKind:"browser",...data});
  const key = await (await lease({action:"acquire"})).json();
  const token = key.syncToken;
  await lease({action:"release",syncLeaseId:key.syncLeaseId});
  const parent = await mkdtemp(join(tmpdir(),"bench-cli-"));
  const home = join(parent,"private");
  await mkdir(home);
  const responses = [];
  const transport = async (url,init) => {
    assert.equal(init.redirect,"error");
    assert.equal(init.headers.Origin,"https://bench.test");
    assert(!url.includes(token));
    const response = await fetch(env.url+new URL(url).pathname,{...init,
      headers:{...init.headers,Origin:"http://localhost:5173"}});
    responses.push(response.status);
    return response;
  };
  const options = {roomId,token,home,parent,origin:"https://bench.test",transport};
  const clients = [];
  function create() {
    const c = new Sync(options);
    clients.push(c);
    return c;
  }
  t.after(async () => {
    for (const c of clients) await c.stop();
    await rm(parent,{recursive:true,force:true});
  });
  const cli = create();
  await cli.start();
  const path = join(cli.root,cli.solution);
  const draft = async (value,c = cli) => {
    await writeFile(path,value);
    await c.tick();
    await c.tick();
  };
  async function edit(c,content) {
    const prior = c.files[c.solution];
    await c.upload(c.solution,content,prior);
  }
  return {...env,cli,create,edit,options,master,path,draft,lease,responses,base};
}

test("CLI hides pasted tokens, restores terminal and rejects unsafe origins and identifiers", async () => {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = true;
  input.setRawMode = value => { input.isRaw = value; };
  const pending = hiddenToken(input,output);
  assert(input.isRaw);
  input.write("private-value\r");
  assert.equal(await pending,"private-value");
  assert(!input.isRaw);
  assert(!output.read().toString().includes("private-value"));
  for (const origin of ["http://example.org","https://user@example.org","https://example.org/path"]) {
    assert.throws(() => new Sync({roomId:"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",origin,token:"a".repeat(64)}),/HTTPS/);
  }
  assert.throws(() => new Sync({roomId:"../bad"}),/UUID/);
});

test("CLI validates lease, ETag, private state and frozen workspace while notes continue",async t => {
  const {cli,responses,options,draft,run,master,api,base,path} = await client(t);
  assert.equal(await readFile(join(cli.root,"CLAUDE.md"),"utf8"),"@./AGENTS.md\n");
  await cli.tick();
  assert(responses.includes(304));
  await draft("line one\nline two\n");
  assert.equal(cli.files[cli.solution].revision,1);
  const state = await readFile(cli.statePath,"utf8");
  assert(!state.includes(options.token) && !state.includes("line one"));
  assert.equal(JSON.parse(state).base.revision,1);
  assert(!cli.statePath.startsWith(cli.root));
  if (process.platform !== "win32") assert.equal((await stat(cli.statePath)).mode & 0o077,0);
  assert.equal((await run(master,"sample",1)).status,200);
  await cli.tick();
  assert.match(await readFile(join(cli.root,"03-evaluation/latest-run.md"),"utf8"),/revision 1/);
  await run(master,"submit",1);
  await draft("after freeze");
  assert.equal(cli.files[cli.solution].revision,1);
  assert.equal(await readFile(path,"utf8"),"after freeze");
  await writeFile(join(cli.root,"04-debrief/debrief.md"),"Post-submit notes");
  await cli.tick();
  await cli.tick();
  assert.equal((await (await api(base+"/debrief",master)).json()).agentNotes,"Post-submit notes");
  assert.equal((await api(base+"/sync/token",{roomToken:options.token},{})).status,403);
  assert.equal((await api(base+"/sync/token",master,{})).status,400);
});

test("CLI clean merge, takeover, offline conflict, recheck and manual backups",async t => {
  const {cli,create,edit,path,draft} = await client(t);
  await draft("a\nb\n");
  await edit(cli,"A\nb\n");
  await draft("a\nB\n");
  assert.equal(await readFile(path,"utf8"),"A\nB\n");
  const next = create();
  await assert.rejects(next.start(),/lease_busy/);
  await next.start(true);
  await assert.rejects(cli.tick(),/lease_lost/);
  await cli.stop();
  await edit(next,"server\nB\n");
  await next.stop();
  await writeFile(path,"local\nB\n");
  const resumed = create();
  await resumed.start();
  await resumed.tick();
  await resumed.tick();
  assert.equal(resumed.conflict.disk.text,"local\nB\n");
  await edit(resumed,"later\nB\n");
  resumed.conflict.choice = "local";
  await resumed.tick();
  assert.equal(resumed.files[resumed.solution].text,"later\nB\n");
  assert.equal(await readFile(path,"utf8"),"local\nB\n");
  await resumed.tick();
  resumed.conflict.choice = "prepare";
  await resumed.tick();
  await writeFile(join(resumed.root,resumed.conflict.manual),"combined\nB\n");
  resumed.conflict.choice = "manual";
  await resumed.tick();
  assert.equal(await readFile(path,"utf8"),"combined\nB\n");
  const copies = await readdir(join(cli.root,"02-workspace"));
  assert(copies.some(n => n.includes("-local-")) && copies.some(n => n.includes("-server-")));
});

test("CLI preserves a draft on eviction, missing baseline, rename and a concurrent save", async t => {
  const {cli,path,create,edit,draft} = await client(t);
  for(let i=1;i<=11;i++) await edit(cli,"version "+i);
  await draft("orphan");
  assert.equal(cli.conflict.disk.text,"orphan");
  cli.conflict.choice = "server";
  await cli.tick();
  assert.equal(await readFile(path,"utf8"),"version 11");
  await cli.stop();
  await writeFile(cli.statePath,"{}");
  await writeFile(path,"unknown");
  const resumed = create();
  await resumed.start();
  await resumed.tick();
  await resumed.tick();
  assert.equal(resumed.conflict.disk.text,"unknown");
  resumed.conflict.choice = "local";
  await resumed.tick();
  assert.equal(resumed.files[resumed.solution].text,"unknown");
  await rename(path,path+".tmp");
  await resumed.tick();
  await resumed.tick();
  await assert.rejects(stat(path),{code:"ENOENT"});
  await rename(path+".tmp",path);
  await resumed.tick();
  await edit(resumed,"browser");
  const refresh = resumed.refresh.bind(resumed);
  resumed.refresh = async () => {
    await refresh();
    if ((await readdir(join(resumed.root,"02-workspace"))).some(n => n.endsWith(".tmp")))
      await writeFile(path,"intervening save");
  };
  await resumed.tick();
  assert.equal(await readFile(path,"utf8"),"intervening save");
});

test("CLI rejects traversal and workspace directory links before writing outside",async t => {
  const {cli,options} = await client(t);
  await assert.rejects(cli.read("../outside"),/Invalid workspace path/);
  const problem = join(cli.root,"01-problem");
  await rename(problem,problem+"-old");
  await symlink(options.home,problem,process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(cli.tick(),/Unsafe directory/);
  assert.deepEqual(await readdir(options.home),[".bench-sync"]);
});
