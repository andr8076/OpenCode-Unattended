export const HOUR = 3600000;
export const DEFAULTS = Object.freeze({autoShutdown:false, shutdownDelayMs:300000, maxWaitMs:HOUR, retryMs:30000, maxRounds:50, maxNoProgress:4, autoSwitchModel:false, allowAdditionalCharges:false});
export function quotaDecision(body, now=Date.now(), maxWait=HOUR) {
  const u=body?.usage;
  if (!u || ['rolling','weekly','monthly'].some(k=>!u[k] || !['ok','rate-limited'].includes(u[k].status) || !Number.isFinite(u[k].percent) || u[k].percent<0)) return {kind:'pause',reason:'Unrecognized quota response',shutdown:false};
  for(const k of ['monthly','weekly']) if(u[k].status==='rate-limited' || u[k].percent>=100) return {kind:'pause',reason:`${k} quota exhausted`,shutdown:true,resetAt:u[k].resetsAt};
  if(u.rolling.status==='rate-limited' || u.rolling.percent>=100) {
    const reset=Date.parse(u.rolling.resetsAt);
    if(!Number.isFinite(reset)) return {kind:'pause',reason:'Rolling quota reset unknown',shutdown:false};
    if(reset-now>maxWait) return {kind:'pause',reason:'Five-hour quota reset exceeds one hour',shutdown:true,resetAt:u.rolling.resetsAt};
    return {kind:'wait',reason:'Five-hour quota exhausted',until:Math.max(now+1000,reset+1000),resetAt:u.rolling.resetsAt};
  }
  return {kind:'go'};
}
export function classify(error) {
  const e=error||{}, s=Number(e.status??e.statusCode??e.data?.statusCode), t=String(e.type??'')+' '+String(e.message??'');
  if(s===402 || /payment required|insufficient (funds|balance)|billing|subscription required/i.test(t)) return 'payment';
  if(s===401||s===403||/unauthorized|forbidden|invalid.api.key|authentication/i.test(t)) return 'auth';
  if(/compaction\.interrupted|cancelled|canceled|aborted|interrupted/i.test(t)) return 'manual';
  if(/context.?(length|window|overflow)|context_length_exceeded|compaction\.failed/i.test(t)) return /cannot be reduced|unsupported|output token limit/i.test(t)?'unknown':'compact';
  if(s===429||/rate.?limit|quota|too many requests/i.test(t)) return 'quota';
  if(s===408||s>=500&&s<=599||/network|fetch failed|ECONN|ENET|EAI_AGAIN|ENOTFOUND|timeout|timed out|overloaded|unavailable|connection reset|socket/i.test(t)) return 'temporary';
  return 'unknown';
}
export function retryDecision(first,now=Date.now(),maxWait=HOUR,interval=30000){const start=first??now; const deadline=start+maxWait; return now>=deadline?{kind:'pause',reason:'Recovery exceeded one hour',shutdown:true}:{kind:'wait',until:Math.min(deadline,now+interval),first:start};}
export function canShutdown(state,{otherBusy=false,localAllowed=false,shutdownPending=false}={}){return state?.autoShutdown===true && localAllowed && shutdownPending && !otherBusy && ['completed','paused'].includes(state.status) && state.shutdownEligible===true;}
export function reviewVerdict(text){try{const obj=JSON.parse(String(text).trim());if(obj.complete===true&&typeof obj.evidence==='string'&&obj.evidence.trim().length>=10&&obj.tests==='passed')return {complete:true,evidence:obj.evidence};return {complete:false,evidence:String(obj.reason||'Completion not verified').slice(0,2000)};}catch{return {complete:false,evidence:'Reviewer response invalid'};}}
