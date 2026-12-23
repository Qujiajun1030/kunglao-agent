import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inspectEnvironment,piVersion} from '../scripts/pi-environment.mjs';

test('inspect workspace settings without exposing values or changing defaults',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pi 检查 '));
  const folder=join(dir,'.pi'), file=join(folder,'settings.json');
  mkdirSync(folder);
  try{
    assert.equal(inspectEnvironment(dir).config,'missing');
    for(const path of ['C:\\private\\abc','/home/private','file:///private']){
      writeFileSync(file,JSON.stringify({nested:[path],secret:'private'}));
      const result=inspectEnvironment(dir);
      assert.equal(result.absolute,true);
      assert.equal(result.config,'present');
      assert(!JSON.stringify(result).includes('private'));
    }
    writeFileSync(file,'{');
    assert.equal(inspectEnvironment(dir).config,'invalid');
  }finally{
    unlinkSync(file);rmdirSync(folder);rmdirSync(dir);
  }
});
test('inspect npm Windows shims and Unix layouts, stop on a shadowed launcher',()=>{
  const pkg=()=>JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.8.0'});
  for(const windows of [true,false]){
    const dir=windows?'npm':join('prefix','bin');
    const files=new Set([join(dir,windows?'pi.cmd':'pi'),join(windows?dir:join('prefix','lib'),'node_modules','@earendil-works','pi-coding-agent','package.json')]);
    assert.equal(piVersion([dir],windows,f=>files.has(f),pkg),'1.8.0');
    files.add(join('other',windows?'pi.cmd':'pi'));
    assert.equal(piVersion(['other',dir],windows,f=>files.has(f),pkg),null);
  }
});
