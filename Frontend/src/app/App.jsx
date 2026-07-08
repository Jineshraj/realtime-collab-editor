import "./App.css";
import Editor from "@monaco-editor/react";

function App() {
  return (
    <main className="h-screen w-full bg-black flex gap-2 p-2">
      <aside className="h-full w-1/4 bg-gray-900 rounded-lg"></aside>
      <section className="w-3/4 bg-neutral-800 rounded-lg">
        <Editor
          height="100%"
          defaultLanguage="javascript"
          defaultValue="// Type your code here"
          theme="vs-dark"
          className="pt-2"
        ></Editor>
      </section>
    </main>
  );
}

export default App;

/*
import MonacoBinding -> y-monaco
create fn handleMount with editor value -> we need to use ref inside the fn
editorRef null
inside fn .current = editor

we also need useMemo
import all as Y from yjs
SocketIoProvider from y-socket.io

const ydoc = useMemo ( ()=> new Y.Doc(), [])
const yText = useMemo (()=> ydoc.getText("monaco"), [ydoc])

 */
