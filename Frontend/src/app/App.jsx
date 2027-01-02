import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { languageName, modeName, request } from "./api";
import { Settings } from "./Settings";
import { initialSettings, providers } from "./keyStorage";
import { expireFolders } from "./folderStorage";
import "./App.css";
import "./Feedback.css";

const Arena = lazy(() => import("./Arena"));
const historyKey = "bench.rounds.v1";

function useSettings() {
  const [current, save] = useState(null);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    let active = true;
    request("config").catch(() => null).then(config => {
      if (active) save(config?.localAIOnly === false ? initialSettings() :
        {provider:"ollama",apiKey:"",localOnly:true});
    });
    return () => { active = false; };
  }, []);
  const local = !current || current.provider === "ollama";
  return { ...current,local,name:providers[current?.provider ?? "ollama"],personal:local ? !!current?.model : !!current.apiKey,
    opened, open: () => setOpened(true),
    dialog: opened && current && <Settings current={current} save={save} close={() => setOpened(false)}/> };
}

function readHistory() {
  try { return JSON.parse(localStorage.getItem(historyKey) || "[]").slice(0, 20); }
  catch { return []; }
}

function Choice({ label, values, value, change, name }) {
  return <div className="config-row">
    <span className="config-label">{label}</span>
    <div className="inline-toggle" role="group" aria-label={label}>
      {values.map(v => <button key={v} className={v === value ? "active" : ""}
        aria-pressed={v === value} onClick={() => change(v)}>{name(v)}</button>)}
    </div>
  </div>;
}

export default function App() {
  const settings = useSettings();
  const [problems, setProblems] = useState([]);
  const [selected, select] = useState(null);
  const [filter, setFilter] = useState("all");
  const [language, setLanguage] = useState("javascript");
  const [minutes, setMinutes] = useState(45);
  const [paper, setPaper] = useState(false);
  const [history, setHistory] = useState(readHistory);
  const [showHistory, show] = useState(false);
  const [room, setRoom] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    expireFolders().catch(() => {}); // Private browsing may disable storage.
    request("problems").then(setProblems).catch(() => setError("Could not load rounds. Check the server and reload."));
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = paper ? "paper" : "studio";
  }, [paper]);
  useEffect(() => {
    try { localStorage.setItem(historyKey, JSON.stringify(history)); } catch { /* session only */ }
  }, [history]);

  const remember = useCallback(({ roomId, problem, expiresAt, language, submission }) => {
    const results = submission?.results;
    const score = results ? results.filter(t => t.passed).length + "/" + results.length : null;
    const entry = { roomId, title: problem.title, mode: problem.roundType, expiresAt, language, score };
    setHistory(prev => [entry, ...prev.filter(h => h.roomId !== roomId)].slice(0, 20));
  }, []);
  async function enter(id) {
    setBusy(true);
    setError("");
    try {
      const session = id ? await request("rooms/" + id + "/renew", null, {}) :
        await request("rooms", null, { problemId: problem.id, language, minutes });
      remember(session);
      setRoom(session);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const theme = <button className="btn-surface" onClick={() => setPaper(!paper)}>{paper ? "Studio" : "Paper"}</button>;
  if (room) return <Suspense fallback={<p className="lobby-index">Opening editor…</p>}>
    <Arena key={room.roomId} room={room} paper={paper} theme={theme} remember={remember} settings={settings}
      leave={() => { setRoom(null); show(true); }} />
    {settings.dialog}
  </Suspense>;
  const visible = mode => problems.filter(p => mode === "all" || p.roundType === mode);
  const problem = visible(filter).find(p => p.id === selected) || visible(filter)[0];
  return <div id="lobby-view">
    <header className="lobby-header">
      <div className="header-left">
        <span className="wordmark">Bench</span><span className="demo-badge">Internal arena</span>
        <nav className="nav-tabs" aria-label="Primary">
          <button className={"nav-tab" + (!showHistory ? " active" : "")} onClick={() => show(false)}>Problems</button>
          <button className={"nav-tab" + (showHistory ? " active" : "")} onClick={() => show(true)}>History ({history.length})</button>
        </nav>
      </div>
      <div className="header-right">
        <button className="btn-quiet" onClick={settings.open}>Settings</button>
        {theme}
      </div>
    </header>
    {settings.dialog}
    {error && <div role="alert" className="frozen-strip error">{error}</div>}
    {showHistory ? <section id="lobby-history-panel">
      <div className="index-head"><h1>Round history</h1>
        <button className="btn-danger" onClick={() => setHistory([])}>Clear local history</button>
      </div>
      {!history.length && <p>Start a round to see it here.</p>}
      {history.map(h => <div key={h.roomId} className="history-row">
        <strong>{h.title}</strong><span className="history-hide-sm">{languageName(h.language)}</span>
        <span>{h.score || modeName(h.mode)}</span>
        <span className="history-hide-sm small-muted">{new Date(h.expiresAt - 86400000).toLocaleString()}</span>
        <button className="btn-surface" disabled={busy || h.expiresAt <= Date.now()} onClick={() => enter(h.roomId)}>
          {h.expiresAt <= Date.now() ? "Expired" : h.score ? "Review" : "Resume"}
        </button>
      </div>)}
    </section> : <div className="lobby-split">
      <section className="lobby-index">
        <div className="index-head">
          <h1>Interview rounds</h1>
          <div className="filter-tabs" role="group" aria-label="Filter interview rounds">
            {["all","debug","classic"].map(f => <button key={f} className={"filter-tab" + (filter === f ? " active" : "")}
              aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? "All" : modeName(f)} ({visible(f).length})
            </button>)}
          </div>
        </div>
        {visible(filter).map(p => <button className={"problem-row" + (p === problem ? " selected" : "")}
          key={p.id} aria-pressed={p === problem} onClick={() => select(p.id)}>
          <span className="row-num">{String(problems.indexOf(p) + 1).padStart(2,"0")}</span>
          <span className="row-title">{p.title}</span><span className="row-mode">{modeName(p.roundType)}</span>
          <span className={"row-diff" + (p.difficulty === "Hard" ? " hard" : "")}>{p.difficulty}</span>
        </button>)}
      </section>
      {problem && <aside className="lobby-inspector" aria-label="Round setup">
        <div>
          <h2 className="inspector-title">{problem.title}</h2>
          <p className="inspector-summary">{problem.promptMarkdown.split("\n")[0].replaceAll("`","")}</p>
          <div className="rule-block"><strong>{modeName(problem.roundType)} round</strong><br/>
            {problem.roundType === "debug" ? "Find and fix two bugs in the starter code." :
              "Write your solution from the supplied input parser without assistance."}
            <br/>Run samples as you work. Submit once to check hidden cases.
          </div>
          <Choice label="Language" values={["javascript","python"]} name={languageName} value={language} change={setLanguage}/>
          <Choice label="Duration" values={[30,45]} name={v => v + " min"} value={minutes} change={setMinutes}/>
        </div>
        <div>
          <p className="demo-note">The timer keeps running if you leave. Resume from History for up to 24 hours.
            Encrypted backups may retain expired data for another 24 hours. Local files stay on your device.</p>
          <button className="start-round btn-accent" disabled={busy} onClick={() => enter()}>{busy ? "Starting…" : "Start round"}</button>
        </div>
      </aside>}
    </div>}
  </div>;
}
