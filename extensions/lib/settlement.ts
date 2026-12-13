import { mkdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function verdict(hook: string, rc: number, data: Record<string, unknown> | null, stderr: string) {
  const detail = data?.hookSpecificOutput as Record<string, unknown> | undefined;
  const blocked = data?.decision === 'block' || detail?.permissionDecision === 'deny' || rc === 2 || rc === 3;
  const reason = data?.reason ?? detail?.permissionDecisionReason;
  return { hook, rc, blocked, error: !blocked && (rc !== 0 || data?.decision === 'invalid'),
    reason: typeof reason === 'string' ? reason.slice(0, 2000) : undefined,
    additionalContext: detail?.additionalContext ?? data?.additionalContext,
    stderr_tail: stderr.slice(-2000) };
}

export function recordStop(root: string, verdicts: ReturnType<typeof verdict>[]) {
  const dir = join(root, '.kunglao');
  mkdirSync(dir, { recursive: true });
  const status = verdicts.some(v => v.blocked) ? 'blocked' : !verdicts.length || verdicts.some(v => v.error) ? 'error' : 'passed';
  const tmp = join(dir, `stop-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify({ ts: new Date().toISOString(), status, verdicts }, null, 2), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, join(dir, 'stop-gate-result.json'));
  } finally { rmSync(tmp, { force: true }); }
  return status;
}
