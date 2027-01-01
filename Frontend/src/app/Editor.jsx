import { useEffect, useRef } from "react";
import * as Y from "yjs";
import { MonacoBinding } from "y-monaco";
import { SocketIOProvider } from "y-socket.io";
import monaco, { checkWorker } from "./monaco";

export default function Editor({ room, session, paper, locked, setConnected, setWorker, onFreeze, onClock }) {
  const container = useRef(null);
  useEffect(() => {
    const { roomId, roomToken, language } = room;
    const doc = new Y.Doc();
    const ext = language === "javascript" ? "js" : "py";
    const model = monaco.editor.createModel("", language, monaco.Uri.parse(`file:///${roomId}/solution.${ext}`));
    // Yjs uses LF offsets even on Windows. Keep Monaco in the same coordinate system.
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    const editor = monaco.editor.create(container.current, {
      model, readOnly: true, automaticLayout: true, minimap: { enabled: false },
      fontFamily: '"JetBrains Mono Variable", Consolas, monospace', fontSize: 13, lineHeight: 22,
      scrollBeyondLastLine: false, padding: { top: 14 }, tabSize: 2,
    });
    const binding = new MonacoBinding(doc.getText("monaco"), model, new Set([editor]));
    const provider = new SocketIOProvider(location.origin, roomId, doc, {
      autoConnect: false, disableBc: true, auth: { roomId, token: roomToken },
    });
    const { socket } = provider;
    session.current = { socket, editor };
    const offline = () => {
      editor.updateOptions({ readOnly: true });
      setConnected(false);
    };
    socket.on("clock", onClock);
    socket.on("frozen", () => {
      editor.updateOptions({ readOnly: true });
      onFreeze(true);
    });
    socket.on("disconnect", offline);
    socket.on("connect_error", offline);
    socket.on("sync-step-1", () => {
      // Wait for both sync messages to arrive before enabling writes.
      socket.timeout(5000).emitWithAck("checkpoint").then(() => {
        if (session.current?.socket === socket && socket.connected) setConnected(true);
      }).catch(offline);
    });
    provider.connect();
    checkWorker(model).then(() => {
      if (!model.isDisposed()) setWorker("Ready");
    }).catch(() => { if (!model.isDisposed()) setWorker("Unavailable"); });
    return () => {
      session.current = null;
      socket.removeAllListeners();
      socket.disconnect();
      provider.destroy();
      binding.destroy();
      editor.dispose();
      model.dispose();
      doc.destroy();
    };
  }, [room, session, setConnected, setWorker, onClock, onFreeze]);
  useEffect(() => { session.current?.editor.updateOptions({ readOnly: locked }); }, [session, locked]);
  useEffect(() => { monaco.editor.setTheme(paper ? "vs" : "studio"); }, [paper]);
  return <div className="editor-wrap" ref={container} />;
}
