import { DatabaseSync } from 'node:sqlite';

const valid=n=>Number.isSafeInteger(n)&&n>=0;
const timestamp=n=>valid(n)&&n<=8640000000000000;
const fields='tools failures replies errors measured input output cacheRead cacheWrite priced reported dispatch childTokens'.split(' ');
export function cleanRuntime(d){
  if(d?.schema!==1)return;
  const out={schema:1,env:{}};
  const numeric=n=>valid(n)?n:null;
  for(const k of 'sampledAt cpu rss peakRss heap heapTotal context window compactions compactErrors requests http success limited serverErrors clientErrors replies timed totalMs textCount totalTextMs'.split(' '))out[k]=numeric(d[k]);
  const env=d.env??{};
  for(const k of ['node','pi','extension'])out.env[k]=typeof env[k]==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(env[k])?env[k]:null;
  out.env.arch=['x64','arm64','arm','ia32','riscv64','s390x','ppc64'].includes(env.arch)?env.arch:null;
  out.env.platform=['linux','win32','darwin','freebsd','openbsd','android','aix','sunos'].includes(env.platform)?env.platform:null;
  const list=(v,n)=>Array.isArray(v)?v.slice(0,n).filter(x=>timestamp(x?.at)):[];
  out.recent=list(d.recent,32).map(x=>({at:x.at,ms:numeric(x.ms),textMs:numeric(x.textMs),input:numeric(x.input),output:numeric(x.output),
    reason:['stop','length','toolUse','error','aborted'].includes(x.reason)?x.reason:'unknown'}));
  out.statuses=list(d.statuses,32).filter(x=>valid(x.status)&&x.status>=100&&x.status<=599).map(x=>({at:x.at,status:x.status}));
  out.samples=list(d.samples,36).filter(x=>valid(x.cpu)&&valid(x.rss)).map(x=>({at:x.at,cpu:x.cpu,rss:x.rss}));
  return out;
}
function snapshot(s){
  const usage={};
  for(const k of fields)if(valid(s.usage?.[k]))usage[k]=s.usage[k];
  if(usage.priced&&Number.isFinite(s.usage.cost)&&s.usage.cost>0)usage.cost=s.usage.cost;
  return {start:s.start,seen:s.seen,closed:s.closed===true,history:s.history===true,usage,runtime:cleanRuntime(s.runtime)};
}
function category(r){
  if(r.issue==='timeout')return '超时';
  if(r.state==='cancelled')return '中断';
  if(['aborted','stopped','failed','error'].includes(r.agent))return '子任务异常';
  if(r.state==='error')return '工具失败';
  return Number.isInteger(r.code)&&r.code!==0?'非零退出码':null;
}
function summarize(run,rows){
  const durations=[], groups=new Map(), events=[];
  let busy=0,sum=0,until=run.start,last=null,open=0,historyCount=0,invalid=0,cancelled=0;
  for(const r of rows){
    const at=r.finish??r.begin;
    if(r.state==='cancelled')cancelled++;
    if(!r.history)last=Math.max(last??0,at);
    if(r.finish===null)open++;
    else if(r.history)historyCount++;
    else if(r.finish>=r.begin){
      const ms=r.finish-r.begin;
      durations.push(ms);sum+=ms;
      busy+=Math.max(0,Math.min(run.seen,r.finish)-Math.max(until,r.begin));
      until=Math.max(until,r.finish);
    }else invalid++;
    if(r.issue){
      const group=groups.get(r.issue)??{name:r.issue,count:0,first:at,last:at};
      group.count++;group.first=Math.min(group.first,at);group.last=Math.max(group.last,at);
      groups.set(r.issue,group);
    }
    events.push({seq:r.seq,at,state:r.state,issue:r.issue,history:!!r.history,
      ms:!r.history&&r.finish!==null&&r.finish>=r.begin?r.finish-r.begin:null});
  }
  durations.sort((a,b)=>a-b);
  const quantile=q=>durations[Math.ceil(q*durations.length)-1]??null;
  const finished=rows.length-open;
  return {...run,finished,open,last,busy,sum,timed:durations.length,historyCount,invalid,cancelled,
    gap:valid(run.usage.tools)?run.usage.tools-finished:null,
    p50:quantile(.5),p95:quantile(.95),p99:quantile(.99),max:quantile(1),
    groups:[...groups.values()].sort((a,b)=>b.count-a.count),
    events:events.sort((a,b)=>b.at-a.at).slice(0,50)};
}

export class Journal {
  constructor(path=':memory:'){
    const db=this.db=new DatabaseSync(path);
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS windows_v1(id TEXT PRIMARY KEY, seen INTEGER, data TEXT);
      CREATE TABLE IF NOT EXISTS spans_v1(owner TEXT REFERENCES windows_v1(id) ON DELETE CASCADE,
        seq INTEGER, begin INTEGER, finish INTEGER, history INTEGER, state TEXT, issue TEXT, PRIMARY KEY(owner,seq));`);
    this.save=db.prepare(`INSERT INTO windows_v1 VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET seen=excluded.seen,
      data=json_set(excluded.data,'$.firstObserved',coalesce(json_extract(windows_v1.data,'$.firstObserved'),json_extract(excluded.data,'$.firstObserved')))
      WHERE excluded.seen>=seen`);
    this.add=db.prepare(`INSERT INTO spans_v1 VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner,seq) DO UPDATE SET
      finish=excluded.finish,state=excluded.state,issue=excluded.issue WHERE finish IS NULL AND excluded.finish IS NOT NULL`);
    this.trim=db.prepare('DELETE FROM spans_v1 WHERE owner=? AND seq < (SELECT seq FROM spans_v1 WHERE owner=? ORDER BY seq DESC LIMIT 1 OFFSET 9999)');
    this.read=db.prepare('SELECT seq,begin,finish,history,state,issue FROM spans_v1 WHERE owner=? ORDER BY begin');
    this.cache=new Map();
  }
  record(s,firstObserved=Date.now()){
    if(!timestamp(s.start)||!timestamp(s.seen)||s.start>s.seen||!/^[a-f0-9-]{36}$/.test(s.id))throw Error('Invalid observation');
    this.db.exec('BEGIN');
    try{
      this.save.run(s.id,s.seen,JSON.stringify({...snapshot(s),firstObserved}));
      for(const r of s.rows){
        if(!valid(r.id)||!timestamp(r.start)||!['running','ok','error','cancelled'].includes(r.state))continue;
        if(r.state!=='running'&&!timestamp(r.end))continue;
        this.add.run(s.id,r.id,r.start,r.state==='running'?null:r.end,Number(!!r.historical),r.state,category(r));
      }
      this.trim.run(s.id,s.id);
      this.db.exec('DELETE FROM windows_v1 WHERE id IN (SELECT id FROM windows_v1 ORDER BY seen DESC LIMIT -1 OFFSET 40);COMMIT');
      this.cache.delete(s.id);
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  reports(){
    const runs=this.db.prepare('SELECT id,data FROM windows_v1 ORDER BY seen DESC').all();
    for(const key of this.cache.keys())if(!runs.some(r=>r.id===key))this.cache.delete(key);
    return runs.map(({id,data})=>{
      if(!this.cache.has(id))this.cache.set(id,summarize({id,...JSON.parse(data)},this.read.all(id)));
      return this.cache.get(id);
    });
  }
  remove(id){this.db.prepare('DELETE FROM windows_v1 WHERE id=?').run(id);this.cache.delete(id);}
  close(){this.db.close();}
}
