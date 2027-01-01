import { createApp } from "../services/app.js";

// This subprocess is started with an overdue room. Its first tick submits
// automatically, then the parent observes a hard stop at the chosen boundary.
const [database, time, target] = process.argv.slice(2);
createApp("http://localhost:3360", {
  database, now: () => Number(time),
  runCase: async () => ({ status: "ok", run: { stdout:"", stderr:"" } }),
  checkpoint(stage) {
    if (stage === target) process.kill(process.pid, "SIGKILL");
  },
});
