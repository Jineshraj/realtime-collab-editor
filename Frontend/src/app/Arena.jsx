import { useCallback, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import sanitize from "rehype-sanitize";
import Editor from "./Editor";
import { Debrief, Partner } from "./Feedback";
import { languageName, modeName, request } from "./api";

function Problem({ problem, samples }) {
  return <aside className="pane-problem" aria-label="Problem statement">
    <article className="prose">
      <h1>{problem.title}</h1>
      <Markdown skipHtml rehypePlugins={[sanitize]} disallowedElements={["img","a"]}>{problem.promptMarkdown}</Markdown>
      <h2>Constraints</h2><ul>{problem.constraints.map(c => <li key={c}>{c}</li>)}</ul>
      <h2>Sample tests</h2>
      {samples.map((t,i) => <div className="sample-box" key={t.id}>
        <div className="sample-box-head">Sample {i + 1}</div>
        <div className="sample-box-body">
          <div>Input<pre className="io-pre">{t.input}</pre></div>
          <div>Expected<pre className="io-pre">{t.expectedOutput}</pre></div>
        </div>
      </div>)}
    </article>
  </aside>;
}

function Output({ samples, runs, job, tab, change, busy }) {
  const results = tab === "Submission" ? job.results : runs;
  const summary = results && results.filter(t => t.passed).length + "/" + results.length + " passed";
  return <section className="output-tray">
    <div className="tray-bar">
      <div className="underline-tabs">
        {["Sample tests","Console", ...(job?.results ? ["Submission"] : [])].map(t =>
          <button key={t} onClick={() => change(t)} className={"u-tab" + (t === tab ? " active" : "")}>{t}</button>)}
      </div>
      <span className="small-muted mono" role="status">{busy || summary || "Ready"}</span>
    </div>
    <div className="tray-body">
      {!results && <p className="small-muted">Run your code to check {samples.length} sample {samples.length === 1 ? "case" : "cases"}.</p>}
      {results?.map((t,i) => <div className="result-item" key={t.id}>
        <div className="result-head"><strong>{t.isHidden ? "Hidden " + (i + 1 - samples.length) : "Sample " + (i + 1)}</strong>
          <span className={t.passed ? "ok" : "error"}>{t.passed ? "Passed" : t.status || "Failed"} · {t.elapsedMs} ms</span>
        </div>
        {!t.isHidden && (tab === "Console" ? <pre>{t.stdout}{t.stderr}</pre> :
          <div className="result-diff">
            <div><span>Expected</span><pre>{samples[i].expectedOutput}</pre></div>
            <div><span>Actual</span><pre>{t.stderr || t.stdout || "(empty)"}</pre></div>
          </div>)}
      </div>)}
    </div>
  </section>;
}

function Modal({ title, children, close, action, button = "Done" }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} onCancel={close} aria-label={title}>
    <h2>{title}</h2>{children}
    <div className="dialog-actions">{action && <button className="btn-surface" onClick={close}>Cancel</button>}
      <button className="btn-accent" onClick={action || close}>{button}</button>
    </div>
  </dialog>;
}

