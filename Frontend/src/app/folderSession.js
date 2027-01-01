import { saveFolder } from "./folderStorage.js";

const notes = "04-debrief/debrief.md";
const maxSize = 65536;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal:true, ignoreBOM:true });
const pollMs = 750;
const retry = Symbol("file changed");
const stopped = Symbol("stopped");

export async function hashText(text) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,"0")).join("");
}

export async function requireEmpty(handle) {
  for await (const name of handle.keys()) {
    if (name) throw Error("Choose an empty subfolder. No files were changed.");
  }
}

// All paths are chosen by Bench. A manifest cannot introduce arbitrary files.
async function file(root, path, create = false) {
  const parts = path.split("/");
  let parent = root;
  if (parts.length > 1) parent = await root.getDirectoryHandle(parts[0], {create});
  return parent.getFileHandle(parts.at(-1), {create});
}

async function read(root, path) {
  try {
    const source = await (await file(root, path)).getFile();
    if (source.size > maxSize) throw Error(path + " is over 64 KiB. Reduce it before reconnecting.");
    const text = decoder.decode(await source.arrayBuffer());
    return { text, hash:await hashText(text), time:source.lastModified };
  } catch (error) {
    if (error.name === "NotFoundError") return null;
    if (error.name === "NotReadableError") throw retry;
    throw error;
  }
}

export class FolderSession {
  constructor(room, record, notify, onMerge) {
    this.room = room;
    this.record = record;
    this.root = record.handle;
    this.notify = notify;
    this.onMerge = onMerge;
    this.path = "02-workspace/solution." + (room.language === "python" ? "py" : "js");
    this.paths = ["AGENTS.md","CLAUDE.md","GEMINI.md","01-problem/prompt.md",
      "01-problem/sample-cases.json",this.path,"03-evaluation/latest-run.md",notes];
    this.previous = new Map();
    this.files = {};
    this.hashes = {};
    this.changedAt = {};
    this.running = false;
    this.closed = false;
    this.abort = new AbortController();
  }

  state(mode, extra = {}) {
    if (!this.closed) this.notify({mode, files:this.files, revision:this.remote?.revision,
      frozen:this.frozen, conflict:this.conflict, ...extra});
  }

  check() {
    if (this.closed) throw stopped;
    if (this.lease && !(Date.now() < this.until)) throw Error("lease_lost");
  }

