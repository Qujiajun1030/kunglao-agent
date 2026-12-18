// Run with Node and the Pi CLI JS entry point. No API key or model required.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const repo = fileURLToPath(new URL("../", import.meta.url));
const cli = resolve(process.argv[2]);
const root = mkdtempSync(
  join(process.env.PI_TEST_ROOT || tmpdir(), "pi-install-"),
);
const profile = join(root, "profile");
const project = join(root, "project");
const local = join(project, ".pi");
mkdirSync(project);
mkdirSync(profile);
console.log(root);
const env = { ...process.env, PI_CODING_AGENT_DIR: profile };
delete env.KUNGLAO_WS;
function pi(args, input = "") {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: project,
    env,
    input,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(r.status, 0, r.error?.message || r.stderr);
  return r;
}
function registered() {
  const r = pi(
    ["--mode", "rpc", "--no-mcp", "--no-session"],
    '{"type":"get_commands"}\n',
  );
  const names = JSON.parse(r.stdout.trim()).data.commands.map((c) => c.name);
  return names
    .filter(
      (n) => ['kunglao-doctor','kunglao-trace','kunglao-web'].includes(n) || n.startsWith("skill:kunglao-agent"),
    )
    .sort();
}
function doctor(extra = []) {
  return pi(["--no-session", "--no-mcp", ...extra, "-p", "/kunglao-doctor"])
    .stderr;
}
const config = join(local, "mcp.json");
const expectedSkills = ["kunglao-agent", "kunglao-agent-analysis", "kunglao-agent-help",
  "kunglao-agent-init", "kunglao-agent-resume", "kunglao-agent-upgrade"];
assert.deepEqual(registered(), []);
pi(["install", repo]);
const commands = registered();
assert.deepEqual(commands.filter(name => name.startsWith("skill:")),
  expectedSkills.map(name => `skill:${name}`));
assert.equal(commands.length, 9);
assert(commands.includes('kunglao-web'));
assert(commands.includes('kunglao-trace'));
assert.match(doctor(), /Skills 6\/6[\s\S]*Agent missing[\s\S]*role files 0\/5/);
const deployment = spawnSync('uv', ['run','--frozen','python','-c',
  `import sys
from pathlib import Path
sys.path.insert(0, 'scripts')
import kunglao_upgrade as up
init = up._init_mod()
ws = Path(sys.argv[1])
init.scaffold_mcp(ws)
init._deploy_agents(ws)
assert 'noop' in up._item_agents_refresh(ws, False)
assert 'noop' in up._item_mcp_refresh(ws, False)`,project],
  {cwd:repo,env,encoding:'utf8',timeout:60000});
assert.equal(deployment.status,0,deployment.error?.message || deployment.stderr);
assert.match(doctor(), /role files 5\/5/);
if (process.argv[3])
  assert.match(doctor(["-e", resolve(process.argv[3])]), /Agent active/);
writeFileSync(join(project, ".mcp.json"), "{}");
writeFileSync(config, "{");
assert.match(doctor(), /invalid JSON[\s\S]*Legacy/);
writeFileSync(
  config,
  JSON.stringify({
    mcpServers: {
      bad: { command: 42 },
      "bad name": { url: "invalid" },
      a: { enabled: false },
      b: { command: "example", env: { PLACEHOLDER: "sample-private-value" } },
    },
  }),
);
const invalid = doctor();
assert.match(invalid, /entries=4 invalid=2 disabled=1 overrides=1/);
assert(!invalid.includes("sample-private-value"));
const server = join(root, "example.mjs");
writeFileSync(
  server,
  `import {createInterface} from 'node:readline';
for await(const line of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(line);
  if(id===undefined)continue;
  const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'sample',version:'1'}}:
    method==='tools/list'?{tools:[{name:'hello',description:'Fixed greeting',inputSchema:{type:'object',properties:{}}}]}:
    method==='tools/call'?{content:[{type:'text',text:'Hello'}]}:{};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`,
);
writeFileSync(
  join(profile, "mcp.json"),
  JSON.stringify({
    mcpServers: {
      sample: { command: process.execPath, args: [server], exposure: "direct" },
    },
  }),
);
writeFileSync(
  config,
  JSON.stringify({ mcpServers: { sample: { enabled: false } } }),
);
const mcp = JSON.parse(pi(["mcp", "list", "--json"]).stdout);
assert.equal(mcp.servers.length, 1);
assert.match(mcp.note, /not trusted/);
assert.equal(mcp.servers[0].state, "connected", JSON.stringify(mcp));
assert(JSON.stringify(mcp.servers[0].tools).includes("hello"));
// Fixture only: the disposable profile trusts just its own generated project.
writeFileSync(join(profile, "trust.json"), JSON.stringify({ [project]: true }));
const disabled = JSON.parse(pi(["mcp", "list", "--json"]).stdout);
assert.equal(disabled.servers[0].state, "disabled", JSON.stringify(disabled));
writeFileSync(
  config,
  JSON.stringify({ mcpServers: { sample: { enabled: true } } }),
);
const enabled = JSON.parse(pi(["mcp", "list", "--json"]).stdout);
assert.equal(enabled.servers[0].state, "connected");
assert(JSON.stringify(enabled.servers[0].tools).includes("hello"));
pi(["remove", repo]);
assert.deepEqual(registered(), []);
pi(["install", repo]);
assert.deepEqual(registered(), commands);
console.log(
  "PASS: install, discovery, config, local MCP, removal and reinstall",
);
