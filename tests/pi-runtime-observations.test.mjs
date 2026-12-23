import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeObservations} from '../extensions/lib/runtime-observations.ts';
import {Journal} from '../monitor/journal.mjs';
import web from '../extensions/web.ts';
import {performance} from 'node:perf_hooks';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('provider attempts, HTTP events, response timings and context are distinct',()=>{
  const meter=runtimeObservations();
  meter.request();meter.response(429);meter.response(200);meter.response(503);
  meter.firstText(100,130);meter.firstText(100,140);
  meter.finish({timestamp:100,durationMs:123.3,stopReason:'stop',usage:{input:5,output:6},content:'private'});
  meter.finish({timestamp:500,stopReason:'aborted',errorMessage:'private'});
  meter.sample({tokens:null,contextWindow:8000});
  const d=meter.data;
  assert.equal(d.requests,1);assert.equal(d.http,3);assert.equal(d.limited,1);assert.equal(d.serverErrors,1);
  assert.equal(d.replies,2);assert.equal(d.recent[1].textMs,30);assert.equal(d.recent[1].ms,123);
  assert.equal(d.recent[0].ms,null);assert.equal(d.recent[0].textMs,null);
  assert.equal(d.context,null);assert(d.rss>0&&d.peakRss>=d.rss);
  assert(!JSON.stringify(d).includes('private'));
});

test('bound the window and redact untrusted fields again at persistence',t=>{
  const meter=runtimeObservations();
  for(let i=0;i<60;i++)meter.finish({timestamp:i,stopReason:'private',durationMs:i});
  const j=new Journal();t.after(()=>j.close());
  const runtime={...meter.data,headers:'private',env:{node:'1.2.3',platform:'private',arch:'private',pi:'private'}};
  runtime.recent[0].content='private';
  const s={id:'1'.repeat(36),start:1,seen:100,rows:[],runtime};
  j.record(s);j.record(s);
  const [r]=j.reports();assert.equal(r.runtime.recent.length,32);assert.equal(r.runtime.replies,60);
  assert.equal(r.runtime.env.node,'1.2.3');assert(!JSON.stringify(r).includes('private'));
  j.record({...s,id:'2'.repeat(36),seen:110,runtime:undefined});
  assert.equal(j.reports()[0].runtime,undefined);
});

test('one CPU second over a five second interval is 20 percent',t=>{
  const clock=t.mock.method(performance,'now',()=>0);
  const cpu=t.mock.method(process,'cpuUsage',()=>({user:0,system:0}));
  const m=runtimeObservations();
  clock.mock.mockImplementation(()=>5000);
  cpu.mock.mockImplementation(()=>({user:800000,system:200000}));
  m.sample();assert.equal(m.data.cpu,200);assert.equal(m.data.samples.length,1);
});

test('extension sends only scoped numeric observations, stops and resets on off',async t=>{
  const handlers={},bodies=[];let share;
  t.mock.method(globalThis,'fetch',async (_,opts)=>{bodies.push(JSON.parse(opts.body));return {ok:true};});
  web({getCommands:()=>[],registerCommand:(_,cmd)=>{share=cmd.handler;},on:(name,fn)=>{handlers[name]=fn;}});
  const ctx={cwd:join(tmpdir(),'fake-pi-runtime-test'),hasUI:true,ui:{notify(){}},getContextUsage:()=>({tokens:400,contextWindow:1000})};
  handlers.before_provider_request({});await share('',ctx);
  handlers.before_provider_request({get payload(){throw Error('must not inspect');}});
  handlers.after_provider_response({status:429,get headers(){throw Error('must not inspect');}});
  handlers.session_compact({});handlers.session_compact_failed({});
  const message={role:'assistant',timestamp:Date.now()-20,durationMs:50,stopReason:'stop',content:'sensitive'};
  handlers.message_update({message,assistantMessageEvent:{type:'text_delta',delta:'sensitive'}});
  handlers.message_end({message});await handlers.session_shutdown({},ctx);
  const r=bodies.at(-1).runtime;assert.equal(r.requests,1);assert.equal(r.limited,1);assert.equal(r.textCount,1);
  assert.equal(r.compactions,1);assert.equal(r.compactErrors,1);assert.equal(r.context,400);
  assert.equal(r.env.node,process.versions.node);assert(r.env.extension);assert(!JSON.stringify(bodies).includes('sensitive'));
  await share('',ctx);assert.equal(bodies.at(-1).runtime.requests,0);
  ctx.getContextUsage=()=>{throw Error('no context');};
  await handlers.session_shutdown({},ctx);
  assert.equal(bodies.at(-1).runtime.context,null);assert(bodies.at(-1).runtime.rss>0);
  await share('',ctx);await share('off',ctx);
  handlers.before_provider_request({});assert.deepEqual(Object.keys(bodies.at(-1)),['id','remove']);
});
