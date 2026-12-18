import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export async function skillSummary(cwd: string, pi: ExtensionAPI) {
  const loaded = new Set(
    pi
      .getCommands()
      .filter((c) => c.source === "skill")
      .map((c) => resolve(c.sourceInfo.path)),
  );
  const items: {
    name: string;
    candidate: boolean;
    loaded: boolean;
    records: number | null;
  }[] = [];
  let partial = false;
  async function stat(path: string) {
    try {
      return await lstat(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") partial = true;
      return undefined;
    }
  }
  const root = join(cwd, ".pi");
  const base = await stat(root);
  if (!base?.isDirectory()) return { items, partial: partial || !!base };
  for (const candidate of [true, false]) {
    const dir = join(root, candidate ? "skill-staging" : "skills");
    const folder = await stat(dir);
    if (!folder) continue;
    if (!folder.isDirectory()) {
      partial = true;
      continue;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
      partial = true;
      return [];
    });
    for (const entry of entries) {
      if (items.length >= 100) {
        partial = true;
        break;
      }
      if (!entry.isDirectory()) continue;
      const name = entry.name,
        path = join(dir, name),
        file = join(path, "SKILL.md");
      if (!(await stat(file))?.isFile()) continue;
      const log = join(path, "outcomes.jsonl"),
        meta = await stat(log);
      let records: number | null = 0;
      if (meta) {
        try {
          if (!meta.isFile() || meta.size > 262144) throw Error();
          for (const line of (await readFile(log, "utf8")).split("\n")) {
            if (!line.trim()) continue;
            const row = JSON.parse(line);
            if (row.schema !== "skill-outcome/1" || row.skill !== name)
              throw Error();
            records++;
          }
        } catch {
          records = null;
          partial = true;
        }
      }
      items.push({
        name,
        candidate,
        loaded: loaded.has(resolve(file)),
        records,
      });
    }
  }
  return { items, partial };
}
