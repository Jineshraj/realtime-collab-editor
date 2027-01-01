import assert from "node:assert/strict";
import { once } from "node:events";
import { io } from "socket.io-client";
import { createApp } from "../services/app.js";

const origin = "http://localhost:5173";
export const request = { problemId: "rate-limiter-bug", language: "javascript", minutes: 30 };
export const fake = async ({stdin}) => ({ run: { stdout: stdin, stderr: "", wall_time: 5 }, status: "ok" });

export async function fixture(t, options = {}) {
  const app = createApp(origin, { runCase: fake, ...options });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const clients = [];
  t.after(async () => {
    clients.forEach(client => client.disconnect());
    await app.close();
  });
  const api = (path, auth, body, extra) => fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { origin, "content-type":"application/json", authorization:"Bearer " + auth?.roomToken, ...extra },
  });
  async function room(fields = {}) {
    const response = await api("rooms", null, { ...request, ...fields });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  function socket({ roomId, roomToken }, target = roomId, source = origin) {
    const client = io(url + "/yjs|" + target, {
      auth: { roomId, token:roomToken }, extraHeaders: { origin: source },
      forceNew: true, transports: ["websocket"], reconnection: false,
    });
    clients.push(client);
    return client;
  }
  const run = (auth, mode = "submit", revision = 0) => api("run", auth, { roomId: auth.roomId, mode, revision });
  return { url, room, socket, api, run, tick: app.tick, snapshot:app.snapshot };
}
