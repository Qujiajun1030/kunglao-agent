import test from 'node:test';
import assert from 'node:assert/strict';
import activity from '../extensions/activity.ts';

function display(t, hasUI=true) {
  const handlers = {};
  let lines;
  const ctx = {cwd:process.cwd(),hasUI,ui:{
    theme:{fg:(_,s)=>s},setWidget:(_,content)=>{lines=content},
  }};
  activity({on:(k,h)=>handlers[k]=h,registerCommand:(k,c)=>handlers[k]=c.handler});
  const emit=(k,e={})=>handlers[k](e,ctx);
  t.after(()=>emit('session_shutdown'));
  emit('session_start');
  return {emit,view:()=>lines,command:arg=>emit('kunglao-trace',arg),
    start:(id,name,args)=>emit('tool_execution_start',{toolCallId:id,toolName:name,args}),
    end:(id,isError=false)=>emit('tool_execution_end',{toolCallId:id,isError,result:{details:{exitCode:2},content:'private-result'}})};
}

test('parallel calls finish out of order without exposing command, path or output',async t=>{
  const {command,start,end,view,emit}=display(t);
  await command('on');
  start('a','read',{path:'C:\\private-folder\\notes.md'});
  start('b','bash',{command:'echo private-value'});
  assert.match(view()[0],/2 项执行中/);
  end('b',true);
  assert.match(view()[1],/› read  notes.md/);
  assert.match(view()[2],/× bash  exit 2/);
  end('a');
  emit('agent_settled',{aborted:false});
  assert.match(view()[0],/本轮结束.*2 次调用.*1 次失败/);
  assert.doesNotMatch(view().join(' '),/private/);
});

test('compact, expanded, cancellation and clearing',async t=>{
  const {command,start,end,view,emit}=display(t);
  await command('on');
  for(let i=0;i<12;i++){start(i,'read',{path:`doc-${i}`});end(i)}
  assert.equal(view().length,4);
  await command('');
  assert.equal(view().length,10);
  start('x','Agent',{subagent_type:'editor',prompt:'private'});
  emit('agent_settled',{aborted:true});
  assert.match(view()[0],/已取消/);
  assert.match(view()[1],/– Agent  editor/);
  await command('off');
  start('z','write',{});
  assert.equal(view(),undefined);
  await command('on');
  assert.equal(view().length,1);
  assert.match(view()[0],/0 次调用/);
});

test('headless mode has no widget',async t=>{
  const {command,start,end,view}=display(t,false);
  await command('on');start('x','bash',{});end('x');
  assert.equal(view(),undefined);
});
