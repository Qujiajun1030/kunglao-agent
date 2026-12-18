import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { _workspaceRootForTest as workspaceRoot } from './kunglao-hooks.ts';

const key = 'kunglao-activity';
type Item = { label: string; start: number; end?: number; state: 'running' | 'ok' | 'error' | 'cancelled' };
const colors = {running:'accent', ok:'success', error:'error', cancelled:'warning'} as const;
const marks = {running:'›', ok:'✓', error:'×', cancelled:'–'};
const clean = (s:string) => Array.from(s.replace(/\p{C}/gu,'')).slice(0,32).join('');
const duration = (ms:number) => ms < 1000 ? `${Math.round(ms)}ms` : `${(ms/1000).toFixed(1)}s`;

function describe(name:string, args:unknown) {
  const input = args as {path?:unknown;subagent_type?:unknown} | undefined;
  if (['read','write','edit','find','grep','ls'].includes(name) && typeof input?.path==='string') {
    const file = input.path.split(/[\\/]/).at(-1);
    if (file && !/[?=#]/.test(file)) return `${name}  ${clean(file)}`;
  }
  if (name==='Agent' && typeof input?.subagent_type==='string') return `Agent  ${clean(input.subagent_type)}`;
  return clean(name);
}

export default function activity(pi: ExtensionAPI) {
  const pending = new Map<string,Item>();
  let history: Item[] = [];
  let mode: 'off'|'compact'|'expanded' = 'off';
  let phase = '就绪';
  let calls = 0, failures = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function stopClock() {
    clearInterval(timer);
    timer = undefined;
  }
  function clear() {
    stopClock();
    pending.clear();
    history = [];
    calls = failures = 0;
    phase = '就绪';
  }
  function render(ctx: ExtensionContext) {
    if (!ctx.hasUI || mode==='off') return;
    const {theme} = ctx.ui;
    const now = Date.now();
    const limit = mode==='expanded' ? 9 : 3;
    const active = [...pending.values()];
    const rows = [...active, ...history].slice(0,limit);
    const title = active.length ? `${active.length} 项执行中` : phase;
    const lines = [theme.fg('accent','KUNGLAO') + `  ${title}  ` + theme.fg('dim',`${calls} 次调用`) +
      (failures ? theme.fg('error',`  ${failures} 次失败`) : '')];
    for (const item of rows) {
      const time = new Date(item.start).toTimeString().slice(0,8);
      lines.push(theme.fg('dim',time+'  ') + theme.fg(colors[item.state],marks[item.state]+' '+item.label) +
        theme.fg('dim','  '+duration(Math.max(0,(item.end??now)-item.start))));
    }
    ctx.ui.setWidget(key,lines);
    if (!pending.size) stopClock();
    else if (!timer) {
      timer = setInterval(()=>render(ctx),1000);
      timer.unref();
    }
  }
  function finish(item:Item) {
    history.unshift(item);
    history.length = Math.min(history.length,9);
  }
  pi.on('session_start',(_,ctx)=>{
    clear();
    mode = ctx.hasUI && workspaceRoot(ctx.cwd) ? 'compact' : 'off';
    render(ctx);
  });
  pi.on('session_shutdown',(_,ctx)=>{
    clear();
    if(ctx.hasUI && mode!=='off') ctx.ui.setWidget(key,undefined);
    mode='off';
  });
  pi.on('agent_start',(_,ctx)=>{phase='模型处理中';render(ctx)});
  pi.on('tool_execution_start',(e,ctx)=>{
    if(mode==='off'||pending.has(e.toolCallId)) return;
    pending.set(e.toolCallId,{label:describe(e.toolName,e.args),start:Date.now(),state:'running'});
    calls++;
    render(ctx);
  });
  pi.on('tool_execution_end',(e,ctx)=>{
    if(mode==='off') return;
    const item=pending.get(e.toolCallId);
    if(!item) return;
    pending.delete(e.toolCallId);
    item.end=Date.now();
    item.state=e.isError?'error':'ok';
    if(e.isError){
      failures++;
      const code=e.result?.details?.exitCode;
      if(Number.isInteger(code)) item.label+=`  exit ${code}`;
    }
    finish(item);
    render(ctx);
  });
  pi.on('agent_before_settle',(event,ctx)=>{
    phase=event.outcome==='error'?'模型出错':'收尾检查';
    render(ctx);
  });
  pi.on('agent_settled',(e,ctx)=>{
    for(const item of pending.values()) finish({...item,state:'cancelled',end:Date.now()});
    pending.clear();
    if(e.aborted) phase='已取消';
    else if(phase!=='模型出错') phase='本轮结束';
    render(ctx);
  });
  pi.registerCommand('kunglao-trace',{
    description:'活动面板：展开或收起，on 开启，off 停止并清空',
    handler:async(args,ctx)=>{
      if(!ctx.hasUI) return;
      const action=args.trim();
      if(action==='off'){
        clear();mode='off';ctx.ui.setWidget(key,undefined);return;
      }
      if(action && action!=='on') {ctx.ui.notify('/kunglao-trace [on|off]','info');return;}
      mode=action==='on'||mode==='expanded'?'compact':'expanded';
      render(ctx);
    },
  });
}
