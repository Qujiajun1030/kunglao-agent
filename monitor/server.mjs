import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

const host = "127.0.0.1";
const preview=process.argv.includes('--preview');
const port = preview?42733:42732;
const file=preview?undefined:process.env.KUNGLAO_MONITOR_DB;
let journal,storage='memory',faults=0,lastWrite=null;
try{
  const {Journal}=await import('./journal.mjs');
  try{
    if(file&&!isAbsolute(file))throw Error();
    journal=new Journal(file||':memory:');
    if(file)storage='disk';
  }catch{faults++;journal=new Journal();}
}catch{storage='unavailable';faults++;}
function observe(s){
  if(!journal)return;
  try{
    if(s.remove)journal.remove(s.id);
    else journal.record(s);
    lastWrite=Date.now();
  }catch{faults++;}
}
let cpu=process.cpuUsage(),tick=performance.now();
const resources=[];
setInterval(()=>{
  const next=process.cpuUsage(), stamp=performance.now();
  const pct=(next.user+next.system-cpu.user-cpu.system)/((stamp-tick)*10);
  const {rss,heapUsed}=process.memoryUsage();
  resources.push({at:Date.now(),rss,heapUsed,cpu:Math.round(pct*10)/10,lag:Math.max(0,Math.round(stamp-tick-5000))});
  cpu=next;tick=stamp;
  if(resources.length>360)resources.shift();
},5000).unref();
const sessions = new Map();
const assets = new Map(
  ["index.html", "style.css", "app.js", "icons.js"].map((file) => [
    file === "index.html" ? "/" : "/" + file,
    [
      readFileSync(new URL(file, import.meta.url)),
      file.endsWith("html")
        ? "text/html"
        : file.endsWith("css")
          ? "text/css"
          : "text/javascript",
    ],
  ]),
);
const server = createServer(async (req, res) => {
  const end = (status, body = "", type = "text/plain") => {
    res.writeHead(status, {
      "Content-Type": type + "; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy":
        "default-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'",
    });
    res.end(body);
  };
  if (
    req.headers.host !== `${host}:${port}` ||
    (req.headers.origin && req.headers.origin !== `http://${host}:${port}`)
  )
    return end(403);
  if (req.method === "GET") {
    const asset = assets.get(req.url);
    if (asset) return end(200, ...asset);
    if(req.url==='/diagnostics'){
      let runs=[];
      try{runs=journal?.reports()??[];}catch{faults++;}
      return end(200,JSON.stringify({version:1,storage,preview,faults,lastWrite,resources,runs,
        runtime:{node:process.version,platform:process.platform,arch:process.arch}}),'application/json');
    }
    if(preview&&req.url==='/sessions'){
      try{
        const res=await fetch('http://127.0.0.1:42732/sessions',{redirect:'error',signal:AbortSignal.timeout(1800)});
        if(!res.ok)throw Error();
        const data=await res.json();
        for(const s of data)if(sessions.get(s.id)!==s.seen){observe(s);sessions.set(s.id,s.seen);}
        for(const id of sessions.keys())if(!data.some(s=>s.id===id)){observe({id,remove:true});sessions.delete(id);}
        return end(200,JSON.stringify(data),'application/json');
      }catch{return end(503);}
    }
    if (req.url === "/sessions")
      return end(
        200,
        JSON.stringify([...sessions.values()]),
        "application/json",
      );
    return end(404);
  }
  if (
    preview || req.method !== "POST" ||
    req.url !== "/snapshot" ||
    req.headers["x-kunglao"] !== "pi" ||
    req.headers.origin
  )
    return end(403);
  try {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 180000) return end(413);
    }
    const s = JSON.parse(body);
    if (!/^[a-f0-9-]{36}$/.test(s.id) || typeof s.id !== "string")
      return end(400);
    if (s.remove) {
      sessions.delete(s.id);
      observe(s);
      return end(204);
    }
    if (
      !Array.isArray(s.rows) ||
      s.rows.length > 300 ||
      typeof s.project !== "string" ||
      typeof s.phase !== "string" ||
      !Number.isFinite(s.start)
    )
      return end(400);
    for (const r of s.rows) {
      if (
        !Number.isInteger(r.id) ||
        typeof r.tool !== "string" ||
        typeof r.target !== "string" ||
        !Number.isFinite(r.start) ||
        !["running", "ok", "error", "cancelled"].includes(r.state) ||
        (r.state !== "running" && !Number.isFinite(r.end))
      )
        return end(400);
    }
    sessions.set(s.id, { ...s, seen: Date.now() });
    observe(sessions.get(s.id));
    if (sessions.size > 12) {
      const oldest = [...sessions.values()].sort((a, b) => a.seen - b.seen)[0];
      sessions.delete(oldest.id);
    }
    end(204);
  } catch {
    end(400);
  }
});
server.listen(port, host, () =>
  console.log(`Kunglao Monitor http://${host}:${port}`),
);
