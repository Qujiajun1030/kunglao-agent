import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { join, delimiter } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const roles = [
  "kunglao-worker",
  "kunglao-init-worker",
  "kunglao-redteam",
  "kunglao-settler",
  "verdict-scorer",
];
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown) => typeof x === "string" && x.trim().length > 0;

function inspectConfig(path: string, project: boolean) {
  if (!existsSync(path)) return "missing";
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return "invalid JSON or unreadable";
  }
  if (!object(config) || !object(config.mcpServers))
    return "invalid mcpServers";
  const seen = new Set<string>();
  let invalid = 0,
    disabled = 0,
    overrides = 0;
  for (const [name, s] of Object.entries(config.mcpServers)) {
    const key = name.replaceAll("-", "_");
    if (!object(s) || !/^[a-zA-Z0-9_-]+$/.test(name) || seen.has(key)) {
      invalid++;
      continue;
    }
    seen.add(key);
    const overlay =
      project &&
      !("command" in s || "url" in s || "type" in s) &&
      ["enabled", "exposure", "toolExposure"].some((k) => k in s);
    const stdio =
      text(s.command) &&
      !("url" in s) &&
      (s.type === undefined || s.type === "stdio") &&
      (s.args === undefined ||
        (Array.isArray(s.args) && s.args.every((a) => typeof a === "string")));
    const http =
      typeof s.url === "string" &&
      /^https?:\/\//.test(s.url) &&
      URL.canParse(s.url) &&
      !("command" in s) &&
      (s.type === undefined ||
        s.type === "http" ||
        s.type === "streamable-http");
    if (
      (!overlay && !stdio && !http) ||
      ("enabled" in s && typeof s.enabled !== "boolean") ||
      (project && "auth" in s)
    )
      invalid++;
    if (s.enabled === false) disabled++;
    if (overlay) overrides++;
  }
  return `entries=${Object.keys(config.mcpServers).length} invalid=${invalid} disabled=${disabled} overrides=${overrides}`;
}

export default function doctor(pi: ExtensionAPI) {
  pi.registerCommand("kunglao-doctor", {
    description:
      "Check skill registration, Agent availability, role files and MCP file structure locally",
    handler: async (_, ctx) => {
      const user = getAgentDir();
      const project = join(ctx.cwd, ".pi");
      const names = new Set(pi.getCommands().map((c) => c.name));
      const skills = [
        "",
        ":init",
        ":analysis",
        ":help",
        ":resume",
        ":upgrade",
      ].filter((s) => names.has("skill:kunglao-agent" + s));
      const dirs = [
        join(project, "agents"),
        join(ctx.cwd, ".agents", "agents"),
        join(user, "agents"),
      ];
      const missing = roles.filter(
        (role) => !dirs.some((dir) => existsSync(join(dir, role + ".md"))),
      );
      const tools = pi.getAllTools().map((t) => t.name);
      const agent = pi.getActiveTools().includes("Agent")
        ? "active"
        : tools.includes("Agent")
          ? "inactive"
          : "missing (check picc-subagents)";
      const uv = (process.env.PATH ?? "")
        .split(delimiter)
        .some(
          (dir) =>
            dir &&
            existsSync(
              join(dir, process.platform === "win32" ? "uv.exe" : "uv"),
            ),
        );
      const report = [
        `Skills ${skills.length}/6 | uv on PATH ${uv ? "found" : "missing"}`,
        `Agent ${agent} | role files ${roles.length - missing.length}/5`,
        ...(missing.length
          ? [`Missing role files: ${missing.join(", ")}`]
          : []),
        `MCP user: ${inspectConfig(join(user, "mcp.json"), false)}`,
        `MCP project: ${inspectConfig(join(project, "mcp.json"), true)}`,
        "MCP file checks only. Check /mcp for live status and pi mcp list for project trust.",
        ...(existsSync(join(ctx.cwd, ".mcp.json"))
          ? [
              "Legacy .mcp.json present. Pi reads .pi/mcp.json in trusted projects.",
            ]
          : []),
      ].join("\n");
      if (ctx.hasUI) ctx.ui.notify(report, "info");
      else console.error(report);
    },
  });
}
