import assert from "node:assert/strict";
import test from "node:test";
import { FolderSession, hashText } from "../../Frontend/src/app/folderSession.js";

// Model a separate editor saving while the browser still has a staged stream.
async function fixture() {
  const state = {disk:"base",aborts:0,commits:0,events:[]};
  const handle = {
    async getDirectoryHandle() { return handle; },
    async getFileHandle() { return handle; },
    async getFile() { return new File([state.disk],"solution.js",{lastModified:10}); },
    async createWritable() {
      let staged;
      return {
        async write(text) { staged = text; state.onStage?.(); },
        async abort() { state.aborts++; },
        async close() { state.commits++; state.disk = staged; },
      };
    },
  };
  const record = {handle,base:{revision:1,hash:await hashText("base")}};
  const session = new FolderSession({roomId:"room",language:"javascript"},record,event => state.events.push(event));
  session.lease = "lease";
  session.until = Date.now() + 15000;
  session.remote = {revision:2,text:"browser",hash:await hashText("browser")};
  return {session,state,record};
}

test("a failed heartbeat stops polling before any disk activity", async t => {
  const {session,state} = await fixture();
  const network = t.mock.method(globalThis,"fetch",async () => { throw Error("offline"); });
  await session.tick();
  await session.tick();
  assert(session.closed);
  assert.equal(network.mock.callCount(),2); // heartbeat and best-effort release
  assert.deepEqual(state.events,[{mode:"paused",error:"offline"}]);
  assert.equal(state.commits,0);
});

test("connection loss while staging aborts the writer and preserves the exact baseline", async t => {
  const {session,state,record} = await fixture();
  const network = t.mock.method(globalThis,"fetch",async () => {
    if (state.staged) throw Error("offline");
    return new Response(null,{status:304,headers:{"X-Lease-Ttl":"15000"}});
  });
  state.onStage = () => { state.staged = true; };
  session.cycle = () => session.write(session.path,"browser",record.base.hash);
  await session.tick();
  assert.equal(network.mock.callCount(),3);
  assert.equal(state.aborts,1);
  assert.equal(state.commits,0);
  assert.equal(state.disk,"base");
  assert.equal(record.base.revision,1);
  assert(session.closed);
});

test("a save before close is preserved even with identical modification times", async () => {
  const {session,state,record} = await fixture();
  session.refresh = async () => {};
  state.onStage = () => { state.disk = "offline edit"; };
  session.cycle = () => session.write(session.path,"browser",record.base.hash);
  await session.tick();
  assert.equal(state.aborts,1);
  assert.equal(state.commits,0);
  assert.equal(state.disk,"offline edit");
  assert.equal(record.base.revision,1);
  assert(!session.closed);
});

test("editor-only updates verify disk bytes and keeping local backs up the displaced server draft", async () => {
  const {session,state,record} = await fixture();
  session.refresh = async () => {};
  const verified = await session.write(session.path,"browser",record.base.hash);
  assert.equal(verified.hash,session.remote.hash);
  assert.equal(state.disk,"browser");
  const events = [];
  state.disk = "local";
  session.pause(session.path,{text:state.disk},"merge_conflict");
  session.backup = async (path,text,side) => events.push([side,text]);
  session.upload = async (path,text,base,resolve) => {
    assert(resolve);
    assert.equal(base,session.remote);
    events.push(["upload",text]);
    return {text,hash:await hashText(text),revision:3};
  };
  session.confirm = async (path,remote,disk) => assert.equal(remote.hash,disk.hash);
  await session.tick("local");
  assert.deepEqual(events,[["server","browser"],["upload","local"]]);
  assert.equal(state.disk,"local");
  assert.equal(session.conflict,null);
});
