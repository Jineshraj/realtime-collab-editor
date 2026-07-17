import "./App.css";
import Editor from "@monaco-editor/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MonacoBinding } from "y-monaco";
import * as Y from "yjs";
import { SocketIOProvider } from "y-socket.io";

function App() {
  const editorRef = useRef(null);
  const [username, setUsername] = useState(() => {
    return new URLSearchParams(window.location.search).get("username") || "";
  });
  const [users, setUsers] = useState([]);

  const ydoc = useMemo(() => new Y.Doc(), []);
  const yText = useMemo(() => ydoc.getText("monaco"), [ydoc]);

  const handleMount = (editor) => {
    editorRef.current = editor;

    const monacoBinding = new MonacoBinding(
      yText,
      editorRef.current.getModel(),
      new Set([editorRef.current]),
    );
  };

  useEffect(() => {
    if (username) {
      const provider = new SocketIOProvider(
        "http://localhost:3000",
        "monaco",
        ydoc,
        { autoConnect: true },
      );

      provider.awareness.setLocalStateField("user", { username });

      const states = Array.from(provider.awareness.getStates().values());
      setUsers(
        states
          .filter((state) => state.user && state.user.username)
          .map((state) => state.user),
      );

      provider.awareness.on("change", () => {
        const states = Array.from(provider.awareness.getStates().values());
        setUsers(
          states
            .filter((state) => state.user && state.user.username)
            .map((state) => state.user),
        );
      });

      function handleBeforeUnload() {
        provider.awareness.setLocalStateField("user", null);
      }

      window.addEventListener("beforeunload", handleBeforeUnload);

      return () => {
        provider.disconnect();
        window.removeEventListener("beforeunload", handleBeforeUnload);
      };
    }
  }, [username]);

  if (!username) {
    const handleJoin = (e) => {
      e.preventDefault();
      setUsername(e.target.username.value);
      window.history.pushState({}, "", "?username=" + e.target.username.value);
    };

    return (
      <main className="h-screen w-full app-shell">
        <div className="login-shell">
          <h1 className="login-title">Please Enter your Username</h1>
          <form className="form-row" onSubmit={handleJoin}>
            <input
              className="grow input-field"
              type="text"
              placeholder="username"
              name="username"
            ></input>
            <button className="btn btn-primary" type="submit">
              Join
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <main className="h-screen w-full app-shell">
      <div className="app-grid">
        <aside className="panel">
          <header>
            <h2>Users</h2>
            <p className="user-count">{users.length} online</p>
          </header>
          <ul className="panel-list">
            {users.map((user, index) => (
              <li key={index} className="user-item">
                <span>{user.username}</span>
              </li>
            ))}
          </ul>
        </aside>
        <section className="panel editor-panel">
          <Editor
            height="100%"
            defaultLanguage="javascript"
            defaultValue="// Type your code here"
            theme="vs-dark"
            className="pt-2"
            onMount={handleMount}
          ></Editor>
        </section>
      </div>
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

const provider = new SocketIOProvider("http://localhost:3000", "monaco", ydoc , {autoConnect : true})
cost monacoBinding = new MonacoBinding(
yText,
editorRef.current.getModel(),
new Set([editorRef.current]),
provider.awareness
)
on editor onMount ={handlemnt}

40:00 complete

seEffect() username in dep array

if(username)
provider and monaco binding code here

create user useState 

inside provider
provdr.awrnss.setLocalStateFeild("user":{username})

const states = Array.from(pvdr.awrnss.getStates().values())
 setUsers(states.filter(state=> state.user&& state.user.username).map(state => state.user.username ))
  })

,,,,,,,,,,,,.on("change",()=>{
  const states = Array.from(pvdr.awrnss.getStates().values())
  setUsers(states.filter(state=> state.user&& state.user.username).map(state => state.user.username ))
  })

  function handleBeforeUnload(){
  prvdr.awrnss.setLoaclStatfeild("user":null)}

  window.addEventListener("beforeUnload", handlebeforeUnload)

  returen()=>{
    provider.disconnect()
    window.removeEventListener("beforeunload", handleBeforeUnload)}

 */
