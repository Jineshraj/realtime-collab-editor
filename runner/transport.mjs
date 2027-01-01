import https from "node:https";
import { buildJob, limits } from "./gateway.mjs";

export async function boundedJSON(stream, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > limit) throw Error("Body limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function privateRunner(origin, {ca,cert,key}) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || !ca || !cert || !key)
    throw Error("An HTTPS runner origin and mutual TLS credentials are required");
  const agent = new https.Agent({ca,cert,key,minVersion:"TLSv1.3",rejectUnauthorized:true,keepAlive:true,maxSockets:5});
  function send(path, body) {
    return new Promise((resolve,reject) => {
      const req = https.request(new URL(path,url), {
        method:body ? "POST" : "GET",agent,signal:AbortSignal.timeout(body ? 18000 : 4000),
        headers:body ? {"content-type":"application/json"} : {},
      },async res => {
        if (res.statusCode !== 200) {
          res.destroy();
          reject(Error("Runner unavailable"));
          return;
        }
        try { resolve(await boundedJSON(res,body ? 14*1024*1024 : 1024)); }
        catch { reject(Error("Invalid runner reply")); }
      });
      req.on("error",reject);
      req.end(body && JSON.stringify(body));
    });
  }
  return {
    async runCase(input, remaining=limits.run_timeout) {
      buildJob(input);
      const {language,code,stdin} = input;
      const result = await send("/execute",{language,code,stdin,remaining});
      const {status,run} = result;
      if (!["ok","runtime_error","timeout","output_limit"].includes(status) ||
        !Number.isSafeInteger(run?.wall_time) || run.wall_time < 0 ||
        [run.stdout,run.stderr].some(value => typeof value !== "string" || Buffer.byteLength(value)>1048576))
        throw Error("Invalid runner result");
      return {status,run:{stdout:run.stdout,stderr:run.stderr,wall_time:run.wall_time}};
    },
    async healthy() {
      try { return (await send("/health")).ready === true; }
      catch { return false; }
    },
    close() { agent.destroy(); },
  };
}
