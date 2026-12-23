import {readFileSync, realpathSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {performance} from 'node:perf_hooks';

function version(file:URL|string, name:string) {
  try {
    const pkg=JSON.parse(readFileSync(file,'utf8'));
    if(pkg.name===name && typeof pkg.version==='string' && /^\d+\.\d+\.\d+$/.test(pkg.version))return pkg.version;
  } catch { /* Packaged binaries may have no readable package metadata. */ }
  return null;
}

function piVersion(){
  try{
    const dist=dirname(realpathSync(process.argv[1]));
    return version(join(dist,'..','package.json'),'@earendil-works/pi-coding-agent');
  }catch{return null;}
}

type Context={tokens:number|null,contextWindow:number};
type Reply={timestamp:number,durationMs?:number,stopReason:string,usage?:{input:number,output:number}};
type Sample={at:number,ms:number|null,textMs:number|null,reason:string,input:number|null,output:number|null};
const count=(n?:number)=>n!==undefined&&Number.isSafeInteger(n)&&n>=0?n:null;

// No raw messages, model names, request payloads, response headers or file paths.
export function runtimeObservations(){
  let cpu=process.cpuUsage(),tick=performance.now();
  const first=new Map<number,number>();
  const memory=process.memoryUsage();
  const data={
    schema:1,env:{pi:piVersion(),node:process.versions.node,platform:process.platform,arch:process.arch,
      extension:version(new URL('../../package.json',import.meta.url),'kunglao-agent-pi')},
    sampledAt:Date.now(),cpu:null as number|null,rss:memory.rss,peakRss:memory.rss,heap:memory.heapUsed,
    heapTotal:memory.heapTotal,context:null as number|null,window:null as number|null,
    compactions:0,compactErrors:0,requests:0,http:0,success:0,limited:0,serverErrors:0,clientErrors:0,
    replies:0,timed:0,totalMs:0,textCount:0,totalTextMs:0,recent:[] as Sample[],
    statuses:[] as {at:number,status:number}[],samples:[] as {at:number,cpu:number,rss:number}[]
  };
  function sample(context?:Context){
    const next=process.cpuUsage(),stamp=performance.now(),mem=process.memoryUsage();
    data.rss=mem.rss;data.peakRss=Math.max(data.peakRss,mem.rss);
    data.heap=mem.heapUsed;data.heapTotal=mem.heapTotal;data.sampledAt=Date.now();
    data.context=count(context?.tokens??undefined);data.window=count(context?.contextWindow);
    if(stamp-tick<1000)return;
    // CPU microseconds divided by elapsed milliseconds gives tenths of one percent.
    data.cpu=Math.max(0,Math.round((next.user+next.system-cpu.user-cpu.system)/(stamp-tick)));
    cpu=next;tick=stamp;
    data.samples.push({at:data.sampledAt,cpu:data.cpu,rss:data.rss});
    if(data.samples.length>36)data.samples.shift();
  }
  function response(status:number){
    if(!Number.isInteger(status)||status<100||status>599)return;
    data.http++;
    if(status>=500)data.serverErrors++;
    else if(status>=400)data.clientErrors++;
    else if(status>=200&&status<300)data.success++;
    if(status===429)data.limited++;
    data.statuses.unshift({at:Date.now(),status});
    if(data.statuses.length>32)data.statuses.pop();
  }
  function firstText(start:number,at=Date.now()){
    if(count(start)===null||at<start||first.has(start))return;
    if(first.size>=32)first.delete(first.keys().next().value!);
    first.set(start,at-start);
  }
  function finish(m:Reply){
    const ms=m.durationMs!=null&&Number.isFinite(m.durationMs)&&m.durationMs>=0?count(Math.round(m.durationMs)):null;
    const textMs=first.get(m.timestamp)??null;
    first.delete(m.timestamp);
    data.replies++;
    if(ms!==null){data.timed++;data.totalMs+=ms;}
    if(textMs!==null){data.textCount++;data.totalTextMs+=textMs;}
    const reason=['stop','length','toolUse','error','aborted'].includes(m.stopReason)?m.stopReason:'unknown';
    data.recent.unshift({at:count(m.timestamp)??Date.now(),ms,textMs,reason,input:count(m.usage?.input),output:count(m.usage?.output)});
    if(data.recent.length>32)data.recent.pop();
  }
  return {data,sample,response,firstText,finish,request(){data.requests++;}};
}