  async call(route, data, headers = {}) {
    this.check();
    const response = await fetch("/api/rooms/" + this.room.roomId + "/" + route, {
      method:data ? "POST" : "GET", redirect:"error", cache:"no-store",
      signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(10000)]),
      headers:{ Authorization:"Bearer " + (this.token ?? this.room.roomToken),
        ...(data && {"Content-Type":"application/json"}), ...headers },
      body:data && JSON.stringify(data),
    });
    this.check();
    const body = [204,304].includes(response.status) ? null : await response.json();
    if (!response.ok && response.status !== 304) {
      throw Object.assign(Error(body?.error || "Request failed"), { solution:body?.solution });
    }
    return {response,body};
  }

  async connect(fresh, takeover = false) {
    if (fresh) await requireEmpty(this.root);
    const start = Date.now();
    const {body} = await this.call("sync/lease",{action:"acquire",clientKind:"browser",takeover});
    this.lease = body.syncLeaseId;
    this.token = body.syncToken;
    this.until = start + body.expiresAt - body.serverNow;
    await this.refresh();
    if (fresh) {
      await requireEmpty(this.root);
      delete this.record.fresh;
      this.record.pending = [...this.paths];
      await saveFolder(this.room.roomId,this.record);
      this.saved = true;
    }
    while (this.record.pending?.length) {
      const path = this.record.pending[0];
      if (!await read(this.root,path)) {
        const target = this.target(path);
        const confirmed = await this.write(path,target.text,null);
        await this.confirm(path,target,confirmed);
      }
      this.record.pending.shift();
      await saveFolder(this.room.roomId,this.record);
    }
    this.check();
    this.state("connected");
    this.timer = setInterval(() => this.tick(),pollMs);
    await this.tick();
  }

  async refresh() {
    const started = Date.now();
    const headers = {"x-sync-lease-id":this.lease};
    if (this.etag) {
      headers["If-None-Match"] = this.etag;
      headers["x-sync-hashes"] = Object.values(this.hashes).join(",");
    }
    const {body,response} = await this.call("icm",null,headers);
    this.until = started + Number(response.headers.get("X-Lease-Ttl"));
    this.check();
    if (!body) return;
    this.etag = response.headers.get("ETag");
    this.frozen = body.frozen;
    this.remote = body.solution;
    const files = {};
    for (const path of this.paths) {
      const expected = path === this.path ? body.solution.hash : body.hashes[path];
      const cached = Object.keys(this.hashes).find(key => this.hashes[key] === expected);
      const text = path === this.path ? body.solution.text : body.files[path] ?? this.files[cached];
      if (typeof text !== "string" || await hashText(text) !== expected) throw Error("Workspace integrity check failed.");
      files[path] = text;
      if (text !== this.files[path]) this.changedAt[path] = Date.now();
    }
    this.files = files;
    this.hashes = body.hashes;
  }

  target(path) {
    return path === this.path ? this.remote : {text:this.files[path],hash:this.hashes[path]};
  }

  async confirm(path, remote, disk) {
    this.check();
    if (disk?.hash !== remote.hash) throw retry;
    if (path === this.path) {
      if (this.record.base?.revision === remote.revision && this.record.base.hash === disk.hash) return;
      this.record.base = {revision:remote.revision,hash:disk.hash};
    } else if (path === notes) {
      if (this.record.notesHash === disk.hash) return;
      this.record.notesHash = disk.hash;
    } else return;
    await saveFolder(this.room.roomId,this.record);
  }

  async write(path, text, expected) {
    // Revalidate on the network after pauses. Stage changes before committing
    // and check the original twice to catch editor saves and atomic renames.
    await this.refresh();
    if (path === this.path && this.frozen && expected !== null) throw retry;
    if (this.paths.includes(path) && this.target(path).text !== text) throw retry;
    const initial = await read(this.root,path);
    if ((initial?.hash ?? null) !== expected) throw retry;
    this.check();
    const handle = await file(this.root,path,true);
    const writer = await handle.createWritable();
    try {
      await writer.write(text);
      await this.refresh();
      if (path === this.path && this.frozen && initial) throw retry;
      if (this.paths.includes(path) && this.target(path).text !== text) throw retry;
      const latest = await read(this.root,path);
      if (!latest || (initial ? latest.hash !== expected : latest.text !== "")) throw retry;
      this.check();
      await writer.close();
    } catch (err) {
      await writer.abort().catch(() => {});
      throw err;
    }
    const verified = await read(this.root,path);
    if (!verified || verified.text !== text) {
      if (initial && (path === this.path || path === notes)) await this.backup(path,initial.text,"original");
      throw Error("File changed during a write. Sync stopped. Review both copies before reconnecting.");
    }
    return verified;
  }

  async backup(path, text, side) {
    const stamp = new Date().toISOString().replaceAll(":","-");
    const name = path.replace(/(\.\w+)$/,`.conflict-${stamp}-${side}-${crypto.randomUUID().slice(0,6)}$1`);
    await this.write(name,text,null);
  }

  async stable(path) {
    // Hash every tick, including on filesystems with coarse modification times.
    const disk = await read(this.root,path);
    const prior = this.previous.get(path);
    this.previous.set(path,disk);
    if (prior === undefined || prior?.time !== disk?.time || prior?.hash !== disk?.hash) throw retry;
    return disk;
  }

  pause(path, disk, reason) {
    this.conflict = {path, local:disk.text, server:this.target(path), reason};
    this.state("conflict");
  }

  async upload(path, text, base, resolve = false) {
    const workspace = path === this.path;
    const {body} = await this.call(workspace ? "sync/workspace" : "sync/debrief", {
      syncLeaseId:this.lease, content:text, baseHash:base.hash,
      ...(workspace && {baseRevision:base.revision, resolve}),
    });
    await this.refresh();
    if (body.changed && this.remote.revision === body.solution.revision) this.onMerge(body.solution.revision);
    return workspace ? body.solution : { hash:body.hash,text };
  }

  async reconcile(path, disk) {
    const remote = this.target(path);
    const base = path === this.path ? this.record.base :
      (this.record.notesHash && {hash:this.record.notesHash});
    if (!disk) throw retry; // A rename may leave the target briefly absent.
    if (disk.hash === remote.hash) return this.confirm(path,remote,disk);
    if (path === this.path && this.frozen) {
      this.frozenDraft = true;
      return;
    }
    if (!base?.hash) return this.pause(path,disk,"base_unavailable");
    const edited = disk.hash !== base.hash;
    if (!edited && Date.now() - this.changedAt[path] < 1000) return;
    if (path === notes && edited && remote.hash !== base.hash) return this.pause(path,disk,"merge_conflict");
    let result = remote;
    if (edited || path === this.path) {
      try {
        // Even a pull checks that the recorded workspace base still exists.
        result = await this.upload(path,disk.text,base);
      } catch (error) {
        if (!["merge_conflict","base_unavailable"].includes(error.message)) throw error;
        await this.refresh();
        return this.pause(path,disk,error.message);
      }
    }
    const actual = disk.hash === result.hash ? await read(this.root,path) :
      await this.write(path,result.text,disk.hash);
    await this.confirm(path,result,actual);
  }

  async cycle() {
    await this.refresh();
    if (this.conflict) {
      if (this.frozen && this.conflict.path === this.path) this.conflict = null;
      else return;
    }
    this.frozenDraft = false;
    for (const path of [this.path,notes,...this.paths.filter(p => p !== this.path && p !== notes)]) {
      try {
        const disk = await this.stable(path);
        if (path === this.path || path === notes) {
          await this.reconcile(path,disk);
          if (this.conflict) return;
        } else if (disk?.hash !== this.hashes[path] && Date.now() - this.changedAt[path] >= 1000) {
          await this.write(path,this.files[path],disk?.hash ?? null);
        }
      } catch (error) {
        if (error !== retry) throw error;
      }
    }
    this.state("connected",{frozenDraft:this.frozenDraft});
  }

  async resolve(choice, manual) {
    const {path,local,server} = this.conflict;
    const text = choice === "local" ? local : choice === "server" ? server.text : manual;
    if (encoder.encode(text).length > maxSize) throw Error("Resolution exceeds 64 KiB.");
    await this.refresh();
    const disk = await read(this.root,path);
    if (!disk) throw retry;
    const changed = () => this.target(path).revision !== server.revision || this.target(path).hash !== server.hash;
    if (disk.text !== local || changed()) return this.pause(path,disk,"changed");
    // Save the losing side, or both originals when the user edits manually.
    if (text !== local) await this.backup(path,local,"local");
    if (text !== server.text) await this.backup(path,server.text,"server");
    const latest = await read(this.root,path);
    if (!latest) throw retry;
    if (latest.text !== local || changed()) return this.pause(path,latest,"changed");
    try {
      const result = await this.upload(path,text,server,true);
      const verified = result.hash === disk.hash ? await read(this.root,path) :
        await this.write(path,result.text,disk.hash);
      await this.confirm(path,result,verified);
      this.conflict = null;
      this.state("connected");
    } catch (error) {
      if (!["merge_conflict","base_unavailable"].includes(error.message)) throw error;
      await this.refresh();
      this.pause(path,latest,"changed");
    }
  }

  async tick(choice, manual) {
    if (this.closed) return;
    if (this.running) {
      if (choice) this.queued = {choice, manual};
      return;
    }
    this.running = true;
    try {
      if (choice && this.conflict) await this.resolve(choice,manual);
      else await this.cycle();
    } catch (error) {
      if (error !== stopped && error !== retry) this.stop(error.message);
    } finally {
      this.running = false;
      if (this.queued) {
        const next = this.queued;
        this.queued = null;
        await this.tick(next.choice,next.manual);
      }
    }
  }

  stop(error) {
    if (this.closed) return;
    clearInterval(this.timer);
    this.closed = true;
    this.abort.abort();
    if (this.lease) {
      fetch("/api/rooms/" + this.room.roomId + "/sync/lease", {
        method:"POST",keepalive:true,redirect:"error",
        headers:{"Content-Type":"application/json",Authorization:"Bearer " + this.token},
        body:JSON.stringify({ action:"release",clientKind:"browser",syncLeaseId:this.lease }),
      }).catch(() => {});
    }
    this.notify({mode:error ? "paused" : "disconnected",error});
  }
}
