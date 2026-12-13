/**
 * kunglao-hooks.ts — Pi bridge for kunglao-agent's Claude Code hook subsystem.
 *
 * kunglao-agent (upstream: amd2g2zz/kunglao-agent, AGPL-3.0) enforces its
 * convergence loop with 29 Python hook scripts wired through Claude Code's
 * .claude/settings.json event hooks (PreToolUse / PostToolUse / Stop /
 * SessionStart / UserPromptSubmit / SubagentStop / PreCompact). This
 * extension re-hosts that enforcement on Pi by translating Pi's lifecycle
 * events into the Claude Code hook protocol and spawning the unchanged
 * Python hooks with their documented stdin payloads.
 *
 * Contract (mirrors upstream docs):
 *   - PreToolUse hooks run BEFORE the tool executes. permissionDecision
 *     "deny" (or rc=2 without an allow) blocks the call; additionalContext
 *     is archived locally and sent as a Pi custom message.
 *   - PostToolUse hooks run AFTER the tool completes; ledger writers, never
 *     blocking.
 *   - Stop hooks (completion_gate, workguard_gate) run on agent_before_settle and
 *     write <ws>/.kunglao/stop-gate-result.json.
 *   - The extension is inert outside a kunglao workspace (cwd must contain
 *     claim-register.yaml or task_spec.yaml, or KUNGLAO_WS is set).
 *   - Activation (.hook_state.json, 30-min TTL) is delegated to the
 *     unchanged hook_activation.py — this extension calls it with --renew
 *     on session start so there is exactly one writer.
 *
 * Tool-name translation (Claude Code matcher -> Pi tool):
 *   Agent -> "Agent" (picc-subagents)   Bash -> bash|powershell
 *   Read/Glob/Grep -> read/glob/grep   Edit|Write|MultiEdit -> edit|write
 *   Skill -> the /skill: input event  mcp__<server>__<tool> -> verbatim
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { recordStop, verdict } from './lib/settlement.ts';
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));
/** Package root: this file lives at <root>/extensions/kunglao-hooks.ts. */
const PKG_ROOT = resolve(EXT_DIR, "..");

/** Claude Code-shaped hook rows, transcribed from
 *  scripts/wire_up_settings.py WIRE_UP_HOOK_WIRING (the single registry). */
type Row = { event: "PreToolUse" | "PostToolUse"; matcher: string; file: string };
const PRE_ROWS: Row[] = [
  { event: "PreToolUse", matcher: "Agent", file: "env_check_gate.py" },
  { event: "PreToolUse", matcher: "Agent", file: "worker_budget.py" },
  { event: "PreToolUse", matcher: "Agent", file: "dispatch_gate.py" },
  { event: "PreToolUse", matcher: "Agent", file: "recall_inject.py" },
  { event: "PreToolUse", matcher: "Bash", file: "heartbeat_touch.py" },
  { event: "PreToolUse", matcher: "Bash", file: "orchestrator_tool_guard.py" },
  { event: "PreToolUse", matcher: "mcp__ghidra__.*|mcp__x64dbg__.*|mcp__frida__.*", file: "orchestrator_tool_guard.py" },
  { event: "PreToolUse", matcher: "Edit|Write|MultiEdit", file: "write_guard.py" },
  { event: "PreToolUse", matcher: "Bash", file: "write_guard.py" },
  { event: "PreToolUse", matcher: "Read|Glob|Grep|Bash|Agent", file: "rt_read_barrier.py" },
  { event: "PreToolUse", matcher: "Edit|Write|MultiEdit", file: "evidence_pin_guard.py" },
  { event: "PreToolUse", matcher: "Bash", file: "evidence_pin_guard.py" },
  { event: "PreToolUse", matcher: "Skill", file: "skill_cue_gate.py" },
];
const POST_ROWS: Row[] = [
  { event: "PostToolUse", matcher: "Agent", file: "worker_budget.py" },
  { event: "PostToolUse", matcher: "Agent", file: "worker_pulse.py" },
  { event: "PostToolUse", matcher: "Agent", file: "state_anchor.py" },
  { event: "PostToolUse", matcher: "Bash", file: "violation_capture.py" },
  { event: "PostToolUse", matcher: "Bash", file: "bash_fact_guard.py" },
  { event: "PostToolUse", matcher: "Edit|Write|MultiEdit|Agent", file: "cost_input_capture.py" },
  { event: "PostToolUse", matcher: "Bash|Read|Glob|Grep|Edit|Write|MultiEdit|mcp__", file: "step_record_capture.py" },
];
const STOP_HOOKS = ["completion_gate.py", "workguard_gate.py"];

