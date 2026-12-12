// One elapsed-time budget for both the child announcement and the local HTTP probe.
import {setTimeout as sleep} from 'node:timers/promises';

export async function waitForBrowserTarget({
 probe, checkProcess, timeoutMs=25000, intervalMs=70,
 now=()=>performance.now(), pause=sleep,
}){
 const deadline=now()+timeoutMs;
 let lastError=null;
 while(now()<deadline){
  checkProcess();
  const remaining=Math.floor(deadline-now());
  if(remaining<=0)break;
  let target=null;
  try{target=await probe(Math.min(500,remaining));}
  catch(error){lastError=error;}
  checkProcess();
  if(target&&now()<deadline)return target;
  const wait=Math.min(intervalMs,deadline-now());
  if(wait>0)await pause(wait);
 }
 throw Error('R54_CHROME_DEVTOOLS_NOT_READY:'+
  String(lastError?.message??'cdp endpoint unavailable'),{cause:lastError});
}
