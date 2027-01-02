import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import sanitize from "rehype-sanitize";
import { ask, request, languageName } from "./api";
import { Dialog } from "./Settings";
import { FolderSync } from "./FolderSync";

const messages = {
  unavailable_quota: "Hosted calls are unavailable or the limit was reached. You can use a personal key in Settings.",
  provider_unavailable: "The provider did not return usable feedback. Check your key or try again later.",
  interrupted: "The server restarted during generation. No request was repeated. Regenerate with your own key to try again.",
  already_requested: "This request was already processed.",
  rate_limited: "Too many regenerations. Please wait a minute.",
  running: "Generating feedback…",
};
const topics = { hint: "Request hint", explain: "Explain failure", complexity: "Check complexity" };
const headings = { approach: "Approach & Complexity", verification: "Edge Cases & Verification", nextStep: "Actionable Next Step" };

function FeedbackText({ children }) {
  return <div className="feedback-text"><Markdown skipHtml rehypePlugins={[sanitize]}
    disallowedElements={["img","a"]} unwrapDisallowed>{children}</Markdown></div>;
}

function Disclosure({ settings, quota, review = false }) {
  const available = review ? quota.debrief : quota.interactive;
  return <div className="partner-note">
    <div className="partner-line">
      <strong>{settings.name}{settings.model ? " · " + settings.model : ""}</strong>
      <button className="btn-quiet" onClick={settings.open}>Settings</button>
    </div>
    <p>{settings.local && !settings.model ? "Connect to Ollama in Settings for local feedback." :
      settings.local ? "Direct browser connection · no hosted quota" : settings.apiKey ? "Personal key · charges apply" : !quota.enabled ? "Hosted AI is off" :
      available + (review ? " hosted review left" : " of 5 hosted requests left")}</p>
    <p>{review ? "Generating sends submitted code and a grading summary" :
      "Each request sends your code, problem and failed samples"} to {settings.name}. Remove secrets first.</p>
  </div>;
}

