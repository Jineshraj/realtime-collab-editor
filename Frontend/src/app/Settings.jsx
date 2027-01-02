import { useEffect, useRef, useState } from "react";

import { storage, savedKey, providers } from "./keyStorage";
import { localModels } from "./directOllama";
const secure = location.protocol === "https:";

export function Dialog({ title, children, close, wide = false }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog className={wide ? "feedback-dialog wide" : "feedback-dialog"}
    ref={ref} onCancel={close} aria-label={title}>
    <div className="dialog-head">
      <h2>{title}</h2>
      <button className="btn-quiet" aria-label="Close" onClick={close}>✕</button>
    </div>
    {children}
  </dialog>;
}

export function Settings({ current, close, save }) {
  const [provider, choose] = useState(current.provider);
  const [key, setKey] = useState(current.apiKey);
  const [persist, setPersist] = useState(() => !!key && savedKey(provider) === key);
  const [error, setError] = useState("");
  const [models, setModels] = useState(current.model ? [current.model] : []);
  const [model, select] = useState(current.model || "");
  const [busy, setBusy] = useState(false);
  const local = provider === "ollama";
  const optional = provider === "openai";
  function change(next) {
    const value = next === current.provider ? current.apiKey : savedKey(next);
    choose(next);
    setKey(value);
    setPersist(!!value && savedKey(next) === value);
    setError("");
  }
  async function connect() {
    setBusy(true);
    setError("");
    try {
      const names = await localModels();
      setModels(names);
      select(names[0]);
    } catch (err) {
      setModels([]);
      select("");
      setError(err.message);
    } finally { setBusy(false); }
  }
  function apply(forget = false) {
    const apiKey = local || forget ? "" : key.trim();
    if (apiKey && !/^[a-zA-Z0-9_.-]{10,512}$/.test(apiKey)) return setError("Check the key format.");
    try {
      if (secure && !local) {
        if (persist && apiKey) {
          localStorage.setItem(storage(provider),apiKey);
          localStorage.setItem("bench.provider",provider);
        } else {
          localStorage.removeItem(storage(provider));
          localStorage.removeItem("bench.provider");
        }
      }
    } catch {
      if (persist || savedKey(provider) || forget) return setError("Browser storage is unavailable. Check site permissions.");
    }
    save({provider:forget ? "openai" : provider,apiKey,model:local ? model : undefined,localOnly:current.localOnly});
    close();
  }
  return <Dialog title="AI & storage settings" close={close}>
    <div className="dialog-body">
      <label className="key-field">Provider
        <select className="provider-select" value={provider} disabled={busy} onChange={e => change(e.target.value)}>
          {Object.entries(providers).filter(([id]) => !current.localOnly || id === "ollama").map(([id,name]) => <option key={id} value={id}>{name}
            {id === "openai" ? " · hosted or personal key" : id === "ollama" ? " · direct browser" : " · personal key"}</option>)}
        </select>
      </label>
      {local ? <>
        {current.localOnly && <p className="demo-note">Cloud AI is disabled on this server. You can complete a round without a model.</p>}
        <p className="demo-note">Connect to localhost:11434 to list installed models. Only an explicit feedback request sends code.</p>
        <button className="btn-surface" disabled={busy} onClick={connect}>{busy ? "Connecting…" : "Connect to Ollama"}</button>
        {!!models.length && <label className="key-field">Local model
          <select className="provider-select" value={model} onChange={e => select(e.target.value)}>
            {models.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>}
        <p className="demo-note">Allow this origin in Ollama and grant local network access if prompted.</p>
        <code className="settings-command">OLLAMA_ORIGINS="{location.origin}" ollama serve</code>
      </> : <>
        <p className="demo-note">{optional && "Leave the key blank for hosted calls when available. "}
          Using a personal key charges your {providers[provider]} account.</p>
        <label className="key-field">Personal API key
          <input type="password" key={provider} disabled={!secure} autoComplete="off" spellCheck={false} value={key}
            placeholder={secure ? optional ? "Optional" : "Required" : "HTTPS required"} onChange={e => setKey(e.target.value)}/>
        </label>
        {secure ? <>
          <p className="demo-note">Keys stay in tab memory by default. Bench sends a key to the server only when you request feedback from its provider.</p>
          <label><input type="checkbox" disabled={!key} checked={persist} onChange={e => setPersist(e.target.checked)}/> Remember this key on this browser</label>
          <p className="demo-note">Saving puts the key in local storage. Scripts on this site or anyone with this browser profile could read it. Avoid shared devices.</p>
        </> : <p className="demo-note">Open Bench over HTTPS to use a personal key.</p>}
      </>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
    <div className="dialog-foot">
      {!local && <button className="btn-danger" disabled={!key && !savedKey(provider)} onClick={() => apply(true)}>Forget key</button>}
      <button className="btn-surface" onClick={close}>Cancel</button>
      <button className="btn-accent" disabled={busy || (local ? !model : !optional && !key.trim())} onClick={() => apply()}>Save</button>
    </div>
  </Dialog>;
}
