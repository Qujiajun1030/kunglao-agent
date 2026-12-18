// Only these fields may cross the local HTTP boundary. Agent ids stay in memory.
export type ActivityRow = {
  id: number; tool: string; target: string; start: number; end?: number;
  state: 'running' | 'ok' | 'error' | 'cancelled'; code?: number;
  historical?: boolean; issue?: string; agent?: string; task?: number;
  toolUses?: number; totalTokens?: number; durationMs?: number; turnCount?: number;
};
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const states = new Set(['queued','running','completed','background','aborted','stopped','error','steered','failed']);
export function applyDetails(row: ActivityRow, data: any) {
  if (!data) return;
  if (Number.isSafeInteger(data.exitCode)) row.code = data.exitCode;
  if (data.timedOut === true || data.timeout === true) row.issue = 'timeout';
  if (row.tool !== 'Agent') return;
  if (states.has(data.status)) row.agent = data.status;
  for (const key of ['toolUses','totalTokens','durationMs','turnCount'] as const)
    if (valid(data[key])) row[key] = data[key];
}

function totals(id:number, start:number) {
  return {id,start,last:start,tools:0,failures:0,replies:0,measured:0,errors:0,input:0,output:0,
    cacheRead:0,cacheWrite:0,priced:0,cost:0,dispatch:0,completed:0,failed:0,background:0,receipts:0,
    childTools:0,childTokens:0,reported:0,finish:'waiting'};
}
type Totals = ReturnType<typeof totals>;
export function monitorStats(rows: ActivityRow[]) {
  const agents = new Map<string, ActivityRow>();
  const usage = totals(0,0);
  const tasks: Totals[] = [];
  let serial=0;
  const owners = new WeakMap<ActivityRow,Totals>();
  function begin(time:number) {
    const t=totals(++serial,time);
    tasks.unshift(t);
    if(tasks.length>48) tasks.pop();
    return t;
  }
  function assign(row:ActivityRow) {
    const t=tasks[0] ?? begin(row.start);
    owners.set(row,t);
    if(row.id) row.task=t.id;
  }
  function countAgent(t:Totals,row:ActivityRow) {
    if(row.agent==='completed') t.completed++;
    if(row.state==='error'||['failed','error','aborted','stopped'].includes(row.agent??'')) t.failed++;
    if(valid(row.totalTokens)){ t.reported++;t.childTokens+=row.totalTokens; }
    t.childTools+=row.toolUses??0;
  }
  function result(row: ActivityRow, data: any) {
    applyDetails(row, data);
    if(!owners.has(row)) assign(row);
    for(const t of [usage,owners.get(row)!]) {
      t.last=Math.max(t.last,row.end??row.start??0);
      t.tools++;
      if(row.state==='error') t.failures++;
      if(row.tool==='Agent') {
        t.dispatch++;
        if(row.agent==='background') t.background++;
        else countAgent(t,row);
      }
    }
    if (row.tool === 'Agent' && row.agent==='background' && typeof data?.agentId === 'string') {
      if(agents.size>=1024) agents.delete(agents.keys().next().value!);
      agents.set(data.agentId, row);
    }
  }
  function message(m: any) {
    const time=valid(m?.timestamp)?m.timestamp:Date.now();
    if(m?.role==='user') begin(time);
    if (m?.role === 'assistant') {
      for(const t of [usage,tasks[0]??begin(time)]) {
        t.last=Math.max(time,t.last);
        t.replies++;
        t.finish=['stop','length','error','aborted','toolUse'].includes(m.stopReason)?m.stopReason:'unknown';
        if (m.stopReason === 'error') t.errors++;
        if (valid(m.usage?.input) && valid(m.usage?.output)) {
          t.measured++;
          for (const key of ['input','output','cacheRead','cacheWrite'] as const)
            if (valid(m.usage[key])) t[key] += m.usage[key];
          const cost=m.usage.cost?.total;
          if(Number.isFinite(cost)&&cost>0){t.priced++;t.cost+=cost;}
        }
      }
    } else if (m?.role === 'custom' && m.customType === 'subagent-notification') {
      const others = Array.isArray(m.details?.others) ? m.details.others : [];
      for (const item of [m.details, ...others]) {
        const row = agents.get(item?.id);
        if (!row || !['completed','failed','error','aborted','stopped'].includes(item.status)) continue;
        agents.delete(item.id);
        applyDetails(row, item);
        for(const t of [usage,owners.get(row)!]) {
          t.receipts++;countAgent(t,row);
          if(valid(m.timestamp)) t.last=Math.max(t.last,m.timestamp);
        }
      }
    }
  }
  function restore(entries: readonly any[], makeTarget: (name:string,args:unknown)=>string) {
    const calls = new Map<string, any>();
    let id = 0;
    for (const entry of entries) {
      const m = entry.type === 'message' ? entry.message : entry.type === 'custom_message' ? {...entry,role:'custom',timestamp:Date.parse(entry.timestamp)} : null;
      if (!m) continue;
      message(entry.timestamp && Number.isFinite(Date.parse(entry.timestamp)) ? {...m,timestamp:Date.parse(entry.timestamp)} : m);
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        for (const part of m.content) if (part.type === 'toolCall') calls.set(part.id, part);
      }
      if (m.role !== 'toolResult' || !valid(m.timestamp)) continue;
      const call = calls.get(m.toolCallId);
      calls.delete(m.toolCallId);
      // A saved result has a timestamp, not a reliable tool start time.
      const tool = typeof m.toolName === 'string' ? m.toolName.slice(0,100) : 'unknown';
      const row: ActivityRow = {id:++id, tool, target:makeTarget(tool,call?.arguments),
        start:m.timestamp,end:m.timestamp,historical:true,state:m.isError?'error':'ok'};
      rows.unshift(row);
      if (rows.length > 300) rows.pop();
      result(row,m.details);
    }
    return id;
  }
  return { usage, tasks, assign, message, result, restore };
}