export function Partner({ visible, room, session, settings, close, locked, runs, canAsk, select, connected, run, onMode, graded }) {
  const folder = !canAsk || visible === "sync";
  const [quota, setQuota] = useState(room.quota);
  const [entries, setEntries] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scroll = useRef(null);
  useEffect(() => { scroll.current.scrollTop = scroll.current.scrollHeight; }, [entries, busy]);
  const explain = runs?.some(t => !t.passed);
  async function send(action) {
    setBusy(true);
    setError("");
    try {
      const { revision } = await session.current.socket.timeout(4000).emitWithAck("checkpoint");
      const data = await ask(room, action, settings, revision);
      if (data.quota) setQuota(data.quota);
      if (data.status === "done") setEntries(list => [...list, { action, ...data,provider:settings.name }]);
      else setError(messages[data.status]);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <aside className={"pane-partner" + (visible ? "" : " hidden")} aria-label="Interview partner">
    <div className="partner-head">
      {canAsk ? <div className="partner-tabs">
        <button aria-pressed={!folder} onClick={() => select("chat")}>AI partner</button>
        <button aria-pressed={folder} onClick={() => select("sync")}>Folder sync</button>
      </div> : <strong>Folder sync</strong>}
      <button className="btn-quiet" onClick={close} aria-label="Close partner drawer">✕</button>
    </div>
    <FolderSync room={room} visible={folder} connected={connected} run={run} onMode={onMode} locked={!canAsk} graded={graded}/>
    <div className={folder ? "hidden" : "partner-body"}>
    <Disclosure settings={settings} quota={quota}/>
    <div className="quick-row">
      {Object.entries(topics).map(([action, label]) => <button className="btn-surface" key={action}
        disabled={busy || locked || (!settings.personal && (settings.local || !quota.interactive)) || (action === "explain" && !explain)}
        onClick={() => send(action)}>{label}</button>)}
    </div>
    <div className="partner-scroll" aria-live="polite" ref={scroll}>
      {!entries.length && !busy && <p className="demo-note">Ask for a nudge or check your approach. Run a failing sample to enable an explanation.</p>}
      {entries.map(({ action, answer, truncated, provider }, i) => <section className="msg-entry" key={i}>
        <strong>{topics[action]} · {provider}</strong>
        {truncated && <p className="error">Only part of the code fit in this request.</p>}
        <FeedbackText>{answer}</FeedbackText>
      </section>)}
      {busy && <p>Waiting for {settings.name}…</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    </div>
  </aside>;
}

// Export only reviewed, rendered text. Escaping punctuation prevents a second
// Markdown parser from reactivating HTML, remote images or links.
function download(problem, root) {
  const lines = ["# " + problem.title, ""];
  for (const block of root.querySelectorAll("[data-export]")) {
    const text = block.innerText.trim().replace(/([!-/:-@[-`{-~])/g, "\\$1");
    lines.push((block.tagName === "H3" ? "## " : "") + text, "");
  }
  const file = new Blob([lines.join("\n")], { type:"text/markdown;charset=utf-8" });
  if (file.size > 65536) throw Error("This review exceeds the 64 KiB export limit.");
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(file);
  anchor.download = problem.id + "-debrief.md";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}

export function Debrief({ room, initial, settings, close }) {
  const [report, setReport] = useState(initial);
  const [localReview, setLocalReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const content = useRef(null);
  const pending = report.generation === "running";
  useEffect(() => {
    if (busy || (!pending && room.problem.roundType !== "debug")) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const next = await request("rooms/" + room.roomId + "/debrief", room);
        if (live) setReport(next);
      } catch (err) { if (live) setError(err.message); }
    }, pending ? 1500 : 3000);
    return () => { live = false; clearTimeout(timer); };
  }, [report, pending, room, busy]);

  const regenerate = !!(report.generated || report.agentNotes || report.generation === "interrupted" ||
    (!report.quota.debrief && report.generation === "provider_unavailable"));
  async function generate() {
    setBusy(true);
    setError("");
    try {
      const data = await ask(room, regenerate ? "regenerate" : "generate", settings);
      if (settings.local) setLocalReview(data);
      else setReport(data);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const results = report.results;
  return <Dialog title="Round debrief" close={close} wide>
    <div className="dialog-body" ref={content}>
      <strong>{room.problem.title}</strong>
      <p className="demo-note" data-export>{languageName(room.language)} · {results.filter(t => t.passed).length} of {results.length} tests passed</p>
      <h3 data-export>Test checklist</h3>
      {report.checklist.map(item => <div className="result-head" key={item.label} data-export>
        <span>{item.label} </span><strong className={item.passed ? "ok" : "error"}>{item.skipped ? "Skipped" : item.passed ? "Passed" : "Review"}</strong>
      </div>)}
      {report.agentNotes && <section>
        <h3 data-export>Agent notes</h3>
        <div data-export><FeedbackText>{report.agentNotes}</FeedbackText></div>
      </section>}
      {report.generated && <section>
        <p className="demo-note" data-export>{report.source} · Version {report.version}</p>
        {report.truncated && <p className="error" data-export>Only part of the submitted code fit in this review.</p>}
        {Object.entries(headings).map(([key, title]) => <div key={key}>
          <h3 data-export>{title}</h3>
          <div data-export><FeedbackText>{report.generated[key]}</FeedbackText></div>
        </div>)}
      </section>}
      {localReview && <section>
        <p className="demo-note" data-export>{localReview.source} · Local review</p>
        <p className="demo-note">Export before closing. This review stays in this dialog.</p>
        {localReview.truncated && <p className="error" data-export>Only part of the submitted code fit.</p>}
        {Object.entries(headings).map(([key,title]) => <div key={key}>
          <h3 data-export>{title}</h3><div data-export><FeedbackText>{localReview.generated[key]}</FeedbackText></div>
        </div>)}
      </section>}
      <Disclosure settings={settings} quota={report.quota} review/>
      <div role="status" className="demo-note">{busy ? "Generating feedback…" : error || (!settings.local && messages[report.generation]) ||
        (regenerate && !settings.local && !settings.personal ? "Regeneration requires a personal key." : "")}</div>
      <button className="btn-surface" onClick={generate}
        disabled={busy || pending || (!settings.personal && (settings.local || regenerate || !report.quota.debrief))}>
        {settings.local ? "Generate local feedback" : regenerate ? "Regenerate with my key" : "Generate feedback"}
      </button>
    </div>
    <div className="dialog-foot">
      <button className="btn-surface" onClick={() => {
        try { download(room.problem, content.current); } catch (err) { setError(err.message); }
      }}>Export Markdown</button>
      <button className="btn-accent" onClick={close}>Done</button>
    </div>
  </Dialog>;
}
