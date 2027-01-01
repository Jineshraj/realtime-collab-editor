import { useEffect, useMemo, useRef, useState } from "react";
import diff from "fast-diff";
import { FolderSession } from "./folderSession";
import { forgetFolder, loadFolder } from "./folderStorage";
import { request } from "./api";
import "./FolderSync.css";

const available = location.protocol === "https:" && typeof window.showDirectoryPicker === "function"
  && "indexedDB" in window && !!crypto.subtle && typeof FileSystemFileHandle !== "undefined"
  && "createWritable" in FileSystemFileHandle.prototype;
const messages = {
  lease_busy:"Another client is syncing this room.",
  lease_lost:"Lease lost. File writes have stopped.",
  offline:"Connection lost. Reconnect when the room is online.",
  unauthorized:"Access expired. Resume the room to reconnect.",
  frozen:"Solution locked. Reconnect to sync notes.",
  state_limit:"The editor history is full. Your local draft is unchanged.",
};

function Conflict({ conflict, resolve }) {
  const {path, local, server, reason} = conflict;
  const [manual, edit] = useState(null);
  const [pending, setPending] = useState(false);
  async function choose(choice) {
    setPending(true);
    try { await resolve(choice, manual); }
    finally { setPending(false); }
  }
  // Large unrelated files can make character-level diffs very expensive.
  const changes = useMemo(() => local.length + server.text.length < 16000 ? diff(server.text,local) :
    [[-1,server.text],[1,local]], [local,server.text]);
  return <section className="conflict-box">
    <strong className="mono">{path}</strong>
    <p role="alert">{reason === "changed" ? "Copies changed. Review again." :
      reason === "base_unavailable" ? "No verified common revision." : "Edits overlap."} Sync paused.</p>
    <p>Server · rev {server.revision ?? "notes"}</p>
    <pre className="file-viewer">{changes.map(([op,text],i) =>
      op === -1 ? <del key={i}>{text}</del> : op === 0 && text)}</pre>
    <p>Local · Replaced drafts are backed up here.</p>
    <pre className="file-viewer">{changes.map(([op,text],i) =>
      op === 1 ? <ins key={i}>{text}</ins> : op === 0 && text)}</pre>
    {manual !== null && <textarea className="file-viewer-edit" aria-label="Merged draft" value={manual}
      onChange={e => edit(e.target.value)}/>}
    <fieldset disabled={pending} className="sync-actions">
      <button className="btn-surface" onClick={() => choose("local")}>Keep local</button>
      <button className="btn-surface" onClick={() => choose("server")}>Keep server</button>
      {manual === null ? <button className="btn-surface" onClick={() => edit(local)}>Merge manually</button> :
        <button className="btn-accent" onClick={() => choose("manual")}>Apply merge</button>}
    </fieldset>
  </section>;
}

function CommandLine({ room }) {
  const [token, setToken] = useState("");
  const [shell, setShell] = useState("powershell");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) return;
    const timeout = setTimeout(() => setToken(""),30000);
    return () => clearTimeout(timeout);
  },[token]);
  async function copy() {
    setBusy(true);
    setToken("");
    setMessage("");
    try {
      const {syncToken} = await request("rooms/" + room.roomId + "/sync/token",room,{});
      try {
        await navigator.clipboard.writeText(syncToken);
        setMessage("Copied. Paste into the hidden prompt, then clear your clipboard.");
      } catch {
        setToken(syncToken);
        setMessage("Clipboard blocked. Select the masked token and copy it within 30 seconds.");
      }
    } catch (err) { setMessage(err.message); }
    finally { setBusy(false); }
  }
  return <details className="cli-sync" open={!available}>
    <summary>Sync from the command line</summary>
    {location.protocol !== "https:" ? <p>Open Bench over HTTPS to enable the CLI.</p> : <>
      <p><a href="/cli/sync.mjs" download="sync.mjs">Download sync.mjs</a> and run it with Node 22.15+ in a private parent folder.</p>
      <label>Shell
        <select className="provider-select" value={shell} onChange={e => setShell(e.target.value)}>
          <option value="powershell">PowerShell</option><option value="posix">Bash / zsh</option>
        </select>
      </label>
      <pre className="settings-command">{(shell === "powershell" ? "$env:" : "export ") +
        'BENCH_ORIGIN="' + location.origin + '"\nnode sync.mjs ' + room.roomId}</pre>
      <p>Disconnect other writers first. Anyone with the token can read and edit this room’s files.
        Ctrl+C stops sync and leaves local files intact.</p>
      <button className="btn-surface" disabled={busy} onClick={copy}>Copy sync token</button>
      {message && <p role="status">{message}</p>}
      {token && <input readOnly type="password" autoComplete="off" aria-label="Sync token" value={token} onFocus={e => e.target.select()}/>}
    </>}
  </details>;
}