const WORKSPACE_MARKERS = ["claim-register.yaml", "task_spec.yaml"];

function workspaceRoot(ctxCwd: string): string | null {
  if (process.env.KUNGLAO_WS) return process.env.KUNGLAO_WS;
  for (const dir of [ctxCwd, ...ancestors(ctxCwd)]) {
    if (WORKSPACE_MARKERS.some((m) => existsSync(join(dir, m)))) return dir;
  }
  return null;
}

function ancestors(dir: string): string[] {
  const out: string[] = [];
  let cur = dir;
  for (let i = 0; i < 8 && cur !== dirname(cur); i++) {
    cur = dirname(cur);
    out.push(cur);
  }
  return out;
}

interface HookResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Spawn one Python hook with a Claude Code-shaped stdin payload. argv
 *  appends CLI arguments (e.g. hook_activation.py <ws> --renew). */
function runHook(ws: string, file: string, payload: Record<string, unknown>, timeoutMs: number, argv?: string[]): Promise<HookResult> {
  return new Promise((done) => {
    const scriptPath = file.startsWith("hooks/") || file.startsWith("scripts/") ? join(PKG_ROOT, file) : join(PKG_ROOT, "hooks", file);
    const args = ["run", "--project", PKG_ROOT, "python", scriptPath, ...(argv ?? [])];
    const child = spawn("uv", args, { cwd: ws, windowsHide: true, env: { ...process.env, KUNGLAO_RUNTIME: 'pi', PYTHONUTF8: '1' } });
    child.stdin.on('error', err => { stderr += String(err); });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.end(JSON.stringify(payload));
    const timer = setTimeout(() => {
      child.kill();
      done({ code: -1, stdout, stderr: stderr + "\n[bridge] hook timed out after " + timeoutMs + "ms (fail-open)" });
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? -1, stdout, stderr });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, stdout, stderr: stderr + `\n[bridge] spawn error: ${String(err)}` });
    });
  });
}

/** Parse the LAST stdout line that parses as JSON (hooks print one object). */
function parseHookJson(stdout: string): Record<string, unknown> | null {
  for (const line of stdout.split("\n").reverse()) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      const obj = JSON.parse(t) as Record<string, unknown>;
      if (obj && typeof obj === "object") return obj;
    } catch {
      /* keep scanning */
    }
  }
  return null;
}

function hookSpecific(parsed: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!parsed) return null;
  const hso = parsed.hookSpecificOutput;
  if (hbo_isObject(hso)) return hso as Record<string, unknown>;
  if ("additionalContext" in parsed) return parsed; // legacy top-level shape
  return null;
}
function hbo_isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function denyReason(hso: Record<string, unknown>, stderr: string): string {
  const reason = hso.permissionDecisionReason;
  if (typeof reason === "string" && reason) return reason;
  const ctx = hso.additionalContext;
  if (typeof ctx === "string" && ctx) return ctx;
  return stderr.trim() || "blocked by a kunglao hook";
}

// ---------------------------------------------------------------------------
// Matcher translation: Claude Code matcher syntax -> a test on the Pi tool
// name (or the synthetic Skill payload). Matchers are pipe groups of
// tool names or MCP globs ("mcp__ghidra__.*").
// ---------------------------------------------------------------------------
function claudeToolNameForPi(toolName: string): string {
  // The hooks key off Claude Code tool names; MCP names are identical, and
  // the builtins map below.
  switch (toolName) {
    case "bash":
    case "powershell":
      return "Bash";
    case "read":
      return "Read";
    case "glob":
      return "Glob";
    case "grep":
      return "Grep";
    case "edit":
    case "write":
      return toolName === "edit" ? "Edit" : "Write";
    case "Agent":
      return "Agent";
    default:
      return toolName; // mcp__<server>__<tool> passes through verbatim
  }
}

