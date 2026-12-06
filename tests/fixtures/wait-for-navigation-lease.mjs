import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

export async function waitForNavigationLease(base,cookie,deviceId){
 const deadline=performance.now()+6000;
 // 能力声明先于 SSE 租约，派发前用服务端的 online 判定等待实际连接。
 while(performance.now()<deadline){
  const response=await fetch(base+'/api/voice-action/targets',{
   headers:{Cookie:cookie},signal:AbortSignal.timeout(1000)
  });
  assert.equal(response.status,200);
  const {targets}=await response.json();
  if(targets.some(target=>target.deviceId===deviceId&&target.online))return;
  await delay(75);
 }
 assert.fail('已批准的虚拟设备未取得导航租约');
}
