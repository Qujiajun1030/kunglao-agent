import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Live test: uses the configured model and leaves two disposable session directories.
if (!process.argv[2]) throw Error("Pass the path to the Pi CLI JS entry point");
const cli = resolve(process.argv[2]);
const bridge = fileURLToPath(
  new URL("../extensions/kunglao-hooks.ts", import.meta.url),
);
const root = mkdtempSync(
  join(process.env.PI_TEST_ROOT || tmpdir(), "pi-recovery-"),
);
console.log(root);
const active = new Set();
function open(cwd, session) {
  const env = { ...process.env };
  delete env.KUNGLAO_WS;
  const p = spawn(
    process.execPath,
    [
      cli,
      "--approve",
      "--mode",
      "rpc",
      "--no-tools",
      "--no-skills",
      "--no-mcp",
      "--no-context-files",
      "--no-prompt-templates",
      "--no-extensions",
      "-e",
      bridge,
      "--session-dir",
      join(cwd, "sessions"),
      ...(session ? ["--session", session] : []),
    ],
    { cwd, env, stdio: ["pipe", "pipe", "inherit"] },
  );
  active.add(p);
  const waiting = new Map();
  const lines = createInterface({ input: p.stdout });
  lines.on("line", (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id ?? msg.type)?.(msg);
  });
  p.once("exit", () => {
    active.delete(p);
    for (const cb of waiting.values())
      cb({ success: false, error: "Pi exited" });
  });
  function wait(key) {
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        waiting.delete(key);
        fail(Error(`Timed out waiting for ${key}`));
      }, 120000);
      waiting.set(key, (msg) => {
        clearTimeout(timer);
        waiting.delete(key);
        if (msg.success === false) fail(Error(msg.error));
        else ok(msg.data ?? msg);
      });
    });
  }
  function rpc(type, fields = {}) {
    const id = randomUUID();
    const reply = wait(id);
    p.stdin.write(JSON.stringify({ id, type, ...fields }) + "\n");
    return reply;
  }
  return {
    rpc,
    wait,
    async prompt(message) {
      await Promise.all([wait("agent_settled"), rpc("prompt", { message })]);
    },
    async close(crash = false) {
      const done = once(p, "exit");
      if (crash) p.kill("SIGKILL");
      else p.stdin.end();
      await done;
    },
  };
}
const docs = ["A", "B"].map((name) => {
  const cwd = join(root, name);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ compaction: { keepRecentTokens: 12 } }),
  );
  const code = "DOC-" + randomUUID().slice(0, 8);
  return {
    cwd,
    code,
    entry: `# Inventory\nDocument ID ${code}. Count 17. Mark this entry complete. Reply only SAVED.`,
  };
});
async function seed(doc) {
  const p = open(doc.cwd);
  await p.prompt(doc.entry);
  const { sessionId, sessionFile } = await p.rpc("get_state");
  assert(sessionFile && sessionId);
  Object.assign(doc, { sessionId, sessionFile });
  if (doc === docs[0]) {
    const started = p.wait("agent_start");
    p.rpc("prompt", {
      message: "Draft a long introduction to a gardening journal.",
    }).catch(() => {});
    await started;
    await p.close(true);
  } else await p.close();
}
function verify(doc) {
  const raw = readFileSync(doc.sessionFile, "utf8");
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows[0].id, doc.sessionId);
  assert.equal(
    rows.filter(
      (r) => r.message?.role === "user" && JSON.stringify(r).includes(doc.code),
    ).length,
    1,
  );
  assert(!raw.includes(docs.find((d) => d !== doc).code));
  return rows;
}
async function resume(doc) {
  verify(doc);
  const p = open(doc.cwd, doc.sessionFile);
  assert.equal((await p.rpc("get_state")).sessionId, doc.sessionId);
  await p.prompt(
    "Return just the document ID from the inventory entry in this conversation.",
  );
  const messages = (await p.rpc("get_messages")).messages;
  assert(
    JSON.stringify(messages.at(-1)).includes(doc.code),
    "wrong ID on resume",
  );
  verify(doc);
  return p;
}
try {
  await Promise.all(docs.map(seed));
  console.log("seeded and interrupted");
  const [a, b] = await Promise.all(docs.map(resume));
  assert.notEqual(docs[0].sessionId, docs[1].sessionId);
  await b.close();
  console.log("recovered both IDs");
  const doc = docs[0];
  writeFileSync(join(doc.cwd, "claim-register.yaml"), "claims: []\n");
  const compact = await a.rpc("compact", {
    customInstructions: "Keep the exact inventory document ID and count.",
  });
  assert(compact.summary.includes(doc.code), "document missing from summary");
  await a.close();
  const rows = verify(doc);
  assert.equal(rows.filter((r) => r.type === "compaction").length, 1);
  const notes = rows.filter(
    (r) =>
      r.customType === "kunglao-compact" &&
      r.content.includes("kunglao compact-continuity:"),
  );
  assert.equal(notes.length, 1);
  assert(!existsSync(join(doc.cwd, "runs", ".compact-continuity-note.json")));
  const reopened = open(doc.cwd, doc.sessionFile);
  assert.equal((await reopened.rpc("get_state")).sessionId, doc.sessionId);
  const history = (await reopened.rpc("get_messages")).messages;
  assert.equal(
    history.filter((m) => m.customType === "kunglao-compact").length,
    1,
  );
  assert(
    history.some(
      (m) => m.role === "compactionSummary" && m.summary.includes(doc.code),
    ),
  );
  await reopened.close();
  assert.equal(
    verify(doc).filter((r) => r.customType === "kunglao-compact").length,
    1,
  );
  assert(!existsSync(join(docs[1].cwd, "runs")));
  const report = {
    passed: true,
    sessions: docs.map((d) => d.sessionId),
    compactions: 1,
    notes: notes.length,
    reopened: true,
  };
  writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  for (const p of active) p.kill("SIGKILL");
}
