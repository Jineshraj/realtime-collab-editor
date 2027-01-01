#!/usr/bin/env node
// Bench standalone folder client. Copy this one file. Requires Node 22.15+.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname, relative, isAbsolute, sep, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const notes = "04-debrief/debrief.md";
const owned = ["AGENTS.md","CLAUDE.md","GEMINI.md","01-problem/prompt.md",
  "01-problem/sample-cases.json","03-evaluation/latest-run.md"];
const sha = value => createHash("sha256").update(value).digest("hex");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const retry = Symbol("retry");
const fail = message => { throw new Error(message); };
const text = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const inside = (parent,child) => {
  const rel = relative(parent,child);
  return !isAbsolute(rel) && rel.split(sep)[0] !== "..";
};

export async function hiddenToken(input = process.stdin, output = process.stderr) {
  if (!input.isTTY) fail("Use an interactive terminal or SYNC_TOKEN.");
  output.write("Sync token (hidden): ");
  const raw = !!input.isRaw;
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise((resolve,reject) => {
      let value = "";
      function read(chunk) {
        for (const char of chunk.toString()) {
          if (char === "\r" || char === "\n") return finish(value);
          if (char === "\u0003" || char === "\u0004" || value.length > 512) return finish();
          if (char === "\u007f" || char === "\b") value = value.slice(0,-1);
          else value += char;
        }
      }
      function finish(result) {
        input.off("data",read);
        input.off("end",finish);
        if (result) resolve(result);
        else reject(Error("Token entry cancelled."));
      }
      input.on("data",read);
      input.once("end",finish);
    });
  } finally {
    input.setRawMode(raw);
    input.pause();
    output.write("\n");
  }
}

async function stat(path) {
  try { return await lstat(path); }
  catch (err) { if (err.code !== "ENOENT") throw err; }
}

async function directory(path) {
  if (!await stat(path)) await mkdir(path,{mode:0o700});
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path)
    fail("Unsafe directory. Refusing links.");
}

async function regular(path) {
  const info = await stat(path);
  if (!info) return;
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || await realpath(path) !== path)
    fail("Unsafe file. Refusing links.");
  return info;
}

