import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../monitor/journal.mjs';

const secret='private-test-content';
const sample={id:'aaaaaaaa-1111-2222-3333-444444444444',project:secret,start:100,seen:500,
  usage:{tools:4,measured:1,replies:2,cost:0,extra:secret},rows:[
    {id:1,start:100,end:250,state:'ok',target:secret},
    {id:2,start:200,end:300,state:'error',tool:secret,issue:'timeout'},
    {id:3,start:20,end:20,state:'ok',historical:true},
    {id:4,start:350,state:'running'}]};
test('restart, privacy, overlapping intervals, repeated heartbeats and missing results',t=>{
  const dir=mkdtempSync(join(tmpdir(),'journal-'));
  t.after(()=>{j?.close();rmSync(dir,{recursive:true,force:true});});
  const file=join(dir,'test.db');
  let j=new Journal(file);
  j.record(sample,530);j.record({...sample,seen:600},630);j.close();j=null;
  assert(!readFileSync(file).includes(secret));
  j=new Journal(file);
  const [r]=j.reports();
  assert.equal(r.firstObserved,530);
  assert.equal(r.busy,200);assert.equal(r.sum,250);assert.equal(r.p95,150);
  assert.equal(r.open,1);assert.equal(r.last,350);assert.equal(r.gap,1);
  assert.equal(r.groups[0].count,1);assert.equal(r.timed,2);
  assert(!JSON.stringify(r).includes(secret));
  j.record({...sample,seen:700,rows:[{id:4,start:350,end:550,state:'ok'}]});
  j.record({...sample,seen:800});
  assert.equal(j.reports()[0].open,0);assert.equal(j.reports()[0].gap,0);
  j.remove(sample.id);assert.deepEqual(j.reports(),[]);
});
test('missing usage stays unknown and missing end times cannot imply success',t=>{
  const j=new Journal();t.after(()=>j.close());
  j.record({...sample,usage:null,rows:[sample.rows[3],{id:8,start:250,end:220,state:'ok'}]});
  const [r]=j.reports();
  assert.equal(r.p50,null);assert.equal(r.gap,null);assert.equal(r.invalid,1);assert.equal(r.open,1);
});
test('a rolling snapshot retains earlier calls, bounded to forty intervals',t=>{
  const j=new Journal();t.after(()=>j.close());
  for(let i=0;i<41;i++)j.record({...sample,id:String(i).padStart(36,'0'),seen:500+i});
  assert.equal(j.reports().length,40);
  j.record({...sample,id:String(40).padStart(36,'0'),seen:700,rows:[{id:5,start:530,end:540,state:'ok'}]});
  assert.equal(j.reports()[0].finished,4);
});
