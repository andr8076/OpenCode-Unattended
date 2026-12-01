'use strict';
// A single dependency-free CommonJS GUI entry. OpenCode Desktop supplies the
// session client and toast APIs. No model request or filesystem access is used.
function notice(item){
  if(item?.type!=='synthetic'||typeof item.payload?.text!=='string')return null;
  const text=item.payload.text;
  let status=null;
  try{
    const x=JSON.parse(text);
    if(x&&typeof x.settings?.autoShutdown==='boolean'&&typeof x.settings?.autoSuspend==='boolean'&&
      typeof x.localShutdownAvailable==='boolean'&&typeof x.localSuspendAvailable==='boolean'&&
      typeof x.pendingShutdown==='boolean'&&typeof x.pendingSuspend==='boolean')status=x;
  }catch{}
  // Recognize older settings responses, but never arbitrary synthetic messages.
  if(item.payload.metadata?.unattendedLocalNotice!==true&&!status)return null;
  if(!status)return {title:'OpenCode Unattended',description:text.slice(0,1000),text};
  const s=status.state, on=v=>v?'ON':'OFF';
  const power=(enabled,available,pending)=>pending?'PENDING':on(enabled)+(available?'':' (unavailable)');
  const parts=[
    'Task: '+(s?.status||'not started'),
    'Suspend: '+power(s?.autoSuspend??status.settings.autoSuspend,status.localSuspendAvailable,status.pendingSuspend),
    'Shutdown: '+power(s?.autoShutdown??status.settings.autoShutdown,status.localShutdownAvailable,status.pendingShutdown),
    'Model switching: '+on(status.settings.autoSwitchModel),
    'Additional charges: '+on(status.settings.allowAdditionalCharges),
  ];
  if(s?.quotaSnapshot)for(const [key,label] of [['rolling','5h'],['weekly','Weekly'],['monthly','Monthly']]){
    const pct=s.quotaSnapshot[key]?.percent;if(Number.isFinite(pct))parts.push(label+' quota: '+pct+'% used');
  }
  if(s?.reason)parts.push('Reason: '+String(s.reason).slice(0,200));
  return {title:'Unattended settings / status',description:parts.join(' · '),text};
}
function createReader(ctx){
  let closed=false,busy=false;
  const seen=new Set(),visited=new Set();
  async function poll(){
    if(closed||busy||ctx.signal?.aborted)return;
    const session=ctx.sessions.current();
    if(!session||session.pending||!session.server.local)return;
    busy=true;
    try{
      const items=await session.server.client.session.inbox.list({sessionID:session.id},{signal:ctx.signal});
      if(closed||ctx.signal?.aborted||ctx.sessions.current()?.key!==session.key||!Array.isArray(items))return;
      const fresh=[];
      for(const item of items){
        const n=notice(item);if(!n||!item.id)continue;
        const key=session.key+'\n'+item.id;if(seen.has(key))continue;
        fresh.push(n);seen.add(key);
      }
      // When first visiting a session, display only the newest queued notice.
      // Subsequent requests each show a response, even if the text is identical.
      const display=visited.has(session.key)?fresh:fresh.slice(-1);
      visited.add(session.key);
      for(const n of display)ctx.toast.show({title:n.title,description:n.description,duration:20000,
        actions:[{label:'Copy details',run:()=>void ctx.system.copy(n.text)}]});
    }catch{
      // The server may be restarting or the session may have moved. Retry the
      // next poll without waking the agent or switching servers.
    }finally{busy=false;}
  }
  return {poll,close:()=>{closed=true;}};
}
const definition={setup(ctx){
  const reader=createReader(ctx);
  const timer=setInterval(()=>void reader.poll(),1200);
  void reader.poll();
  return ()=>{clearInterval(timer);reader.close();};
}};
module.exports={default:definition,notice,createReader};
