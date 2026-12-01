// Explicitly invoked local shutdown test. Does not spend credits or alter configuration.
import {createController} from './controller.js';
import {createLinuxPower} from './linux-power.js';
import {noActiveExecutions} from './adapter.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,mkdir,open,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {homedir} from 'node:os';
const exec=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const id='local-shutdown-smoke',dir=join(process.env.XDG_STATE_HOME||join(homedir(),'.local','state'),'opencode-unattended');
if(process.platform!=='linux'||process.getuid()===0||!process.stdin.isTTY||process.argv.length!==3||process.argv[2]!=='--poweroff'){
  console.error('Run locally as your regular user: node shutdown-smoke.mjs --poweroff');process.exit(1);
}
await mkdir(dir,{recursive:true,mode:0o700});
async function durable(name,data){
  const target=join(dir,name),temp=target+'.'+process.pid+'.tmp',f=await open(temp,'wx',0o600);
  try{await f.writeFile(JSON.stringify(data,null,2)+'\n');await f.sync();}finally{await f.close();}
  await rename(temp,target);const d=await open(dir,'r');try{await d.sync();}finally{await d.close();}
}
const boot=(await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim();
const otherWorkSafe=async()=>{try{return noActiveExecutions((await exec('/usr/bin/opencode',['api','session.active'],{timeout:10000})).stdout);}catch{return false;}};
const run=async(program,args)=>{
  const {stdout}=await exec(program,args,{timeout:15000,maxBuffer:65536,env:{...process.env,LC_ALL:'C'},shell:false});
  // User starts this test explicitly; only the test relaxes screen lock and idle hints.
  return program==='/usr/bin/loginctl'&&args[0]==='show-session'?stdout.replace(/^LockedHint=no$/m,'LockedHint=yes').replace(/^IdleHint=no$/m,'IdleHint=yes'):stdout;
};
const power=createLinuxPower({run,otherWorkSafe});
let c,state,cancelled=false,requested=false,failed=false;
const report=async(status,extra={})=>durable('shutdown-smoke.json',{status,boot,at:new Date().toISOString(),...extra});
const cancel=()=>{cancelled=true;};
process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
try{
  await report('started');
  if(!await power.powerSafe('shutdown',id))throw Error('Poweroff preflight refused (active sessions, permission, desktop or inhibitors).');
  console.log('Save all work. This test will actually shut down your PC in 30 seconds. Ctrl+C cancels.');
  const model={providerID:'opencode-go',id:'local-test-fixture',agent:'build'};
  const io={...power,localAllowed:true,suspendAllowed:false,
    save:async s=>{state=structuredClone(s);await durable('shutdown-smoke-checkpoint.json',state);},load:async()=>null,
    model:async()=>model,sameModel:async()=>true,
    notify:async(_,text)=>console.log(text),
    quota:async()=>({usage:{rolling:{status:'ok',percent:0},weekly:{status:'rate-limited',percent:100,resetsAt:new Date(Date.now()+86400000).toISOString()},monthly:{status:'ok',percent:0}}}),
    prompt:async()=>{throw Error('Inference is forbidden in this test');},
    interrupt:async()=>{},
    poweroff:async(guard,sid)=>{
      if(cancelled||!guard()||state?.autoShutdown!==false||state?.shutdownEligible!==false)throw Error('Shutdown guard or durable checkpoint refused.');
      await report('poweroff-requested',{checkpoint:state.status,reason:state.reason,disarmed:true});
      await power.poweroff(()=>!cancelled&&guard(),sid);
      requested=true;
    }
  };
  c=createController(io,{shutdownDelayMs:30000,maxRounds:1});
  await c.command(id,'shutdown on -- Local shutdown test; no real inference');
  const end=Date.now()+65000;
  while(!requested&&!cancelled&&Date.now()<end)await sleep(250);
  if(cancelled){await c.command(id,'shutdown off');await report('cancelled');console.log('Cancelled.');}
  else if(!requested)throw Error('No successful poweroff request; inspect the test output.');
  else console.log('Poweroff requested. After switching the PC back on, verify the previous boot journal.');
}catch(e){failed=true;await report('failed',{reason:e.message});console.error('FAIL:',e.message);}
finally{if(c)await c.close();await power.release(id);if(failed)process.exitCode=1;}