export function FolderSync({ room, visible, connected, run, onMode, locked, graded }) {
  const [view, setView] = useState({mode:"disconnected"});
  const [record, remember] = useState(null);
  const [ready, setReady] = useState(false);
  const [auto, setAuto] = useState(false);
  const [path, select] = useState("AGENTS.md");
  const session = useRef(null);
  const runner = useRef();
  const timeout = useRef();
  const online = useRef(false);
  const {roomId,expiresAt} = room;
  const {mode,files,conflict,error} = view;
  const active = mode === "connected" || mode === "conflict";
  const busy = mode === "connecting";
  const takeover = error === "lease_busy";

  useEffect(() => { runner.current = auto && !locked ? run : null; },[run,auto,locked]);
  useEffect(() => { onMode(mode); },[mode,onMode]);
  useEffect(() => {
    if (!available) return;
    let live = true;
    loadFolder(roomId).then(saved => {
      if (live) { remember(saved); setReady(true); }
    }).catch(() => { if (live) setView({mode:"paused",error:"Enable browser storage for folder sync."}); });
    const pause = () => session.current?.stop("offline");
    const expiry = setTimeout(() => {
      session.current?.stop("Room expired.");
      setReady(false);
      forgetFolder(roomId).catch(() => {});
    },Math.max(0,expiresAt-Date.now()));
    window.addEventListener("offline",pause);
    window.addEventListener("pagehide",pause);
    return () => {
      live = false;
      clearTimeout(expiry);
      clearTimeout(timeout.current);
      window.removeEventListener("offline",pause);
      window.removeEventListener("pagehide",pause);
      session.current?.stop();
      session.current = null;
    };
  },[roomId,expiresAt]);
  useEffect(() => {
    online.current = connected;
    if (!connected) session.current?.stop("offline");
    return () => { online.current = false; };
  },[connected]);

  function schedule(revision) {
    clearTimeout(timeout.current);
    const source = session.current;
    if (runner.current) timeout.current = setTimeout(() => {
      if (!source.closed && !source.conflict && !source.frozen && Date.now() < source.until)
        runner.current?.("sample",revision);
    },1500);
  }

  async function connect() {
    if (takeover && !window.confirm("Stop the other client and take over folder sync?")) return;
    setView({mode:"connecting"});
    let client;
    try {
      const candidate = record || {handle:await window.showDirectoryPicker({mode:"readwrite"}),expiresAt};
      if (record && await candidate.handle.requestPermission({mode:"readwrite"}) !== "granted")
        throw Error("Read and write permission is required.");
      if (!navigator.onLine || !online.current) throw Error("offline");
      client = new FolderSession(room,candidate,setView,schedule);
      session.current = client;
      await client.connect(!record || !!record.fresh,takeover);
      if (!client.closed) remember(candidate);
    } catch (err) {
      if (client?.closed) return;
      if (client) {
        client.stop(err.message || "Setup interrupted. Check the folder before reconnecting.");
        if (err.message === "lease_busy" && !record) remember({...client.record,fresh:true});
        else if (client.saved) remember(client.record);
      } else setView(err.name === "AbortError" ? {mode:"disconnected"} : {mode:"paused",error:err.message});
    }
  }

  async function forget() {
    try {
      await forgetFolder(roomId);
      remember(null);
      setView({mode:"disconnected"});
    } catch { setView({mode:"paused",error:"Could not remove this folder from browser storage."}); }
  }

  return <div className={visible ? "partner-scroll sync-body" : "hidden"}>
    {!available ? <p>Browser sync needs HTTPS and a Chromium browser with local file access.</p> : <>
      <div className="mono sync-label" role="status">{active ?
        (conflict ? "Conflict" : "Syncing") + " · rev " + view.revision :
        busy ? "Connecting…" : record ? "Folder saved" : "No folder connected"}</div>
      {record && <strong className="mono">{record.handle.name}</strong>}
      {error && <p className="error" role="alert">{messages[error] || error}</p>}
      {!record && !busy && <p>Choose an empty subfolder. Open your coding agent there once sync starts.
        Disconnect stops sync and leaves your files and backups on disk.</p>}
      <div className="sync-actions">
        {active ? <button className="btn-surface" onClick={() => session.current.stop()}>Disconnect</button> :
          <button className="btn-accent" disabled={!ready || !connected || busy} onClick={connect}>
            {takeover ? "Take over sync" : record ? "Reconnect Folder" : "Sync to Local Folder"}</button>}
        {!active && !busy && record && <button className="btn-quiet" onClick={forget}>Forget folder</button>}
      </div>
      {record && !active && !busy && <p>Forgetting removes the saved link and revision. Files stay on disk.</p>}
      {locked || view.frozen ? <p>Solution locked. Notes can still sync until room expiry.
        {view.frozenDraft && " Your different local solution was left untouched."}</p> :
        <label><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)}/> Auto-run sample tests on agent edit</label>}
      {conflict && (conflict.path === "04-debrief/debrief.md" && !graded ?
        <p role="alert">Notes conflict. Sync paused. Review both drafts here after grading.</p> :
        <Conflict key={JSON.stringify(conflict)} conflict={conflict}
          resolve={(choice,text) => session.current.tick(choice,text)}/>)}
      {files && <>
        <p>Edit the solution and debrief only. Other files are restored automatically. Use UTF-8 up to 64 KiB each.</p>
        <div className="file-tree">{Object.keys(files).map(name =>
          <button key={name} aria-pressed={path === name} onClick={() => select(name)}>{name}</button>)}</div>
        {path === "04-debrief/debrief.md" ? <p>View agent notes in the debrief after grading.</p> :
          <pre className="file-viewer">{files[path]}</pre>}
      </>}
    </>}
    {visible && !busy && !active && <CommandLine room={room}/>}
  </div>;
}