const clock = n => String(n).padStart(2,"0");
export default function Arena({ room, paper, theme, leave, remember, settings }) {
  const { roomId, problem, language } = room;
  const path = "rooms/" + roomId;
  const session = useRef(null);
  const [connected, setConnected] = useState(false);
  const [worker, setWorker] = useState("Checking");
  const [frozen, setFrozen] = useState(!!room.submission);
  const [job, setJob] = useState(room.submission);
  const [deadline, setDeadline] = useState(() => Date.now() + room.endsAt - room.serverNow);
  const [now, setNow] = useState(Date.now);
  const [tab, setTab] = useState(job?.results ? "Submission" : "Sample tests");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [runs, setRuns] = useState(null);
  const [modal, setModal] = useState("");
  const [review, setReview] = useState(null);
  const [partner, setPartner] = useState("");
  const [syncMode, setSyncMode] = useState("");
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const expired = remaining === 0;
  const locked = !connected || frozen || !remaining || busy === "Submitting…";
  const onClock = useCallback(({ serverNow, endsAt }) => setDeadline(Date.now() + endsAt - serverNow), []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if ((!frozen && !expired) || job?.status === "done" || job?.status === "grading_failed") return;
    let stopped = false, timer;
    async function poll() {
      try {
        const data = await request(path, room);
        if (stopped) return;
        if (data.submission) {
          setJob(data.submission);
          setFrozen(true);
          setModal("");
          if (data.submission.results) {
            setTab("Submission");
            remember(data);
            return;
          }
        }
      } catch (err) { if (!stopped) setError(err.message); }
      if (!stopped) timer = setTimeout(poll, 1200);
    }
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [frozen, expired, job?.status, path, room, remember]);

  async function run(mode, expectedRevision) {
    if (busy || locked) return;
    if (expectedRevision !== undefined && (modal || settings.opened)) return;
    setModal("");
    setError("");
    setBusy(mode === "sample" ? "Running…" : "Submitting…");
    try {
      const { revision } = await session.current.socket.timeout(4000).emitWithAck("checkpoint");
      if (expectedRevision !== undefined && revision !== expectedRevision) return;
      const execute = () => request("run", room, { roomId, mode, revision });
      let data;
      try { data = await execute(); }
      catch (err) {
        // Only a busy response guarantees no execution was accepted.
        if (mode !== "sample" || !err.retryAfter) throw err;
        setBusy("Retrying samples…");
        await new Promise(resolve => setTimeout(resolve,err.retryAfter));
        if (!session.current?.socket.connected) return;
        // The server rejects this revision if the editor changed during the wait.
        data = await execute();
      }
      if (mode === "sample") {
        setRuns(data.results);
        setTab("Sample tests");
      } else {
        setJob(data);
        setFrozen(true);
        if (data.results) { setTab("Submission"); remember({ ...room, submission: data }); }
      }
    } catch (err) { setError(err.message); }
    finally { setBusy(""); }
  }
  useEffect(() => {
    function shortcut(event) {
      if (modal || settings.opened || locked || busy || !(event.ctrlKey || event.metaKey) || event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) setModal("submit");
      else run("sample");
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });
  async function postRound() {
    setError("");
    try {
      if (job.status === "grading_failed") setJob(await request(path + "/retry", room, {}));
      else {
        setReview(await request(path + "/debrief", room));
        setModal("review");
      }
    } catch (err) { setError(err.message); }
  }
  const samples = problem.testCases.filter(t => !t.isHidden);
  const canAsk = problem.roundType === "debug" && !frozen && !expired;
  const done = job?.status === "done", failed = job?.status === "grading_failed";
  const close = () => setModal("");
  return <div id="arena-view">
    <header className="arena-topbar">
      <div className="arena-title-group">
        <button className="btn-quiet" onClick={leave}>‹ Lobby</button>
        <span className="arena-problem-name">{problem.title}</span>
        <span className="arena-mode-label">{modeName(problem.roundType)}</span>
      </div>
      <div className="arena-controls">
        <span>{languageName(language)}</span>
        <div className={"timer-readout" + (remaining < 60 ? " err" : "")}>{frozen ? "Locked" :
          clock(Math.floor(remaining/60)) + ":" + clock(remaining%60)}</div>
        <button disabled={locked || !!busy} className="btn-surface" onClick={() => run("sample")}>Run <span className="kbd">Ctrl ↵</span></button>
        <button disabled={locked || !!busy} className="btn-accent" onClick={() => setModal("submit")}>Submit <span className="kbd">Ctrl ⇧ ↵</span></button>
        {problem.roundType === "debug" && <button className="btn-surface" aria-expanded={!!partner}
          onClick={() => setPartner(partner ? "" : canAsk ? "chat" : "sync")}>{canAsk ? "Partner" : "Folder sync"}</button>}
        {theme}
      </div>
    </header>
    <div className="arena-body">
      <Problem problem={problem} samples={samples}/>
      <div className="pane-center">
        <div className="editor-toolbar">
          <span className="filename mono">02-workspace/solution.{language === "python" ? "py" : "js"}</span>
          {frozen ? <span className="small-muted">Read-only</span> :
            <button className="btn-quiet" disabled={locked} onClick={() => setModal("reset")}>Reset</button>}
        </div>
        {(frozen || !remaining) && <div className="frozen-strip">
          <span role="status">{done ? "Grading complete" : failed ? "Grading failed" : frozen ? "Grading pending…" : "Time is up. Finalizing edits…"}</span>
          {(done || failed) && <button className="btn-surface open-review" onClick={postRound}>{done ? "Open debrief" : "Retry grading"}</button>}
        </div>}
        {error && <div className="frozen-strip error" role="alert">{error}</div>}
        <Editor room={room} paper={paper} session={session} locked={locked} setConnected={setConnected}
          setWorker={setWorker} onFreeze={setFrozen} onClock={onClock} />
        <Output samples={samples} runs={runs} job={job} tab={tab} change={setTab} busy={busy}/>
      </div>
      {problem.roundType === "debug" && <Partner visible={partner} room={room} session={session} settings={settings}
        select={setPartner} canAsk={canAsk} graded={done} connected={connected} run={run} onMode={setSyncMode}
        close={() => setPartner("")} runs={runs} locked={locked || !!busy}/>}
    </div>
    <footer className="status-bar">
      <span className="status-group"><span className={"status-dot " + (connected ? "ok" : "err")}/>{connected ? "Connected" : "Offline"}</span>
      {syncMode && syncMode !== "disconnected" && <button className="btn-quiet sync-status" onClick={() => setPartner("sync")}>
        <span className={"status-dot " + (syncMode === "connected" ? "ok" : "warn")}/>Folder {syncMode}
      </button>}
      <span>{language === "javascript" ? "JavaScript worker" : "Python highlighting"} · {worker}</span>
    </footer>
    {modal === "submit" && <Modal title="Submit this round?" close={close} action={() => run("submit")} button="Submit code">
      Your code will be locked and graded against all sample and hidden tests.
    </Modal>}
    {modal === "reset" && <Modal title="Reset to starter code?" close={close} button="Reset code" action={() => {
      if (!locked) session.current.editor.setValue(problem.starterCode[language]);
      close();
    }}>This replaces your current edits.</Modal>}
    {modal === "review" && <Debrief room={room} initial={review} settings={settings} close={close}/>}
  </div>;
}
