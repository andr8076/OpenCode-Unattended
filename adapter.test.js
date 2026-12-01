import test from 'node:test';
import assert from 'node:assert/strict';
import {setup,noActiveExecutions} from './adapter.js';

function fixture(){
  const commands=new Map(),hooks=new Map(),notices=[],tools=new Map();
  const ctx={options:{},location:{directory:'/tmp'},storage:{get:async()=>undefined},
    session:{synthetic:async input=>{notices.push(input);},hook:async(name,fn)=>hooks.set(name,fn),get:async()=>({})},
    command:{transform:async fn=>fn({add:c=>commands.set(c.name,c)})},
    tool:{transform:async fn=>fn({add:t=>tools.set(t.name,t)})},
    event:{subscribe:async function*(){}}};
  return {ctx,commands,hooks,notices,tools};
}

test('status and refusal notices cannot wake the model; both command aliases register',async()=>{
  const f=fixture(),close=await setup(f.ctx);
  try{
    assert.deepEqual([...f.commands.keys()],['unattended','unattend']);
    assert.equal(f.tools.get('unattended_report').options.codemode,false);
    for(const text of ['settings','suspend on shutdown on','resume','stop','Smoke objective'])
      await f.commands.get('unattend').execute({sessionID:'smoke',prompt:{text}});
    assert.equal(f.notices.length,5);
    for(const notice of f.notices){assert.equal(notice.resume,false);assert.equal(notice.sessionID,'smoke');assert.equal(notice.metadata.unattendedLocalNotice,true);}
    const settings=JSON.parse(f.notices[0].text);
    assert.equal(settings.settings.autoShutdown,false);assert.equal(settings.settings.autoSuspend,false);
    assert.equal(settings.localShutdownAvailable,false);assert.equal(settings.localSuspendAvailable,false);
    assert.match(f.notices[1].text,/not enabled/);
    assert.match(f.notices[4].text,/Select an OpenCode Go model/);
  }finally{await close();}
});

test('ordinary sessions do not expose the unattended reporting tool or alter retry decisions',async()=>{
  const f=fixture(),close=await setup(f.ctx);
  try{
    const event={sessionID:'normal',tools:{unattended_report:{},read:{}}};
    await f.hooks.get('context')(event);assert.deepEqual(event.tools,{read:{}});
    const retry={sessionID:'normal',decision:{retry:true,delay:100}};
    await f.hooks.get('retry')(retry);assert.deepEqual(retry.decision,{retry:true,delay:100});
  }finally{await close();}
});

test('managed-server activity check fails closed',()=>{assert.equal(noActiveExecutions('{"data":{}}'),true);for(const data of ['{}','null','bad','{"data":[]}','{"data":{"ses":{"type":"running"}}}'])assert.equal(noActiveExecutions(data),false);});