/** Pi tool inputs use `path`; Claude Code used `file_path` (and `pattern`
 *  placement differs). Hooks parse tool_input for paths/rules — bridge by
 *  adding Claude Code key aliases while keeping the Pi keys intact. */
function normalizeInput(piName: string, input: Record<string, unknown>): Record<string, unknown> {
  const out = { ...input };
  if (typeof out.path === "string" && out.file_path === undefined) {
    out.file_path = out.path;
  }
  return out;
}

function matcherHits(matcher: string, claudeToolName: string): boolean {
  if (!matcher) return false;
  const alternatives = matcher.split("|").map((s) => s.trim()).filter(Boolean);
  for (const alt of alternatives) {
    if (alt.includes(".*")) {
      try {
        if (new RegExp("^" + alt.replace(/\.\*/g, ".*") + "$").test(claudeToolName)) return true;
      } catch {
        /* fall through */
      }
      continue;
    }
    if (alt === claudeToolName) return true;
    // Prefix alternatives (e.g. the "mcp__" step-ledger matcher) hit every
    // tool in that namespace.
    if (claudeToolName.startsWith(alt)) return true;
  }
  return false;
}

// -----------------------------------------------------------------------------------
// Keep a diagnostic copy independent of delivery to Pi.
// -----------------------------------------------------------------------------------
function injectContext(ws: string, text: string, ctx: ExtensionContext, pi: ExtensionAPI): void {
  if (!text) return;
  pi.sendMessage({customType:'kunglao-context', content:text, display:false});
  try {
    const dir = join(ws, ".kunglao", "injected");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const path = join(dir, `${stamp}.md`);
    writeFileSync(path, text, "utf8");
    appendFileSync(join(ws, ".kunglao", "injected-index.jsonl"), JSON.stringify({ ts: stamp, path, bytes: text.length }) + "\n", "utf8");
  } catch (error) {
    ctx.ui.notify(`[kunglao] Context archive failed: ${error}`, 'warning');
  }
}

function buildPayload(phase: string, claudeToolName: string, input: Record<string, unknown>, extra: Record<string, unknown>, ws: string): Record<string, unknown> {  return {
    session_id: process.env.PI_SESSION_ID ?? "",
    transcript_path: "",
    hook_event_name: phase,
    tool_name: claudeToolName,
    tool_input: input ?? {},
    cwd: ws,
    ...extra,
  };
}

