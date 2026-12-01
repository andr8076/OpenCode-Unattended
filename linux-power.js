import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
const exec=promisify(execFile);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const HELPER='/usr/local/libexec/opencode-unattend-wake';
const SYSTEMCTL='/usr/bin/systemctl';
const LOGINCTL='/usr/bin/loginctl';
const BUSCTL='/usr/bin/busctl';
export const parseProperties=text=>Object.fromEntries(text.trim().split('\n').filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1)];}));
export function safeSessions(sessions,uid){
  // Only one local, locked, idle graphical user session. Manager sessions and greeters do not count as users.
  const users=sessions.filter(s=>!['manager','manager-early','greeter','background','background-light'].includes(s.Class));
  if(users.length!==1)return false;
  const s=users[0];return s.User===String(uid)&&s.Remote==='no'&&s.Active==='yes'&&['wayland','x11'].includes(s.Type)&&s.LockedHint==='yes'&&s.IdleHint==='yes';
}
export function createLinuxPower({log=()=>{},run=async(p,a)=> (await exec(p,a,{timeout:15000,maxBuffer:65536,env:{...process.env,LC_ALL:'C'},shell:false})).stdout,read=readFile,delay=sleep,clock=Date.now,mono=()=>Number(process.hrtime.bigint()/1000000n),platform=process.platform,uid=process.getuid?.(),start=spawn,otherWorkSafe=async()=>true}={}){
  const inhibitors=new Map();
  let working=false;
  async function hold(id){
    if(platform!=='linux'||inhibitors.has(id))return;
    // The marker is emitted only after systemd-inhibit has acquired its lock; no shell is involved.
    const p=start('/usr/bin/systemd-inhibit',['--what=sleep:idle','--mode=block','--who=OpenCode Unattended','--why=Unattended coding','/usr/bin/python3','-I','-c','import sys; print("READY",flush=True); sys.stdin.buffer.read()'],{stdio:['pipe','pipe','ignore'],shell:false});
    inhibitors.set(id,p);p.stdin?.on('error',()=>{});
    p.once('exit',()=>{if(inhibitors.get(id)===p)inhibitors.delete(id);});
    try{await new Promise((resolve,reject)=>{let buf='';const timer=setTimeout(()=>reject(new Error('Inhibitor not confirmed')),5000);const done=(e)=>{clearTimeout(timer);e?reject(e):resolve();};p.once('error',done);p.once('exit',()=>done(new Error('Inhibitor exited')));p.stdout.on('data',d=>{buf+=d;if(buf.includes('READY\n'))done();});});}catch{await release(id);log('Sleep/idle inhibition could not be confirmed');throw new Error('Sleep/idle inhibition unavailable');}
  }
  async function release(id){const p=inhibitors.get(id);if(!p)return;inhibitors.delete(id);await new Promise(resolve=>{if(p.exitCode!==null||p.signalCode!==null)return resolve();const timer=setTimeout(()=>{p.kill('SIGTERM');resolve();},3000);p.once('exit',()=>{clearTimeout(timer);resolve();});p.stdin?.end();});}
  async function desktopSafe(){
    if(platform!=='linux'||!Number.isInteger(uid)||uid===0)return false;
    try{const raw=await run(LOGINCTL,['list-sessions','--no-legend','--no-pager']);const ids=raw.trim().split('\n').filter(Boolean).map(l=>l.trim().split(/\s+/)[0]);if(!ids.length||ids.some(i=>!/^[A-Za-z0-9_-]+$/.test(i)))return false;
      const sessions=await Promise.all(ids.map(async id=>parseProperties(await run(LOGINCTL,['show-session',id,'--no-pager','-p','User','-p','Class','-p','Type','-p','Remote','-p','Active','-p','LockedHint','-p','IdleHint']))));return safeSessions(sessions,uid);
    }catch{return false;}
  }
  async function can(action){try{return (await run(BUSCTL,['--system','call','org.freedesktop.login1','/org/freedesktop/login1','org.freedesktop.login1.Manager',action==='shutdown'?'CanPowerOff':'CanSuspend'])).trim()==='s "yes"';}catch{return false;}}
  async function otherInhibitorsSafe(id){
    try{
      const locks=JSON.parse(await run('/usr/bin/systemd-inhibit',['--list','--json=short']));
      const own=inhibitors.get(id)?.pid;
      return Array.isArray(locks)&&!locks.some(x=>x.who==='OpenCode Unattended'&&x.pid!==own);
    }catch{return false;}
  }
  async function powerSafe(action,id){return await desktopSafe()&&await can(action)&&await otherInhibitorsSafe(id)&&await otherWorkSafe();}
  async function timedSuspend(s,wakeAt,guard,alive=guard){
    if(working||!guard()||!await desktopSafe()||!inhibitors.has(s.id))return {kind:'refused'};
    working=true;const epoch=Math.ceil(wakeAt/1000);let armed=false,result={kind:'refused'};
    try{
      // Do not touch RTC directly. systemd owns the wake timer; decline an existing RTC alarm rather than competing.
      const existing=(await read('/sys/class/rtc/rtc0/wakealarm','utf8')).trim();if(existing&&existing!=='0')return result;
      if(!guard()||wakeAt-clock()<60000)return result;
      try{await run('/usr/bin/sudo',['-n',HELPER,'arm',String(epoch)]);armed=true;}catch{result={kind:'unsafe'};return result;}
      if(!guard()||!await desktopSafe())return result;
      await release(s.id);
      if(!guard()||!await powerSafe('suspend',s.id)||!guard())return result;
      const beforeWall=clock(),beforeMono=mono();
      try{await run(SYSTEMCTL,['--no-ask-password','--check-inhibitors=yes','suspend']);}catch{result={kind:'unsafe'};return result;}
      // systemctl returns when queued, not when resumed. Observe the monotonic-vs-wall clock gap.
      // No new inference until a real suspend interval is observed. A missing signal pauses safely.
      for(let i=0;i<60;i++){
        const elapsed=(clock()-beforeWall)-(mono()-beforeMono);
        if(elapsed>3000){result={kind:clock()>=wakeAt-5000?'woke':'early'};break;}
        await delay(500);
      }
      if(result.kind==='refused')result={kind:'unsafe'};
      return result;
    }catch{result={kind:'unsafe'};return result;}
    finally{
      // Mutate the returned result on cleanup failure, so controller pauses rather than guessing.
      if(armed)try{await run('/usr/bin/sudo',['-n',HELPER,'cancel',String(epoch)]);}catch{result.kind='unsafe';log('Could not confirm wake timer cleanup');}
      try{if(alive())await hold(s.id);}catch{result.kind='unsafe';}
      working=false;
    }
  }
  async function poweroff(guard=()=>true,id){if(!await powerSafe('shutdown',id)||!guard())throw new Error('Poweroff safety check failed');await run(SYSTEMCTL,['--no-ask-password','--check-inhibitors=yes','poweroff']);}
  return {hold,release,powerSafe,poweroff,timedSuspend};
}
