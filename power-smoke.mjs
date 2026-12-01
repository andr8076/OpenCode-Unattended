// Explicit, local hardware integration test. Never performs a shutdown or real inference.
import {createController} from './controller.js';
import {createLinuxPower} from './linux-power.js';
import {noActiveExecutions} from './adapter.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFile, mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
const exec=promisify(execFile);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const id='local-power-smoke';
const dir=join(process.env.XDG_STATE_HOME||join(homedir(),'.local','state'),'opencode-unattended');
const reportPath=join(dir,'power-smoke.json');
const otherWorkSafe=async()=>{try{return noActiveExecutions((await exec('/usr/bin/opencode',['api','session.active'],{timeout:10000})).stdout);}catch{return false;}};
// The operator explicitly starts this local test and saves their work first.
// Relax only the test's lock/idle hints; keep all other desktop, activity,
// timer, inhibitor, authorization and wake verification checks unchanged.
const testRun=async(program,args)=>{
  const {stdout}=await exec(program,args,{timeout:15000,maxBuffer:65536,env:{...process.env,LC_ALL:'C'},shell:false});
  if(program==='/usr/bin/loginctl'&&args[0]==='show-session'){
    return stdout.replace(/^LockedHint=no$/m,'LockedHint=yes').replace(/^IdleHint=no$/m,'IdleHint=yes');
  }
  return stdout;
};
const power=createLinuxPower({otherWorkSafe,run:testRun});
let c, state, observed=null, prompts=0, checks=0, afterWakeChecks=0, result={status:'failed'};
await mkdir(dir,{recursive:true,mode:0o700});
async function saveResult(){await writeFile(reportPath,JSON.stringify(result,null,2)+'\n',{mode:0o600});}
try{
  if(process.platform!=='linux'||process.getuid()===0||!process.stdin.isTTY)throw Error('Run as your regular user in a local terminal.');
  if(!await otherWorkSafe())throw Error('Another OpenCode execution is active.');
  console.log('This local test permits an unlocked desktop. The installed plugin safety rules are unchanged.');
  console.log('Save all work. The computer will suspend in about 15 seconds. Press Ctrl+C now to cancel.');
  await sleep(12000);
  if(!await otherWorkSafe())throw Error('Another OpenCode execution became active.');
  console.log('If it does not wake within three minutes of sleeping, wake it manually.');
  // logind reports CanSuspend=inhibited while our own sleep inhibitor is held.
  // Check capability before acquiring it; the adapter rechecks after release.
  if(!await power.powerSafe('suspend',id))throw Error('Remaining desktop or power safety checks did not pass.');
  await power.hold(id);
  const reset=Date.now()+120000;
  const model={providerID:'opencode-go',id:'local-test-fixture',agent:'build'};
  const io={...power,localAllowed:false,suspendAllowed:true,
    save:async s=>{state=structuredClone(s);},load:async()=>null,
    model:async()=>model,sameModel:async()=>true,
    notify:async(_,text)=>console.log(text),
    quota:async()=>{checks++;if(observed==='woke')afterWakeChecks++;const exhausted=Date.now()<reset;
      return {usage:{rolling:{status:exhausted?'rate-limited':'ok',percent:exhausted?100:0,resetsAt:new Date(reset).toISOString()},weekly:{status:'ok',percent:0},monthly:{status:'ok',percent:0}}};},
    timedSuspend:async(...args)=>{const r=await power.timedSuspend(...args);observed=r.kind;return r;},
    prompt:async()=>{prompts++;setImmediate(async()=>{await c.event({type:'session.execution.started',data:{sessionID:id}});await c.report(id,{status:'candidate',summary:'Local wake test fixture resumed',evidence:'Verified simulated quota reset after real wake'});await c.event({type:'session.execution.succeeded',data:{sessionID:id}});});},
    review:async()=>JSON.stringify({complete:true,tests:'passed',evidence:'Local fixture resumed after the physical wake test'}),
    verify:async()=>({configured:false}),interrupt:async()=>{},
    poweroff:async()=>{throw Error('Shutdown is forbidden in this test');}};
  // Short intervals apply only to this standalone test, never to the installed plugin.
  c=createController(io,{minSuspendMs:60000,wakeBufferMs:5000,suspendGraceMs:3000,maxRounds:3});
  await c.command(id,'suspend on -- Complete the local wake fixture');
  const end=Date.now()+240000;
  while(Date.now()<end&&state?.status!=='completed'&&!(observed&&observed!=='woke')&&state?.status!=='paused'){await sleep(250);}
  if(state?.status!=='completed'||observed!=='woke'||prompts!==1||afterWakeChecks<1)throw Error('Wake/resume cycle did not complete successfully.');
  result={status:'passed',observed,prompts,quotaChecks:checks,postWakeQuotaChecks:afterWakeChecks,finalState:state.status,completedAt:new Date().toISOString()};
  console.log('PASS: real suspend and wake, quota recheck, and simulated task continuation.');
}catch(e){result={status:'failed',observed,prompts,quotaChecks:checks,postWakeQuotaChecks:afterWakeChecks,finalState:state?.status??null,reason:e.message,completedAt:new Date().toISOString()};console.error('FAIL:',e.message);process.exitCode=1;}
finally{if(c)await c.close();await power.release(id);await saveResult();console.log('Result saved:',reportPath);}