function summarizeResult(event: { content?: Array<{ type: string; text?: string }> }): string {
  const text = (event.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
  return text.length > 65536 ? text.slice(0, 65536) + "\n…[truncated by bridge]" : text;
}

export default function (pi: ExtensionAPI) {
  let sessionDir = process.cwd();
  let compactRoot: string | undefined;
  let startup = '';
  let retried = false;

  function ws(ctxCwd: string): string | null {
    return workspaceRoot(ctxCwd);
  }

  // ---- SessionStart: constitution notice + activation renewal -------------
  pi.on("session_start", async (_event, ctx) => {
    sessionDir = ctx.cwd;
    compactRoot = undefined;
    startup = '';
    retried = false;
    const root = ws(ctx.cwd);
    if (!root) return;
    try {
      const r = await runHook(root, "session_start.py", buildPayload("SessionStart", "", {}, {}, root), 15000);
      if (r.code !== 0) throw new Error(`session_start rc=${r.code}`);
      startup = r.stdout.trim();
    } catch (e) { ctx.ui.notify(`[kunglao] ${e}`, 'warning'); console.error('[kunglao]', String(e)); }
    // Single writer for .hook_state.json stays hook_activation.py (#445).
    try {
      const renewal = await runHook(root, "scripts/hook_activation.py", {}, 15000, [root, "--renew"]);
      if (renewal.code !== 0) throw new Error(`renew rc=${renewal.code}`);
    } catch (e) { ctx.ui.notify(`[kunglao] ${e}`, 'warning'); console.error('[kunglao]', String(e)); }
  });

  pi.on('before_agent_start', () => {
    retried = false;
    if (!startup) return;
    const content = startup;
    startup = '';
    return {message: {customType:'kunglao-start', content, display:false}};
  });

  // ---- UserPromptSubmit: signal capture + RT arming + skill cue gate -------
  pi.on("input", async (event, ctx) => {
    const root = ws(ctx.cwd);
    if (!root) return;
    if (typeof event.text === "string" && event.text.startsWith("/skill:")) {
      const rest = event.text.slice("/skill:".length);
      const sp = rest.indexOf(" ");
      const skill = sp === -1 ? rest : rest.slice(0, sp);
      const args = sp === -1 ? "" : rest.slice(sp + 1);
      const payload = buildPayload("UserPromptSubmit", "Skill", { skill, args }, {}, root);
      const r = await runHook(root, "skill_cue_gate.py", payload, 20000);
      const hso = hookSpecific(parseHookJson(r.stdout));
      if (hbo_isObject(hso)) {
        const deny = hso.permissionDecision === "deny";
        if (deny) {
          ctx.ui.notify(denyReason(hso as Record<string, unknown>, r.stderr), "warning");
          return { action: "handled" as const };
        }
        const ctx2 = hso.additionalContext;
        if (typeof ctx2 === "string" && ctx2) injectContext(root, ctx2, ctx, pi);
      }
      return;
    }
    for (const file of ["user_signal_capture.py", "rt_read_barrier.py"]) {
      const r = await runHook(root, file, buildPayload("UserPromptSubmit", "", { prompt: event.text }, {}, root), 15000);
      const hso = hookSpecific(parseHookJson(r.stdout));
      if (hbo_isObject(hso)) {
        const ctx2 = hso.additionalContext;
        if (typeof ctx2 === "string" && ctx2) injectContext(root, ctx2, ctx, pi);
      }
    }
  });

  // ---- PreToolUse: enforcement gates --------------------------------------
  pi.on("tool_call", async (event, ctx) => {
    const root = ws(ctx.cwd);
    if (!root) return;
    const piName = event.toolName;
    const claudeName = claudeToolNameForPi(piName);
    let input: Record<string, unknown> = {};
    if (event.input && typeof event.input === "object") {
      input = event.input as Record<string, unknown>;
    }
    input = normalizeInput(piName, input);
    for (const row of PRE_ROWS) {
      if (!matcherHits(row.matcher, claudeName)) continue;
      const r = await runHook(root, row.file, buildPayload("PreToolUse", claudeName, input, {}, root), 30000);
      const parsed = parseHookJson(r.stdout);
      const hso = hookSpecific(parsed);
      if (hbo_isObject(hso)) {
        const deny = hso.permissionDecision === "deny" || (r.code === 2 && hso.permissionDecision !== "allow");
        if (deny) {
          return { block: true, reason: denyReason(hso as Record<string, unknown>, r.stderr), terminate: false };
        }
        const addCtx = hso.additionalContext;
        if (typeof addCtx === "string" && addCtx) injectContext(root, addCtx, ctx, pi);
      } else if (r.code === 2) {
        return { block: true, reason: r.stderr.trim() || `blocked by kunglao hook ${row.file}` };
      } else if (r.code !== 0 && r.code > 0) {
        process.stderr.write(`[kunglao-bridge] ${row.file} rc=${r.code} (fail-open, see runs/)\n`);
      }
    }
  });

  // ---- PostToolUse: ledger writers ----------------------------------------
  pi.on("tool_result", async (event, ctx) => {
    const root = ws(ctx.cwd);
    if (!root) return;
    const piName = event.toolName;
    const claudeName = claudeToolNameForPi(piName);
    let input: Record<string, unknown> = {};
    if (event.input && typeof event.input === "object") input = event.input as Record<string, unknown>;
    input = normalizeInput(piName, input);
    const response = summarizeResult(event as never);
    for (const row of POST_ROWS) {
      if (!matcherHits(row.matcher, claudeName)) continue;
      const payload = buildPayload("PostToolUse", claudeName, input, { tool_response: response }, root);
      const r = await runHook(root, row.file, payload, 45000); // capture hooks: awaited for ordering
      if (r.code === 2) {
        process.stderr.write(`[kunglao-bridge] post-hook ${row.file} rc=2 (ledger hooks never block — logged for the operator)\n`);
      }
      void ctx;
    }
  });

  // ---- Stop gates: completion gate + workguard on final settle -------------
  pi.on("agent_before_settle", async (event, ctx) => {
    if (event.outcome !== 'completed' || event.continue) return;
    const root = ws(ctx.cwd);
    if (!root) return;
    const verdicts: ReturnType<typeof verdict>[] = [];
    for (const file of STOP_HOOKS) {
      const r = await runHook(root, file, buildPayload("Stop", "", {}, {}, root), 45000);
      const parsed = parseHookJson(r.stdout);
      verdicts.push(verdict(file, r.code, parsed ?? (r.stdout.trim() ? {decision:'invalid'} : null), r.stderr));
    }
    let status: ReturnType<typeof recordStop> = 'error';
    try {
      status = recordStop(root, verdicts);
    } catch (err) {
      console.error('[kunglao] Stop record failed:', String(err));
    }
    if (status === 'passed') return;
    // Pi evaluates canContinue after appending the custom message below.
    const retry = status === 'blocked' && !retried && !verdicts.some(v => v.error);
    retried = true;
    const content = `[kunglao] Completion ${status}. Do not report success. ${verdicts.filter(v=>v.blocked || v.error).map(v=>v.hook).join(', ')}. ${retry ? 'Summarize the outstanding checks for the user without calling tools.' : 'Manual review required.'}`;
    ctx.ui.notify(content, 'warning');
    console.error(content);
    return {entries:[{type:'custom_message' as const, customType:'kunglao-stop', content, display:true}], continue:retry};
  });

  // ---- SubagentStop: round closure (picc-subagents lifecycle events) -------
  pi.events.on("subagents:completed", (data) => {
    const root = ws(sessionDir);
    if (!root) return;
    const payload = buildPayload("SubagentStop", "Agent", { subagent_type: (data as { type?: string })?.type ?? "Agent" }, { agent_result_summary: String((data as { result?: unknown })?.result ?? "") }, root);
    void runHook(root, "round_closure.py", payload, 45000);
  });

  // ---- PreCompact: continuity ---------------------------------------------
  pi.on("session_before_compact", async (_event, ctx) => {
    compactRoot = undefined;
    const root = ws(ctx.cwd);
    if (!root) return;
    const result = await runHook(root, "compact_continuity.py", buildPayload("PreCompact", "", {}, {}, root), 30000);
    if (result.code === 0) compactRoot = root;
    else ctx.ui.notify(`[kunglao] PreCompact failed (${result.code})`, 'warning');
  });
  pi.on('session_compact_failed', () => { compactRoot = undefined; });
  pi.on('session_compact', async (_event, ctx) => {
    // Pi emits session_compact without another session_start. Pair the two
    // events once, leaving note expiry and consumption to the Python hook.
    const root = compactRoot;
    compactRoot = undefined;
    if (!root || root !== ws(ctx.cwd)) return;
    const r = await runHook(root, 'session_start.py',
      buildPayload('SessionStart', '', {}, {source:'compact'}, root), 15000);
    if (r.code !== 0 || !r.stdout.trim()) {
      ctx.ui.notify(`[kunglao] Missing context after compaction (rc=${r.code})`, 'warning');
      return;
    }
    startup = '';
    pi.sendMessage({customType:'kunglao-compact', content:r.stdout.trim(), display:false});
  });
}

/** Read ancestral context (used by ws() ancestor walk; exported for tests). */
export function _workspaceRootForTest(cwd: string): string | null {
  return workspaceRoot(cwd);
}
