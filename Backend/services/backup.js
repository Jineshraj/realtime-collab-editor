// Run on the app host only. Mount TMPDIR on tmpfs or encrypted scratch space.
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, open, readdir, rm, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const day = 86400000;
const prefix = Buffer.from("BENCH01");
const headerSize = prefix.length+12;
const tagSize = 16;
const keyFor = key => {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error("Expected a 32-byte backup key");
  return key;
};

export async function prune(dir,now=Date.now()) {
  for (const name of await readdir(dir)) {
    const stamp = /^arena-(\d{13})-[a-f0-9-]{36}\.enc$/.exec(name);
    if (stamp && Number(stamp[1]) <= now-day) await unlink(join(dir,name));
  }
}

async function publish(temp,target) {
  const file = await open(temp,"r+");
  try { await file.sync(); } finally { await file.close(); }
  await link(temp,target); // Atomic, never replace an existing file.
}

export async function backup(database,dir,key,now=Date.now()) {
  keyFor(key);
  await mkdir(dir,{recursive:true,mode:0o700});
  const file = join(dir,"arena-"+now+"-"+randomUUID()+".enc");
  const scratch = await mkdtemp(join(tmpdir(),"bench-snapshot-"));
  const snapshot = join(scratch,"live.sqlite");
  try {
    const db = new DatabaseSync(database,{readOnly:true});
    try {
      db.exec("PRAGMA busy_timeout=5000");
      db.prepare("VACUUM INTO ?").run(snapshot);
    } finally { db.close(); }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm",key,iv);
    const header = Buffer.concat([prefix,iv]);
    cipher.setAAD(header);
    const out = createWriteStream(file+".partial",{flags:"wx",mode:0o600});
    out.write(header);
    await pipeline(createReadStream(snapshot),cipher,out);
    const handle = await open(file+".partial","a");
    try { await handle.writeFile(cipher.getAuthTag()); } finally { await handle.close(); }
    await publish(file+".partial",file);
    await prune(dir,now);
    return file;
  } finally {
    await rm(scratch,{recursive:true,force:true});
    await rm(file+".partial",{force:true});
  }
}

export async function restore(archive,target,key,now=Date.now()) {
  keyFor(key);
  if (["","-shm","-wal","-journal"].some(s => existsSync(target+s))) throw Error("Restore to a fresh path");
  const scratch = await mkdtemp(join(dirname(target),".restore-"));
  const temp = join(scratch,"arena.sqlite");
  try {
    const handle = await open(archive,"r");
    try {
      const {size} = await handle.stat();
      const header = Buffer.alloc(headerSize), tag = Buffer.alloc(tagSize);
      if (size <= headerSize+tagSize) throw Error("Invalid backup");
      await handle.read(header,0,headerSize,0);
      if (!header.subarray(0,prefix.length).equals(prefix)) throw Error("Unknown backup format");
      await handle.read(tag,0,tagSize,size-tagSize);
      const decipher = createDecipheriv("aes-256-gcm",key,header.subarray(prefix.length));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      await pipeline(handle.createReadStream({start:headerSize,end:size-tagSize-1,autoClose:false}),
        decipher,createWriteStream(temp,{flags:"wx",mode:0o600}));
    } finally { await handle.close(); }
    // Do not migrate on restore. The chosen compatible image owns migrations.
    const db = new DatabaseSync(temp);
    try {
      if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get()) throw Error("Invalid database");
      db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE");
      db.prepare("DELETE FROM rooms WHERE expiresAt<=?").run(now);
      db.prepare("DELETE FROM usage WHERE at<=?").run(now-2*day);
      db.exec("DELETE FROM sync_leases; COMMIT");
    } finally { db.close(); }
    await publish(temp,target);
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action,archive,target] = process.argv.slice(2);
  const dir = process.env.BACKUP_DIR;
  if (action === "prune") await prune(dir);
  else {
    const key = readFileSync(process.env.BACKUP_KEY_FILE);
    if (action === "save") console.log(await backup(process.env.ARENA_DB,dir,key));
    else if (action === "restore" && archive && target) await restore(archive,target,key);
    else throw Error("Use save, prune or restore <archive> <fresh database>");
  }
}
