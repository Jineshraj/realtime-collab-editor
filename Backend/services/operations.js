import { existsSync, statfsSync } from "node:fs";
import { join } from "node:path";

export function switches(directory) {
  // A missing production control mount must not turn spending back on.
  const paused = name => directory ? !existsSync(directory) || existsSync(join(directory,name+".paused")) : false;
  return {executionPaused:() => paused("execution"), aiPaused:() => paused("ai")};
}

// One environment uses at most ten custom metric identities. The remaining
// aggregate fields stay in the log event without creating additional metrics.
const cloudMetrics = [
  "RunnerReady","OldestPendingMs","Failed","DiskFreePercent","HostedCapPercent",
  "Pending","Timeouts","RunnerErrors","PythonLatencyMs","JavaScriptLatencyMs",
];

// CloudWatch Embedded Metric Format. Never emit a request object, job, IP or
// dynamic dimension. Counters cover the last reporting period.
export function monitor(db, options) {
  const {database, now=Date.now, runnerHealthy=async () => true, metrics, ai={}} = options;
  const counters = {};
  function count(key,value=1) { counters[key] = (counters[key] || 0)+value; }
  function observe(runCase) {
    return async (input,budget) => {
      const start = performance.now();
      try {
        const result = await runCase(input,budget);
        if (result.status === "timeout") count("Timeouts");
        return result;
      } catch (error) { count("RunnerErrors"); throw error; }
      finally {
        const lang = input.language === "python" ? "Python" : "JavaScript";
        count(lang+"Cases");
        count(lang+"Ms",performance.now()-start);
      }
    };
  }
  function snapshot(ready) {
    const time = now();
    const {pending,oldest,failed} = db.prepare(`SELECT count(*) FILTER(WHERE status='pending') pending,
      min(queuedAt) FILTER(WHERE status='pending') oldest,
      count(*) FILTER(WHERE status='failed') failed FROM submissions WHERE status IN ('pending','failed')`).get();
    const {calls} = db.prepare("SELECT count(*) calls FROM usage WHERE scope='ai:day' AND at>?").get(time-86400000);
    const disk = database && database !== ":memory:" ? statfsSync(database) : null;
    const values = {
      RunnerReady:Number(ready),Pending:pending,Failed:failed,OldestPendingMs:oldest ? Math.max(0,time-oldest) : 0,
      DiskFreePercent:disk?.blocks ? 100*disk.bavail/disk.blocks : 100,
      HostedCapPercent:ai.dailyCap>0 ? 100*calls/ai.dailyCap : 0,
      ExecutionPaused:Number(!!options.executionPaused?.()),AIPaused:Number(!!ai.paused?.()),
    };
    for (const lang of ["Python","JavaScript"]) {
      const n = counters[lang+"Cases"] || 0;
      if (n) values[lang+"LatencyMs"] = counters[lang+"Ms"]/n;
    }
    for (const name of ["Timeouts","RunnerErrors","GradingRetries","SyncConflicts","AICalls","InputTokens",
      "OutputTokens","QuotaDenials","EstimatedHostedUSD","UnpricedCalls","BusySamples"]) values[name]=counters[name] || 0;
    return { ...values, Environment:metrics?.environment, _aws:{Timestamp:time,CloudWatchMetrics:[{
      Namespace:"Bench", Dimensions:[["Environment"]],
      Metrics:cloudMetrics.filter(name=>Object.hasOwn(values,name)).map(Name=>({Name})),
    }]}};
  }
  let timer, stopped = false;
  async function report() {
    try {
      const ready = await runnerHealthy().catch(() => false);
      if (stopped) return;
      metrics.write(snapshot(ready));
      for (const key of Object.keys(counters)) delete counters[key];
    } catch { console.error("Aggregate metrics unavailable"); }
  }
  if (metrics) {
    timer = setInterval(report,60000).unref();
    void report();
  }
  return {count,observe,snapshot,stop() { stopped = true; clearInterval(timer); }};
}
