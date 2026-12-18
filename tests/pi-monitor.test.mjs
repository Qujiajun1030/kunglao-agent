import test from 'node:test';
import assert from 'node:assert/strict';
import {monitorStats} from '../extensions/lib/monitor-stats.ts';
test('late receipts count once in the original task after row eviction',()=>{
 const rows=[],s=monitorStats(rows);
 s.message({role:'user',timestamp:10});
 const row={id:1,tool:'Agent',start:11,end:12,state:'ok'};
 s.assign(row);s.result(row,{agentId:'test',status:'background'});
 s.message({role:'user',timestamp:20});
 const m={role:'custom',customType:'subagent-notification',timestamp:21,details:{id:'test',status:'completed',toolUses:24,totalTokens:200}};
 s.message(m);s.message(m);
 assert.equal(s.tasks[1].receipts,1);assert.equal(s.tasks[0].receipts,0);
 assert.equal(s.usage.childTools,24);assert.equal(s.usage.childTokens,200);
});
test('totals survive segment cap, zero prices stay unknown',()=>{
 const s=monitorStats([]);
 for(let i=0;i<60;i++){
  s.message({role:'user',timestamp:i});
  s.message({role:'assistant',timestamp:i,usage:{input:3,output:2,cost:{total:i===0?0.25:0}}});
 }
 assert.equal(s.tasks.length,48);assert.equal(s.usage.input,180);assert.equal(s.usage.priced,1);assert.equal(s.tasks[0].priced,0);
});
test('background status changes only on matching notification, without output',()=>{
 const rows=[{tool:'Agent'}], s=monitorStats(rows);
 s.result(rows[0],{status:'background',agentId:'private',description:'private'});
 const notify=id=>s.message({role:'custom',customType:'subagent-notification',details:{id,toolUses:6,totalTokens:85,status:'completed',resultPreview:'private'}});
 notify('other');assert.equal(rows[0].agent,'background');notify('private');
 assert.deepEqual(rows[0],{tool:'Agent',agent:'completed',toolUses:6,totalTokens:85});
});
test('a grouped notification updates each corresponding agent',()=>{
 const rows=[{tool:'Agent'},{tool:'Agent'}],s=monitorStats(rows);
 rows.forEach((r,i)=>s.result(r,{agentId:String(i),status:'background'}));
 s.message({role:'custom',customType:'subagent-notification',details:{id:'0',status:'completed',others:[{id:'1',status:'error'}]}});
 assert.deepEqual(rows.map(r=>r.agent),['completed','error']);
});
test('restore only result metadata, cap rows and count assistant usage',()=>{
 const rows=[],s=monitorStats(rows);
 const entry=message=>({type:'message',message});
 const assistant=entry({role:'assistant',content:[{type:'toolCall',id:'a',arguments:{command:'private'}}],usage:{input:2,output:3,cacheRead:9}});
 const tool=entry({role:'toolResult',toolName:'bash',toolCallId:'a',timestamp:42,details:{exitCode:1,timedOut:true},isError:true,content:'private'});
 assert.equal(s.restore([assistant,...Array(302).fill(tool)],()=>''),302);
 assert.equal(rows.length,300);assert.equal(rows[0].issue,'timeout');assert.equal(rows[0].historical,true);
 assert.equal(s.usage.cacheRead,9);assert.equal(s.usage.replies,1);assert(!JSON.stringify(rows).includes('private'));
});
