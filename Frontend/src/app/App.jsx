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
      <main className="h-screen w-full bg-black flex gap-2 p-2 justify-center items-center">
        <div className="flex flex-col gap-4 bg-gray-300 rounded-4xl p-5">
          <h1 className="text-gray-900 text-2xl uppercase font-bold">
            Please Enter your Username
          </h1>
          <form className="flex gap-5" onSubmit={handleJoin}>
            <input
              className="grow border-2 rounded-md p-0.5"
              type="text"
              placeholder="username"
              name="username"
            ></input>
            <button className="bg-gray-900 text-amber-50 uppercase p-2 px-4 rounded-xl cursor-pointer">
              Join
            </button>
          </form>
        </div>
      </main>
    );
  }

  return (
    <main className="h-screen w-full bg-black flex gap-2 p-2">
      <aside className="h-full w-1/4 bg-gray-900 rounded-lg">
        <h2 className="text-2xl text-gray-300 uppercase p-4 font-black">
          Users
        </h2>
        <ul className="flex flex-col gap-1">
          {users.map((user, index) => (
            <li
              key={index}
              className="text-md p-1 text-center bg-gray-400 text-black rounded-2xl"
            >
              {user.username}
            </li>
          ))}
        </ul>
      </aside>
      <section className="w-3/4 bg-neutral-800 rounded-lg">
        <Editor
          height="100%"
          defaultLanguage="javascript"
          defaultValue="// Type your code here"
          theme="vs-dark"
          className="pt-2"
          onMount={handleMount}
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
