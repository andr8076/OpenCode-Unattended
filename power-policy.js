export const POWER_DEFAULTS=Object.freeze({autoSuspend:false,minSuspendMs:15*60000,maxSuspendMs:5*3600000,wakeBufferMs:60000,suspendGraceMs:30000});
// Only a valid, exhausted rolling window can authorize a timed-sleep candidate.
export function sleepDecision(body,state,now,cfg){
  if(!state.autoSuspend||state.suspendSuppressed)return null;
  const u=body?.usage;
  if(!u||!['rolling','weekly','monthly'].every(k=>u[k]&&['ok','rate-limited'].includes(u[k].status)&&typeof u[k].percent==='number'&&Number.isFinite(u[k].percent)&&u[k].percent>=0))return null;
  const exhausted=k=>u[k].status==='rate-limited'||u[k].percent>=100;
  if(exhausted('weekly')||exhausted('monthly')||!exhausted('rolling'))return null;
  const reset=Date.parse(u.rolling.resetsAt),delay=reset-now;
  if(!Number.isFinite(reset)||delay<cfg.minSuspendMs||delay>cfg.maxSuspendMs||state.lastSuspendReset===reset)return null;
  return {reset,wakeAt:reset+cfg.wakeBufferMs};
}
export function parsePower(input){
  if(!/^(?:suspend|shutdown)(?:\s|$)/.test(input))return null;
  const [head,...tail]=input.split(/\s+--\s+/),words=head.trim().split(/\s+/),flags={};
  if(words.length%2||tail.length>1)return {error:true};
  for(let i=0;i<words.length;i+=2){const [k,v]=words.slice(i,i+2);if(!['suspend','shutdown'].includes(k)||!['on','off'].includes(v)||Object.hasOwn(flags,k))return {error:true};flags[k]=v==='on';}
  if(tail.length&&!tail[0].trim())return {error:true};
  return {flags,objective:tail[0]?.trim()};
}
