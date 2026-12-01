const test=require('node:test');
const assert=require('node:assert/strict');
const {notice,createReader}=require('./gui-experimental.cjs');
const status={settings:{autoShutdown:false,autoSuspend:false,autoSwitchModel:false,allowAdditionalCharges:false},state:null,pendingShutdown:false,pendingSuspend:false,localShutdownAvailable:true,localSuspendAvailable:true};
const item=(id,text=JSON.stringify(status),metadata)=>({id,type:'synthetic',payload:{text,metadata}});
test('status formatting shows actual and available power options without waking model',()=>{
  const n=notice(item('one'));
  assert.match(n.description,/not started/);
  assert.match(n.description,/Suspend: OFF/);
  assert.match(n.description,/Shutdown: OFF/);
  assert.equal(notice(item('unrelated','other plugin notice')),null);
  assert.equal(notice(item('tagged','Power options updated',{unattendedLocalNotice:true})).description,'Power options updated');
});
test('desktop reads only current local session and displays new notices once',async()=>{
  let items=[item('old1'),item('old2')],toasts=[],calls=0,copy='';
  const ctx={signal:new AbortController().signal,sessions:{current:()=>({id:'s',key:'local\ns',server:{local:true,client:{session:{inbox:{list:async()=>{calls++;return items;}}}}}})},toast:{show:x=>toasts.push(x)},system:{copy:async x=>{copy=x;}}};
  const reader=createReader(ctx);await reader.poll();assert.equal(toasts.length,1);
  await reader.poll();assert.equal(toasts.length,1);
  items.push(item('new'));await reader.poll();assert.equal(toasts.length,2);
  toasts[1].actions[0].run();assert.equal(copy,JSON.stringify(status));
  reader.close();await reader.poll();assert.equal(calls,3);
});
