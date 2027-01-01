import { createServer } from "node:https";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { buildJob, execute, limits } from "./gateway.mjs";
import { boundedJSON } from "./transport.mjs";
import runtimes from "./runtimes.json" with {type:"json"};

export async function checkRuntimes() {
  const res = await fetch("http://piston:2000/api/v2/runtimes",{
    redirect:"error",signal:AbortSignal.timeout(2000),
  });
  if (!res.ok) return false;
  const installed = await res.json();
  return Object.entries(runtimes).every(([name, runtime]) => installed.some(item =>
    item.version === runtime.version && [item.language,...(item.aliases || [])].includes(name)));
}

export function gateway({ca,cert,key,clientCert},runCase = execute,probe = checkRuntimes) {
  const fingerprint = new X509Certificate(clientCert).fingerprint256;
  let active = 0, nextCheck = 0, health;
  function healthy() {
    if (Date.now() >= nextCheck) {
      nextCheck = Date.now()+3000;
      health = probe().catch(() => false);
    }
    return health;
  }
  const server = createServer({
    ca,cert,key,requestCert:true,rejectUnauthorized:true,minVersion:"TLSv1.3",
    headersTimeout:5000,requestTimeout:10000,maxHeaderSize:4096,
  },async (req,res) => {
    function reply(status, data={}) {
      res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify(data));
    }
    if (!req.socket.authorized || req.socket.getPeerCertificate().fingerprint256 !== fingerprint) return reply(403);
    if (req.method === "GET" && req.url === "/health") {
      const ready = await healthy();
      return reply(ready ? 200 : 503,{ready});
    }
    if (req.method !== "POST" || req.url !== "/execute") return reply(404);
    if (req.headers["content-type"] !== "application/json" || req.headers["content-encoding"]) return reply(415);
    if (Number(req.headers["content-length"]) > 8*1024*1024) return reply(413);
    if (active >= 3) return reply(503);
    active++;
    try {
      let input,remaining;
      try {
        const body = await boundedJSON(req,8*1024*1024);
        ({remaining,...input} = body);
        if (!Number.isSafeInteger(remaining) || remaining<1 || remaining>limits.run_timeout) return reply(400);
        buildJob(input);
      } catch { return reply(400); }
      if (!await healthy()) return reply(503);
      const start = performance.now();
      const {status,run} = await runCase(input,remaining);
      const wall_time = Math.ceil(run.wall_time ?? performance.now()-start);
      const trim = value => Buffer.byteLength(value)>1048576 ? "" : value;
      reply(200,{status,run:{stdout:trim(run.stdout),stderr:trim(run.stderr),wall_time}});
    } catch {
      nextCheck = 0;
      reply(503);
    } finally { active--; }
  });
  server.maxConnections = 12;
  server.setTimeout(20000);
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const read = name => readFileSync("/run/tls/"+name);
  gateway({ca:read("ca.pem"),cert:read("runner.pem"),key:read("runner.key"),clientCert:read("app.pem")})
    .listen(8443,"0.0.0.0");
}
