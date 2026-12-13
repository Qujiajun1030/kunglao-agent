import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verdict, recordStop } from '../extensions/lib/settlement.ts';
import bridge from '../extensions/kunglao-hooks.ts';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'pi-record-'));
  t.after(() => rmSync(root, {recursive:true}));
  return root;
}

test('Stop distinguishes block, runtime failure and success', () => {
  for (const rc of [0, 1, 2, 3]) {
    const v = verdict('check', rc, {decision: 'block', reason: 'missing document'}, '');
    assert.equal(v.blocked, true);
    assert.equal(v.reason, 'missing document');
  }
  assert.equal(verdict('check', 0, {hookSpecificOutput: {permissionDecision: 'deny'}}, '').blocked, true);
  for (const rc of [2, 3]) assert.equal(verdict('check', rc, null, '').blocked, true);
  for (const rc of [-1, 1]) assert.equal(verdict('check', rc, null, '').error, true);
});

test('fresh workspace and subsequent results', t => {
  const root = workspace(t);
  for (const [rc, status] of [[3,'blocked'], [-1,'error'], [0,'passed']]) {
    assert.equal(recordStop(root, [verdict('check',rc,null,'')]),status);
    assert.equal(JSON.parse(readFileSync(join(root,'.kunglao','stop-gate-result.json'),'utf8')).status,status);
  }
});

test('write errors propagate to the caller', t => {
  const root = workspace(t);
  writeFileSync(join(root,'.kunglao'),'occupied');
  assert.throws(() => recordStop(root, [verdict('check',0,null,'')]));
});

test('mock session delivers context, skips cancellation and bounds retries', async t => {
  const cwd = workspace(t);
  const original = spawn;
  const override = process.env.KUNGLAO_WS;
  delete process.env.KUNGLAO_WS;
  t.after(() => {
    childProcess.spawn = original;
    syncBuiltinESMExports();
    if (override !== undefined) process.env.KUNGLAO_WS = override;
  });
  childProcess.spawn = (_,args) => {
    const child = new PassThrough();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    queueMicrotask(() => {
      const check = args[4].endsWith('completion_gate.py');
      child.stdout.write(check ? '{"decision":"block","reason":"missing document"}' : args[4].endsWith('session_start.py') ? 'example notice' : '{"additionalContext":"sample"}');
      child.emit('close', check ? 3 : 0);
    });
    return child;
  };
  syncBuiltinESMExports();
  const handlers = {}, messages = [];
  bridge({ on: (key, cb) => handlers[key] = cb, events:{on(){}}, sendMessage: m => messages.push(m) });
  const ctx = {cwd, ui:{notify(){}}};
  await handlers.session_start({},ctx);
  assert.equal(handlers.before_agent_start(), undefined);
  writeFileSync(join(cwd,'claim-register.yaml'),'claims: []');
  await handlers.session_start({},ctx);
  assert.equal(handlers.before_agent_start().message.content, 'example notice');
  assert.equal(handlers.before_agent_start(), undefined);
  await handlers.input({text:'hello'},ctx);
  assert.equal(messages[0].content,'sample');
  const compactMessages = () => messages.filter(m=>m.customType==='kunglao-compact');
  await handlers.session_before_compact({},ctx);
  handlers.session_compact_failed();
  await handlers.session_compact({},ctx);
  assert.equal(compactMessages().length,0);
  await handlers.session_before_compact({},ctx);
  await handlers.session_compact({},ctx);
  await handlers.session_compact({},ctx);
  assert.equal(compactMessages().length,1);
  assert.equal(compactMessages()[0].content,'example notice');
  const stop = handlers.agent_before_settle;
  await stop({outcome:'aborted'},ctx);
  assert.equal(existsSync(join(cwd,'.kunglao','stop-gate-result.json')),false);
  const event = {outcome:'completed', context:{canContinue:false}};
  assert.equal((await stop(event,ctx)).continue,true);
  assert.equal((await stop(event,ctx)).continue,false);
});
