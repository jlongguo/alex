import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {startManagedAudioChild} from '../scripts/managed-audio-child.mjs';
import {listIsolatedProviderFaults,runIsolatedProviderFaultDrill} from '../scripts/voice-provider-fault-drill.mjs';

test('R82 已退出的音频子进程仍能被正确等待，不会丢失退出事件',async()=>{
 const child=startManagedAudioChild(process.execPath,['-e','process.exit(0)'],{label:'CAPTURE'});
 try{
  for(let i=0;i<100&&!child.exited();i++)await sleep(20);
  assert.equal(child.exited(),true);
  await child.wait(1000);
 }finally{await child.stop();}
});
test('R82 非零退出与 spawn 失败都返回稳定错误码',async()=>{
 for(const [command,args] of [[process.execPath,['-e','process.exit(2)']],
  ['alex-r82-no-such-executable-7b9d',[]]]){
  const child=startManagedAudioChild(command,args,{label:'PLAYBACK'});
  try{await assert.rejects(child.wait(5000),/FULL_VOICE_PLAYBACK_FAILED/);}
  finally{await child.stop();}
 }
});
test('R82 超时子进程被回收，重复 stop 不泄漏进程',async()=>{
 const child=startManagedAudioChild(process.execPath,['-e','setInterval(()=>{},1000)'],{label:'CAPTURE'});
 try{await assert.rejects(child.wait(100),/FULL_VOICE_CAPTURE_TIMEOUT/);assert.equal(child.exited(),true);}
 finally{await child.stop();await child.stop();}
});
for(const id of listIsolatedProviderFaults()){
 test('R82 实际本机 HTTP 故障及恢复：'+id,{timeout:15000},async()=>{
  const result=await runIsolatedProviderFaultDrill(id);
  assert.equal(result.status,'passed');
  assert.equal(result.observedFaultCode,result.expectedFaultCode);
  assert.equal(result.healthyTurn,true);
  assert.deepEqual(result.transport,{requests:4,faultRequests:1,healthyRequests:3});
  assert.equal(result.externalProviderVerified,false);
  assert.equal(result.physicalHardwareVerified,false);
  assert.equal(result.releaseApproved,false);
 });
}
test('R82 未知故障场景拒绝执行',async()=>{
 await assert.rejects(runIsolatedProviderFaultDrill('arbitrary'),/R82_FIXTURE_SCENARIO_INVALID/);
});
