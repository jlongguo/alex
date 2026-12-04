// R82：只管理本次创建的音频子进程。创建时立即订阅 close/error，避免错过快速退出。
import {spawn} from 'node:child_process';

const fail=code=>{throw Error(code);};
async function within(promise,ms){
 let timer;
 try{return await Promise.race([promise,new Promise(done=>{timer=setTimeout(()=>done(null),ms);})]);}
 finally{clearTimeout(timer);}
}
export function startManagedAudioChild(command,args,{label}={}){
 if(!['CAPTURE','PLAYBACK'].includes(label))fail('FULL_VOICE_CHILD_LABEL_INVALID');
 const child=spawn(command,args,{stdio:['ignore','ignore','ignore']});
 let result=null,spawnFailed=false;
 const completion=new Promise(done=>{
  child.once('error',()=>{spawnFailed=true;});
  child.once('close',(code,signal)=>{
   result={code,signal,spawnFailed};done(result);
  });
 });
 const stop=async()=>{
  if(result)return;
  // 只终止本次 spawn 得到的 ChildProcess，不按名称或系统 PID 批量清理。
  child.kill('SIGTERM');
  if(await within(completion,500))return;
  child.kill('SIGKILL');
  if(!await within(completion,2000))fail('FULL_VOICE_'+label+'_CLEANUP_FAILED');
 };
 return Object.freeze({
  async wait(timeoutMs){
   if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)
    fail('FULL_VOICE_CHILD_TIMEOUT_INVALID');
   const outcome=await within(completion,timeoutMs);
   if(!outcome){await stop();fail('FULL_VOICE_'+label+'_TIMEOUT');}
   if(outcome.spawnFailed||outcome.code!==0)fail('FULL_VOICE_'+label+'_FAILED');
  },
  stop,
  exited:()=>result!==null||child.exitCode!==null||child.signalCode!==null
 });
}
