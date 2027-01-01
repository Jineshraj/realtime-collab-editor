import { createApp } from "../services/app.js";
import { once } from "node:events";

const origin = "http://localhost:3370";
const app = createApp(origin, {
  database: process.argv[2], usageSecret: "stable-test-secret",
  ai: { apiKey:"fake-test-credential", dailyCap:1, transport: async () => {
    // Stop precisely when the adapter receives the already-reserved request.
    process.kill(process.pid, "SIGKILL");
  } },
});
app.server.listen(0,"127.0.0.1");
await once(app.server,"listening");
const {roomId,roomToken} = JSON.parse((await import("node:fs")).readFileSync(0,"utf8"));
await fetch("http://127.0.0.1:" + app.server.address().port + "/api/rooms/" + roomId + "/debrief/generate", {
  method:"POST", headers:{ origin, authorization:"Bearer " + roomToken, "Idempotency-Key":"crash" },
});
await app.close();
