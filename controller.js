import {POWER_DEFAULTS,sleepDecision,parsePower} from './power-policy.js';
import {DEFAULTS,quotaDecision,classify,retryDecision,canShutdown,reviewVerdict} from './policy.js';
export function createController(io, settings={}) {
  const cfg={...DEFAULTS,...POWER_DEFAULTS,...settings,autoSuspend:false,autoShutdown:false,autoSwitchModel:false,allowAdditionalCharges:false};
  const states=new Map(), timers=new Map(), busy=new Set(), locks=new Map(), seen=new Set(), cancelled=new Set(), suspendCancelled=new Set(), shutdownCancelled=new Set();
  let closed=false;
  const now=()=>io.now?.()??Date.now();
  const log=(msg)=>io.log?.(msg);
  function serial(id,fn){const p=(locks.get(id)||Promise.resolve()).catch(()=>{}).then(fn);locks.set(id,p);p.finally(()=>{if(locks.get(id)===p)locks.delete(id)}).catch(()=>{});return p;}
  async function save(s){s.updatedAt=new Date(now()).toISOString();await io.save({...s});}
  function otherActive(id){return [...busy].some(x=>x!==id)||[...states.values()].some(x=>x.id!==id&&['running','waiting','suspending'].includes(x.status));}
  function clear(id){const t=timers.get(id);if(t){(io.clearTimeout||clearTimeout)(t.handle);timers.delete(id);}}
  function schedule(s,delay,action,kind='continue'){
    clear(s.id); if(closed)return;
    const token=Symbol();const handle=(io.setTimeout||setTimeout)(()=>{if(timers.get(s.id)?.token!==token)return;timers.delete(s.id);if(!closed)void serial(s.id,action).catch(e=>failSafe(s,e));},Math.max(0,delay));
    timers.set(s.id,{handle,token,kind});
  }
  async function failSafe(s,e){clear(s.id);s.status='paused';s.shutdownEligible=false;s.reason='Controller error; inspect logs';try{await save(s);}catch{} log(`controller failure (${e?.name||'Error'})`);await io.release?.(s.id);}
  async function notify(s,text){try{await io.notify(s.id,text);}catch{log('Could not display status in session');}}
  async function finish(s,status,reason,eligible=false){
    clear(s.id);s.status=status;s.reason=reason;s.shutdownEligible=eligible&&!cancelled.has(s.id)&&!closed;s.nextAt=null;await save(s);
    await notify(s,`Unattended: ${status}: ${reason}. Checkpoint saved.`);
    if(canShutdown(s,{otherBusy:busy.size>0||otherActive(s.id),localAllowed:io.localAllowed,shutdownPending:true})){
      await notify(s,`Shutdown armed: ${Math.round(cfg.shutdownDelayMs/60000)} minutes. Use /unattended shutdown off or /unattended stop to cancel.`);
      schedule(s,cfg.shutdownDelayMs,async()=>{
        if(!canShutdown(s,{otherBusy:busy.size>0||otherActive(s.id),localAllowed:io.localAllowed,shutdownPending:true})){await io.release?.(s.id);return;}
        // No force, no sudo, no delayed OS shutdown outside this controller.
        const guard=()=>!closed&&!cancelled.has(s.id)&&!shutdownCancelled.has(s.id)&&!otherActive(s.id)&&!busy.size;
        try{
          if(!guard()||!await (io.powerSafe?.('shutdown',s.id)??true)||!guard()){await notify(s,'Shutdown cancelled: activity, permission or safety check.');return;}
          // Persist a disarmed checkpoint before the OS can terminate this process.
          s.autoShutdown=false;s.shutdownEligible=false;await save(s);
          await io.release?.(s.id);
          if(!guard()){await notify(s,'Shutdown cancelled: new activity or manual cancellation.');return;}
          await io.poweroff(guard,s.id);
        }catch{await notify(s,'Shutdown failed or was refused by the OS.');}
        finally{s.autoShutdown=false;s.shutdownEligible=false;await save(s);await io.release?.(s.id);}
      },'shutdown');
    }else{await io.release?.(s.id);}
  }
  async function waiting(s,decision){s.status='waiting';s.reason=decision.reason||'Temporary failure';s.nextAt=decision.until;s.resetAt=decision.resetAt||null;await save(s);schedule(s,decision.until-now(),()=>advance(s));}
  async function timedSleep(s,d){
    s.status='waiting';s.reason='Timed suspension pending';s.resetAt=new Date(d.reset).toISOString();s.nextAt=d.wakeAt;s.quotaWaitSince??=now();await save(s);
    await notify(s,`Timed suspension in ${Math.round(cfg.suspendGraceMs/1000)} seconds; wake ${new Date(d.wakeAt).toISOString()}. /unattend suspend off cancels.`);
    schedule(s,cfg.suspendGraceMs,async()=>{
      const guard=()=>!closed&&!cancelled.has(s.id)&&!suspendCancelled.has(s.id)&&s.autoSuspend&&!busy.has(s.id)&&!otherActive(s.id);
      if(!guard()){s.suspendSuppressed=true;await save(s);if(!cancelled.has(s.id))await advance(s);return;}
      // Fresh quota and reset immediately before any power action. Never sleep on stale data.
      let body;try{body=await io.quota(s);}catch{ s.suspendSuppressed=true;await save(s);await recovery(s);return; }
      const fresh=sleepDecision(body,s,now(),{...cfg,minSuspendMs:Math.max(60000,cfg.minSuspendMs-cfg.suspendGraceMs-15000)});
      if(!fresh||fresh.reset!==d.reset||!guard()){s.suspendSuppressed=true;await save(s);if(!cancelled.has(s.id))await advance(s);return;}
      s.lastSuspendReset=d.reset;s.status='suspending';s.reason='Timed suspension requested';await save(s);
      let result;
      try{result=await io.timedSuspend(s,d.wakeAt,guard,()=>!closed&&!cancelled.has(s.id));}catch{result={kind:'unsafe'};}
      if(closed||cancelled.has(s.id))return;
      s.status='waiting';s.suspendResult=result?.kind||'unsafe';
      // An early/uncertain wake must never cause immediate re-suspension or shutdown.
      if(result?.kind!=='woke'){s.suspendSuppressed=true;s.autoShutdown=false;s.shutdownEligible=false;}
      else{s.quotaWaitSince=null;s.failureSince=null;}
      await save(s);await notify(s,`Timed suspension result: ${s.suspendResult}; rechecking quota.`);
      if(result?.kind==='unsafe'){await finish(s,'paused','Timed suspension state uncertain; inspect RTC and inhibitors',false);return;}
      await advance(s);
    },'suspend');
  }
  async function checkQuota(s){
    let body;try{body=await io.quota(s);}catch(e){const c=classify(e);if(c==='temporary'||c==='quota'){return recovery(s);}await finish(s,'paused','Quota cannot be verified; no further inference authorized',false);return false;}
    const d=quotaDecision(body,now(),cfg.maxWaitMs);
    if(body?.usage)s.quotaSnapshot=Object.fromEntries(['rolling','weekly','monthly'].map(k=>[k,{status:body.usage[k]?.status,percent:body.usage[k]?.percent,resetsAt:body.usage[k]?.resetsAt}]));
    const sleep=io.suspendAllowed&&io.timedSuspend&&!otherActive(s.id)&&!busy.has(s.id)?sleepDecision(body,s,now(),cfg):null;
    if(sleep){s.failureSince=null;await timedSleep(s,sleep);return false;}
    if(d.kind==='pause'){s.resetAt=d.resetAt||null;await finish(s,'paused',d.reason,d.shutdown);return false;}
    if(d.kind==='wait'){
      s.quotaWaitSince??=now();
      if(d.until>s.quotaWaitSince+cfg.maxWaitMs+1000){await finish(s,'paused','Five-hour quota recovery exceeded one hour',true);return false;}
      await waiting(s,d);return false;
    }
    s.quotaWaitSince=null;s.resetAt=null;s.suspendSuppressed=false;s.lastSuspendReset=null;return true;
  }
  async function recovery(s){s.failureSince??=now();const d=retryDecision(s.failureSince,now(),cfg.maxWaitMs,cfg.retryMs);if(d.kind==='pause'){await finish(s,'paused',d.reason,true);return false;}await waiting(s,d);return false;}
  async function advance(s){
    if(closed||cancelled.has(s.id)||!['running','waiting'].includes(s.status)||busy.has(s.id))return;
    try{await io.hold?.(s.id);}catch(e){await failSafe(s,e);return;}
    if(closed||cancelled.has(s.id))return;
    if(s.rounds>=cfg.maxRounds||s.noProgress>=cfg.maxNoProgress){await finish(s,'paused','Stall/round safety limit reached; review required',false);return;}
    if(s.failureSince!=null&&now()-s.failureSince>=cfg.maxWaitMs){await finish(s,'paused','Recovery exceeded one hour',true);return;}
    if(!await checkQuota(s)||cancelled.has(s.id)||closed)return;
    if(!await io.sameModel(s)){await finish(s,'paused','Selected model changed or could not be verified',false);return;}
    if(s.candidate){
      try{const verdict=reviewVerdict(await io.review(s));if(verdict.complete){s.verifiedEvidence=verdict.evidence;const check=io.verify?await io.verify(s):{configured:false};if(check.configured&&!check.passed){s.reviewFeedback=check.feedback||'Configured verification command failed';s.candidate=null;}else{const eligible=check.configured===true&&check.passed===true;await finish(s,'completed',eligible?'Original objective reviewed and configured verification passed':'Original objective reviewed; no independent verification command configured, so completion shutdown disarmed',eligible);return;}}else{s.reviewFeedback=verdict.evidence;s.candidate=null;}}
      catch(e){await failed(s,e);return;}
      if(!await checkQuota(s))return;
    }
    if(closed||cancelled.has(s.id))return;
    s.status='running';s.nextAt=null;s.rounds++;s.lastProgressAt=s.progressAt||null;await save(s);
    try{
      if(s.needsCompact){s.needsCompact=false;await save(s);await io.compact(s);}
      else await io.prompt(s);
    }catch(e){await failed(s,e);}
  }
  async function failed(s,e){
    const c=classify(e);s.candidate=null;
    if(c==='manual'){await finish(s,'stopped','Execution interrupted',false);return;}
    if(c==='payment'||c==='auth'){await finish(s,'paused','Payment or authorization required; no retry or shutdown',false);return;}
    if(c==='compact'){s.compactions++;if(s.compactions>3){await finish(s,'paused','Repeated compaction failures',false);return;}s.needsCompact=true;s.status='running';await save(s);schedule(s,cfg.retryMs,()=>advance(s));return;}
    if(c==='quota'||c==='temporary'){s.failureSince??=now();if(c==='quota'){if(!await checkQuota(s))return;}await recovery(s);return;}
    await finish(s,'paused','Unclassified execution failure; manual review required',false);
  }
  async function command(id,arg,attachments={}){
    const raw=String(arg||'').trim(),parsed=parsePower(raw);
    // Synchronously disarm in-flight power operations before waiting for the session mutex.
    if(raw==='stop'){cancelled.add(id);suspendCancelled.add(id);shutdownCancelled.add(id);clear(id);}
    if(parsed?.flags?.suspend===false)suspendCancelled.add(id);
    if(parsed?.flags?.shutdown===false)shutdownCancelled.add(id);
    return serial(id,async()=>{
    let input=raw;let s=states.get(id);
    if(!s){const prior=await io.load(id);if(prior){s={...prior,autoShutdown:false,autoSuspend:false,status:prior.status==='completed'?'completed':'paused',shutdownEligible:false};states.set(id,s);}}
    const tell=async(t)=>io.notify(id,t);
    if(!input||input==='status'||input==='settings'){await tell(JSON.stringify({settings:cfg,state:s||null,pendingShutdown:timers.get(id)?.kind==='shutdown',pendingSuspend:timers.get(id)?.kind==='suspend',localSuspendAvailable:!!io.suspendAllowed,localShutdownAvailable:!!io.localAllowed},null,2));return;}
    if(parsed?.error){await tell('Invalid power options. Example: /unattend suspend on shutdown on [-- objective]');return;}
    const flags=parsed?.flags||{};
    if(parsed){
      if(flags.shutdown&&!io.localAllowed||flags.suspend&&!io.suspendAllowed){await tell('Requested local power capability is not enabled; no settings changed.');return;}
      if(parsed.objective){input=parsed.objective;if(['stop','status','settings'].includes(input)){await tell('Use power options with a new objective or resume, not another control command.');return;}}
      else{
        if(!s||!['running','waiting','suspending'].includes(s.status)&&Object.values(flags).includes(true)){await tell('Start or resume an unattended task before arming power options (or use -- objective).');return;}
        if(s){
          if(Object.hasOwn(flags,'shutdown')){s.autoShutdown=flags.shutdown;if(!flags.shutdown)s.shutdownEligible=false;}
          if(Object.hasOwn(flags,'suspend')){s.autoSuspend=flags.suspend;if(flags.suspend)s.suspendSuppressed=false;}
          if(timers.get(id)?.kind==='shutdown'&&flags.shutdown===false){clear(id);await io.release?.(id);}
          if(timers.get(id)?.kind==='suspend'&&flags.suspend===false){clear(id);schedule(s,0,()=>advance(s));}
          await save(s);
          if(Object.hasOwn(flags,'suspend'))suspendCancelled.delete(id);
          if(Object.hasOwn(flags,'shutdown'))shutdownCancelled.delete(id);
          if(flags.suspend===true&&s.status==='waiting'&&s.resetAt&&timers.get(id)?.kind!=='suspend')schedule(s,0,()=>advance(s));
        }
        await tell(`Power options: suspend ${s?.autoSuspend?'on':'off'}, shutdown ${s?.autoShutdown?'on':'off'}.`);return;
      }
    }
    if(input==='stop'){if(s){await finish(s,'stopped','Stopped manually',false);await io.interrupt(id);}else await tell('No unattended task.');return;}
    if(busy.has(id)||s&&['running','waiting','suspending'].includes(s.status)){await tell('Session already running; stop before starting a new task.');return;}
    if(input==='resume'){
      if(!s||s.status==='completed'){await tell('No resumable checkpoint.');return;}
      if(!await io.sameModel(s)){await tell('Select the original model and agent before resuming.');return;}
      s={...s,status:'running',autoShutdown:false,autoSuspend:false,shutdownEligible:false,rounds:0,noProgress:0,failureSince:null,quotaWaitSince:null,compactions:0,candidate:null};
    }else{
      const model=await io.model(id);if(model?.providerID!=='opencode-go'){await tell('Preview supports OpenCode Go only. Select an OpenCode Go model first.');return;}
      s={id,objective:input,model,attachments,status:'running',autoShutdown:false,autoSuspend:false,shutdownEligible:false,rounds:0,noProgress:0,compactions:0,failureSince:null,quotaWaitSince:null,candidate:null};
    }
    s.autoSuspend=flags.suspend===true;s.autoShutdown=flags.shutdown===true;s.suspendSuppressed=false;s.lastSuspendReset=null;
    cancelled.delete(id);suspendCancelled.delete(id);shutdownCancelled.delete(id);states.set(id,s);await save(s);try{await io.hold?.(id);}catch(e){await failSafe(s,e);return;}schedule(s,0,()=>advance(s));
  });}
  function event(ev){const id=ev.data?.sessionID;if(!id||closed)return Promise.resolve();
    if(ev.type==='session.execution.started'){busy.add(id);for(const [sid,s] of states)if(sid!==id&&s.status==='suspending')suspendCancelled.add(sid);for(const [sid,t] of timers)if(t.kind==='shutdown'){clear(sid);const s=states.get(sid);if(s){s.autoShutdown=false;s.shutdownEligible=false;void serial(sid,async()=>{await save(s);await io.release?.(sid);}).catch(e=>failSafe(s,e));}}return Promise.resolve();}
    if(ev.type.startsWith('session.execution.'))busy.delete(id);if(ev.type==='session.execution.interrupted'){clear(id);cancelled.add(id);suspendCancelled.add(id);shutdownCancelled.add(id);}
    const s=states.get(id);if(!s)return Promise.resolve();
    if(ev.id){if(seen.has(ev.id))return Promise.resolve();seen.add(ev.id);if(seen.size>2000)seen.delete(seen.values().next().value);}
    return serial(id,async()=>{
      if(ev.type==='session.execution.interrupted'){if(['running','waiting','suspending','completed','paused'].includes(s.status))await finish(s,'stopped','Execution interrupted',false);return;}
      if(s.status!=='running')return;
      if(ev.type==='session.execution.failed'){await failed(s,ev.data.error);return;}
      if(ev.type==='session.execution.succeeded'){
        s.failureSince=null;s.compactions=0;
        s.noProgress=s.progressAt&&s.progressAt!==s.lastProgressAt?0:s.noProgress+1;
        await save(s);schedule(s,1000,()=>advance(s));
      }
    });
  }
  async function report(id,input){return serial(id,async()=>{const s=states.get(id);if(!s||s.status!=='running')return 'No active unattended task.';const summary=String(input.summary||'').slice(0,6000);if(summary!==s.progress)s.progressAt=now();s.progress=summary;if(input.status==='blocked'){await finish(s,'paused','Agent reports blocker: '+s.progress,false);return 'Paused.';}s.candidate=input.status==='candidate'&&input.evidence?{summary:s.progress,evidence:String(input.evidence).slice(0,6000)}:null;await save(s);return s.candidate?'Completion candidate recorded; separate review required.':'Progress checkpoint saved.';});}
  async function close(){closed=true;for(const id of timers.keys())clear(id);for(const s of states.values()){s.autoShutdown=false;s.autoSuspend=false;s.shutdownEligible=false;if(['running','waiting','suspending'].includes(s.status)){s.status='paused';s.reason='Plugin unloaded; manual resume required';}try{await save(s);}catch{}await io.release?.(s.id);}}
  return {command,event,report,close,states,busy};
}