// A staged sibling keeps replacement atomic. Validate the destination again
// after the network check and immediately before rename.
async function atomic(path, content, validate) {
  const temporary = join(dirname(path),".bench-" + randomUUID() + ".tmp");
  const file = await open(temporary,"wx",0o600);
  try {
    try { await file.writeFile(content); await file.sync(); }
    finally { await file.close(); }
    await regular(temporary);
    await validate();
    await rename(temporary,path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function loadState(dir, name) {
  await directory(dir);
  if (process.platform !== "win32" && ((await lstat(dir)).mode & 0o077))
    fail("Make ~/.bench-sync private (mode 700).");
  for (const entry of await readdir(dir)) {
    if (!/^[a-f0-9]{64}\.json$/.test(entry)) continue;
    const path = join(dir,entry);
    if (!(await regular(path))) continue;
    let data;
    try { data = JSON.parse(await readFile(path,"utf8")); }
    catch { continue; } // No trustworthy base. Reconcile against disk.
    if (Number.isSafeInteger(data?.expiresAt) && data.expiresAt <= Date.now()) await unlink(path);
  }
  const path = join(dir,name);
  if (!await regular(path)) return {};
  try {
    const data = JSON.parse(await readFile(path,"utf8"));
    return {base:data.base,notesHash:data.notesHash,initializing:data.initializing === true};
  } catch { return {}; }
}

export class Sync {
  constructor({origin,roomId,token,parent=process.cwd(),home=homedir(),transport=fetch}) {
    if (!uuid.test(roomId)) fail("Expected a room UUID.");
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || ![parsed.origin,parsed.origin+"/"].includes(origin))
      fail("Set BENCH_ORIGIN to the exact HTTPS app origin.");
    if (!/^[a-f0-9]{64}$/.test(token)) fail("Invalid sync token. Copy a fresh token from Folder sync.");
    this.origin = parsed.origin;
    this.roomId = roomId;
    this.token = token;
    this.parent = parent;
    this.home = home;
    this.transport = transport;
    this.previous = new Map();
    this.abort = new AbortController();
  }

  check() {
    if (this.abort.signal.aborted) fail("Disconnected.");
    if (this.lease && !(Date.now() < this.until)) fail("lease_lost");
  }

  async request(route,data,headers={},release=false) {
    if (!release) this.check();
    const url = this.origin + "/api/rooms/" + this.roomId + "/" + route;
    const res = await this.transport(url,{
      method:data ? "POST" : "GET",redirect:"error",
      signal:release ? AbortSignal.timeout(2500) : AbortSignal.any([this.abort.signal,AbortSignal.timeout(10000)]),
      headers:{Origin:this.origin,Authorization:"Bearer " + this.token,
        ...(data && {"Content-Type":"application/json"}),...headers},
      body:data ? JSON.stringify(data) : undefined,
    });
    if (!release) this.check();
    if (res.status === 304 || res.status === 204) return {res};
    const body = await res.json();
    if (!res.ok) {
      const errors = ["lease_busy","lease_lost","frozen","merge_conflict","base_unavailable","classic","unauthorized","state_limit"];
      fail(errors.includes(body.error) ? body.error : "Sync request failed.");
    }
    return {res,body};
  }

  async start(takeover=false) {
    this.root = join(await realpath(this.parent),"arena-room-" + this.roomId);
    this.dir = join(await realpath(this.home),".bench-sync");
    if (inside(this.root,this.dir) || inside(this.dir,this.root)) fail("Keep state outside the workspace.");
    const name = sha(JSON.stringify([this.origin,this.root,this.roomId])) + ".json";
    this.statePath = join(this.dir,name);
    this.state = await loadState(this.dir,name);
    const start = Date.now();
    const {body} = await this.request("sync/lease",{action:"acquire",clientKind:"cli",takeover});
    this.lease = body.syncLeaseId;
    this.until = start + (body.expiresAt-body.serverNow);
    this.state.expiresAt = body.roomExpiresAt;
    if (!Number.isSafeInteger(body.roomExpiresAt) || !["python","javascript"].includes(body.language)) fail("Invalid room metadata.");
    this.solution = "02-workspace/solution." + (body.language === "python" ? "py" : "js");
    this.paths = [this.solution,notes,...owned];
    await this.refresh();
    await directory(this.root);
    const empty = !(await readdir(this.root)).length;
    if (!empty && !this.state.initializing) {
      // Missing private state is recoverable only for a recognizable workspace.
      if (!(await this.read(this.solution)) || !(await this.read(notes)) ||
        (!this.state.base && (await this.read("01-problem/prompt.md"))?.hash !== this.files["01-problem/prompt.md"].hash))
        fail("Use an empty room directory or restore the original workspace files.");
    }
    if (empty) this.state = {expiresAt:body.roomExpiresAt,initializing:true};
    await this.save();
    if (this.state.initializing) {
      for (const path of this.paths) {
        if (await this.read(path)) continue;
        const target = this.files[path];
        await this.replace(path,target.text,null);
        await this.confirm(path,target);
      }
      delete this.state.initializing;
      await this.save();
    }
  }

  async save() {
    this.check();
    await directory(this.dir);
    await atomic(this.statePath,JSON.stringify(this.state),async () => {
      await directory(this.dir);
      await regular(this.statePath);
      this.check();
    });
  }

  async refresh() {
    const now = Date.now();
    const headers = {"x-sync-lease-id":this.lease};
    if (this.etag) {
      headers["If-None-Match"] = this.etag;
      headers["x-sync-hashes"] = [...owned,notes].map(p => this.files[p].hash).join(",");
    }
    const {res,body} = await this.request("icm",null,headers);
    this.until = now + Number(res.headers.get("x-lease-ttl"));
    this.check();
    if (!body) return;
    const next = {[this.solution]:body.solution};
    if (!Number.isSafeInteger(body.solution.revision) || typeof body.frozen !== "boolean") fail("Invalid manifest.");
    for (const path of [...owned,notes]) {
      const hash = body.hashes[path];
      const cached = this.files && [...owned,notes].find(p => this.files[p].hash === hash);
      next[path] = {hash,text:body.files[path] ?? this.files?.[cached]?.text};
    }
    for (const path of this.paths) {
      const item = next[path];
      if (typeof item.text !== "string" || Buffer.byteLength(item.text)>65536 || sha(item.text)!==item.hash)
        fail("Invalid workspace content.");
    }
    this.files = next;
    this.frozen = body.frozen;
    this.etag = res.headers.get("etag");
  }

  async location(path) {
    // Never accept a path from the manifest, a conflict choice or stdin.
    if (!this.paths.includes(path) && !this.copies?.has(path)) fail("Invalid workspace path.");
    await directory(this.root);
    const full = join(this.root,path);
    if (!inside(this.root,full)) fail("Invalid workspace path.");
    if (dirname(full) !== this.root) await directory(dirname(full));
    return full;
  }

  async read(path) {
    const full = await this.location(path);
    try {
      const info = await regular(full);
      if (!info) return null;
      if (info.size > 65536) fail("Reduce the file to 64 KiB before reconnecting.");
      const bytes = await readFile(full);
      if (bytes.length > 65536) fail("File too large.");
      return {text:text.decode(bytes),hash:sha(bytes),time:info.mtimeMs};
    } catch (error) {
      if (error.code === "ENOENT") throw retry;
      throw error;
    }
  }

  async replace(path, value, expected) {
    const full = await this.location(path);
    const before = await this.read(path);
    if ((before?.hash ?? null) !== expected) throw retry;
    await atomic(full,value,async () => {
      await this.refresh();
      if (this.files[path] && this.files[path].text !== value) throw retry;
      if (path === this.solution && this.frozen && expected !== null) throw retry;
      if (((await this.read(path))?.hash ?? null) !== expected) throw retry;
      this.check();
    });
    const verified = await this.read(path);
    if (verified?.hash !== sha(value)) {
      if (before && [notes,this.solution].includes(path)) await this.copy(path,before.text,"original");
      fail("File changed during replacement. Check both drafts before reconnecting.");
    }
  }

  async copy(path, value, side) {
    const stamp = new Date().toISOString().replaceAll(":","-");
    const name = path.replace(/(\.\w+)$/, ".conflict-" + stamp + "-" + side + "-" + randomUUID().slice(0,6) + "$1");
    this.copies ??= new Set();
    this.copies.add(name);
    await this.replace(name,value,null);
    return name;
  }

  async confirm(path, target) {
    if (path !== notes && path !== this.solution) return;
    if ((await this.read(path))?.hash !== target.hash) throw retry;
    if (path === notes) {
      if (this.state.notesHash === target.hash) return;
      this.state.notesHash = target.hash;
    } else {
      if (this.state.base?.revision === target.revision && this.state.base.hash === target.hash) return;
      this.state.base = {revision:target.revision,hash:target.hash};
    }
    await this.save();
  }

  async upload(path, content, base, resolve=false) {
    const solution = path === this.solution;
    const {body} = await this.request(solution ? "sync/workspace" : "sync/debrief",{
      content,syncLeaseId:this.lease,baseHash:base.hash,
      ...(solution && {baseRevision:base.revision,resolve}),
    });
    await this.refresh();
    const target = this.files[path];
    if (target.hash !== (solution ? body.solution.hash : body.hash)) throw retry;
    return target;
  }

  async reconcile(path) {
    const disk = await this.read(path);
    const prev = this.previous.get(path);
    this.previous.set(path,disk);
    if (prev === undefined || prev?.time !== disk?.time || prev?.hash !== disk?.hash) return;
    const target = this.files[path];
    if (disk?.hash === target.hash) return this.confirm(path,target);
    if (owned.includes(path)) return this.replace(path,target.text,disk?.hash ?? null);
    if (!disk || (this.frozen && path === this.solution)) return;
    const base = path === notes ? {hash:this.state.notesHash} : this.state.base;
    if (!base?.hash || (path === notes && disk.hash !== base.hash && target.hash !== base.hash)) {
      this.conflict = {path,disk,target};
      return;
    }
    const result = path === notes && disk.hash === base.hash ? target : await this.upload(path,disk.text,base);
    if (result.hash !== disk.hash) await this.replace(path,result.text,disk.hash);
    await this.confirm(path,result);
  }

  async decide(conflict,choice) {
    const {path,disk,target} = conflict;
    const unchanged = async () => {
      await this.refresh();
      const latest = this.files[path];
      return !(this.frozen && path === this.solution) && latest.hash === target.hash &&
        latest.revision === target.revision && (await this.read(path))?.hash === disk.hash;
    };
    this.conflict = null;
    if (!await unchanged()) throw retry;
    if (!["local","server","manual"].includes(choice)) fail("Cancelled.");
    const value = choice === "local" ? disk.text : choice === "server" ? target.text :
      (await this.read(conflict.manual))?.text;
    if (value === undefined) fail("Manual merge file missing.");
    if (value !== disk.text) await this.copy(path,disk.text,"local");
    if (value !== target.text) await this.copy(path,target.text,"server");
    if (!await unchanged()) throw retry;
    const result = await this.upload(path,value,target,true);
    if (result.hash !== disk.hash) await this.replace(path,result.text,disk.hash);
    await this.confirm(path,result);
  }

  // A single loop owns all writes, including backups. Keep the lease alive
  // while awaiting a human decision, without refreshing the displayed drafts.
  async tick() {
    try {
      await this.refresh();
      if (this.conflict) {
        const c = this.conflict;
        if (this.frozen && c.path === this.solution) this.conflict = null;
        else if (c.choice === "prepare") {
          c.manual = await this.copy(c.path,c.disk.text,"manual");
          c.choice = null;
        } else if (c.choice) await this.decide(c,c.choice);
        return;
      }
      for (const path of this.paths) {
        try { await this.reconcile(path); }
        catch (error) {
          if (["base_unavailable","merge_conflict"].includes(error.message)) {
            await this.refresh();
            const disk = await this.read(path);
            if (disk) this.conflict = {path,disk,target:this.files[path]};
          } else if (error !== retry) throw error;
        }
        if (this.conflict) return;
      }
    } catch (error) {
      if (error !== retry && !["base_unavailable","merge_conflict","frozen"].includes(error.message)) throw error;
    }
  }

  async stop() {
    this.abort.abort();
    if (this.lease) {
      await this.request("sync/lease",{action:"release",clientKind:"cli",syncLeaseId:this.lease},{},true).catch(() => {});
      this.lease = null;
    }
    this.token = "";
    if (this.state?.expiresAt <= Date.now()) await unlink(this.statePath).catch(() => {});
  }
}

function showChanges(server,local) {
  const left = server.split("\n"), right = local.split("\n");
  for (let i=0; i<Math.max(left.length,right.length); i++) {
    if (left[i] === right[i]) continue;
    if (left[i] !== undefined) console.log("- server",i+1,JSON.stringify(left[i]));
    if (right[i] !== undefined) console.log("+ local ",i+1,JSON.stringify(right[i]));
  }
}

async function main() {
  const [roomId,...args] = process.argv.slice(2);
  if (!uuid.test(roomId) || args.length) fail("Usage: node sync.mjs <roomId>");
  const origin = process.env.BENCH_ORIGIN;
  if (!origin) fail("Set BENCH_ORIGIN to the exact HTTPS app origin.");
  const token = process.env.SYNC_TOKEN || await hiddenToken();
  delete process.env.SYNC_TOKEN;
  const sync = new Sync({origin,roomId,token});
  let prompt, stopped = false, asking = false;
  const stop = () => { stopped = true; sync.abort.abort(); prompt?.close(); };
  process.on("SIGINT",stop);
  process.on("SIGTERM",stop);
  function question(message) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) fail("Interactive confirmation required. Reconnect in a terminal.");
    if (!prompt) {
      prompt = createInterface({input:process.stdin,output:process.stdout});
      prompt.on("SIGINT",stop);
    }
    return prompt.question(message,{signal:sync.abort.signal});
  }
  try {
    try { await sync.start(); }
    catch (err) {
      if (err.message !== "lease_busy") throw err;
      if (await question("Stop the other writer and take over? Type YES: ") !== "YES") return;
      await sync.start(true);
    }
    console.log("Syncing arena-room-" + roomId + ". Ctrl+C disconnects and keeps your files.");
    let frozen;
    while (!stopped) {
      await sync.tick();
      if (sync.frozen && !frozen) console.log("Solution frozen. Agent notes still sync.");
      frozen = sync.frozen;
      const c = sync.conflict;
      if (c && !asking && !c.choice) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) fail("Conflict. Reconnect in a terminal to resolve.");
        asking = true;
        if (!c.manual) {
          console.log("Sync paused. Review",c.path);
          showChanges(c.target.text,c.disk.text);
        }
        const message = c.manual ? "Edit " + c.manual + " and type APPLY to merge: " :
          "Keep local (l), keep server (s), merge manually (m) or quit (q)? ";
        question(message).then(answer => {
          if (c !== sync.conflict) return;
          if (c.manual) c.choice = answer === "APPLY" ? "manual" : null;
          else if (answer === "q") stop();
          else c.choice = new Map([["l","local"],["s","server"],["m","prepare"]]).get(answer);
        }).catch(stop).finally(() => { asking = false; });
      }
      await delay(1500,undefined,{signal:sync.abort.signal});
    }
  } catch (error) {
    if (!stopped) throw error;
  } finally {
    prompt?.close();
    await sync.stop();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    // Do not dump request objects, filesystem contents or provider exceptions.
    const message = error.message;
    const safe = error.constructor === Error && !error.code && message?.length < 130;
    console.error(safe ? message : "Sync stopped. Check the HTTPS origin, connection, permissions and workspace files.");
    process.exitCode = 1;
  });
}
