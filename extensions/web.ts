import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import { skillSummary } from "./lib/skill-summary.ts";
import { runtimeObservations } from './lib/runtime-observations.ts';
import { monitorStats, applyDetails, type ActivityRow as Row } from './lib/monitor-stats.ts';
const address = "http://127.0.0.1:42732";
const clean = (v: unknown) =>
  typeof v === "string" ? v.replace(/\p{C}/gu, "").slice(0, 100) : "";
function target(name: string, args: unknown) {
  const input = args as { path?: unknown; subagent_type?: unknown } | undefined;
  if (name === "Agent") return clean(input?.subagent_type);
  if (!["read", "edit", "write", "find", "grep", "ls"].includes(name))
    return "";
  const path = input?.path;
  return typeof path === "string" && !/[?=#]/.test(path)
    ? clean(path.split(/[\\/]/).at(-1))
    : "";
}
export default function web(pi: ExtensionAPI) {
  let meter: ReturnType<typeof runtimeObservations> | undefined;
  function sample(ctx:ExtensionContext){
    if(!meter)return;
    let context;
    try {context=ctx.getContextUsage();} catch { /* Context estimates are optional. */ }
    try {meter.sample(context);} catch { /* Sampling must not interrupt sharing. */ }
  }
  let stats: ReturnType<typeof monitorStats> | undefined;
  let session:
    | {
        id: string;
        start: number;
        project: string;
        phase: string;
        rows: Row[];
        usage: ReturnType<typeof monitorStats>['usage'];
        tasks: ReturnType<typeof monitorStats>['tasks'];
        history: boolean;
        builtins: string[];
        skills?: Awaited<ReturnType<typeof skillSummary>>;
        closed?: boolean;
      }
    | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let count = 0;
  const active = new Map<string, Row>();
  let sending: Promise<boolean> = Promise.resolve(true);
  function send(remove = false) {
    if (!session) return Promise.resolve(false);
    const snapshot = {...session,rows:session.rows.slice(),runtime:meter?.data};
    let body = JSON.stringify(remove ? { id: session.id, remove } : snapshot);
    while(body.length>179000 && snapshot.rows.length){
      snapshot.rows.splice(-20);
      body=JSON.stringify(snapshot);
    }
    sending = sending.then(async () => {
      try {
        return (
          await fetch(address + "/snapshot", {
            method: "POST",
            headers: { "x-kunglao": "pi" },
            body,
            signal: AbortSignal.timeout(1200),
            redirect: "error",
          })
        ).ok;
      } catch {
        return false;
      }
    });
    return sending;
  }
  function cancel() {
    for (const row of active.values()) {
      row.state = "cancelled";
      row.end = Date.now();
    }
    active.clear();
  }
  function close(remove: boolean) {
    clearInterval(heartbeat);
    cancel();
    if (session) session.closed = true;
    const done = send(remove);
    meter=undefined;
    session = undefined;
    stats = undefined;
    count = 0;
    return done;
  }
  function notice(ctx: ExtensionContext, msg: string) {
    if (ctx.hasUI) ctx.ui.notify(msg, "info");
    else console.error(msg);
  }
  pi.registerCommand("kunglao-web", {
    description: "共享活动摘要，history 包含当前分支历史，off 停止并移除当前会话",
    handler: async (args, ctx) => {
      if (args.trim() === "off") {
        await close(true);
        notice(ctx, "已停止共享");
        return;
      }
      const history = args.trim() === 'history';
      if (history && session && !session.history) {
        notice(ctx, '当前仅共享实时数据。要改为含历史的会话，请先 /kunglao-web off，再 /kunglao-web history。');
        return;
      }
      const rows: Row[] = [];
      if (!session) {
        try{meter=runtimeObservations();sample(ctx);}catch{meter=undefined;}
        stats = monitorStats(rows);
        if (history) count = stats.restore(ctx.sessionManager.getBranch(), target);
      }
      session ??= {
        id: randomUUID(),
        project: clean(basename(ctx.cwd)),
        start: Date.now(),
        phase: "就绪",
        rows, history, usage: stats!.usage, tasks: stats!.tasks,
        builtins: pi.getCommands().map(c=>c.name).filter(n=>/^skill:kunglao-agent(?:-(?:analysis|help|init|resume|upgrade))?$/.test(n)).map(n=>n.slice(6)),
      };
      const sharing = session;
      const refreshSkills = async () => {
        sharing.skills = await skillSummary(ctx.cwd, pi).catch(() => ({
          items: [],
          partial: true,
        }));
      };
      await refreshSkills();
      if (!(await send())) {
        const child = spawn(
          process.execPath,
          [fileURLToPath(new URL("../monitor/server.mjs", import.meta.url))],
          { detached: true, stdio: "ignore", windowsHide: true },
        );
        child.on("error", () => {});
        child.unref();
        await delay(600);
        if (!(await send())) {
          await close(true);
          notice(ctx, "浏览器服务不可用，请检查端口 42732");
          return;
        }
      }
      clearInterval(heartbeat);
      heartbeat = setInterval(async () => {
        if(session!==sharing)return;
        sample(ctx);
        await refreshSkills();
        if (session === sharing) void send();
      }, 5000);
      heartbeat.unref();
      notice(ctx, `活动监视器 ${address}`);
    },
  });
  pi.on("session_shutdown", async (_,ctx) => {
    sample(ctx);
    if (session) await close(false);
  });
  pi.on("agent_start", () => {
    if (session) {
      session.phase = "模型处理中";
      void send();
    }
  });
  pi.on('before_provider_request',()=>{meter?.request();});
  pi.on('after_provider_response',e=>{meter?.response(e.status);});
  pi.on('session_compact',()=>{if(meter)meter.data.compactions++;});
  pi.on('session_compact_failed',()=>{if(meter)meter.data.compactErrors++;});
  pi.on('message_update',e=>{
    if(meter&&e.message.role==='assistant'&&e.assistantMessageEvent.type==='text_delta')meter.firstText(e.message.timestamp);
  });
  pi.on('message_end', e => {
    if(e.message.role==='assistant')meter?.finish(e.message);
    stats?.message(e.message);
  });
  pi.on('tool_execution_update', e => {
    const row = active.get(e.toolCallId);
    if (row?.tool === 'Agent') applyDetails(row, e.partialResult?.details);
  });
  pi.on("tool_execution_start", (e) => {
    if (!session || active.has(e.toolCallId)) return;
    const row: Row = {
      id: ++count,
      tool: clean(e.toolName),
      target: target(e.toolName, e.args),
      start: Date.now(),
      state: "running",
    };
    stats?.assign(row);
    active.set(e.toolCallId, row);
    session.rows.unshift(row);
    if (session.rows.length > 300) session.rows.pop();
    void send();
  });
  pi.on("tool_execution_end", (e) => {
    const row = active.get(e.toolCallId);
    if (!row) return;
    active.delete(e.toolCallId);
    row.state = e.isError ? "error" : "ok";
    row.end = Date.now();
    stats?.result(row,e.result?.details);
    void send();
  });
  pi.on("agent_before_settle", (e) => {
    if (session) {
      session.phase = e.outcome === "error" ? "模型出错" : "收尾检查";
      void send();
    }
  });
  pi.on("agent_settled", (e) => {
    if (session) {
      cancel();
      if (e.aborted) session.phase = "已取消";
      else if (session.phase !== "模型出错") session.phase = "本轮结束";
      void send();
    }
  });
}
