#!/usr/bin/env node
// Virtual device client: prints and acknowledges simulated actions only.
// It NEVER connects to GPIOs, motors, smart home actuators or audio hardware.
const endpoint=new URL(process.env.ALEX_BASE_URL??'http://127.0.0.1:4317');
if(endpoint.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)||endpoint.username||endpoint.password||endpoint.search)throw new Error('LOCAL_VIRTUAL_DEVICE_ONLY');
const deviceId=process.env.ALEX_DEVICE_ID,token=process.env.ALEX_DEVICE_TOKEN;
if(!/^dev-[0-9a-f-]{36}$/.test(deviceId??'')||!/^[0-9a-f]{64}$/.test(token??''))throw new Error('ALEX_DEVICE_ID_AND_TOKEN_REQUIRED');
const bearer={'Authorization':`Bearer ${token}`};
const caps=['sim.navigation.goto','display.face','audio.output'];
const sleep=t=>new Promise(resolve=>setTimeout(resolve,t));
const backend=process.env.ALEX_NAV_BACKEND??'grid';
const {VirtualPresentationRuntime}=await import('./virtual-presentation.mjs');
const presentation=new VirtualPresentationRuntime();
if(!['grid','ros2'].includes(backend))throw new Error('INVALID_NAV_BACKEND');
const {GridNavigationBridge}=await import('./navigation-simulator.mjs');
let nav;
if(backend==='ros2'){
  if(process.env.ALEX_ROS_SIMULATION_ONLY!=='1')throw new Error('ROS2_SIMULATION_ONLY_FLAG_REQUIRED');
  const {Nav2SimulationBridge}=await import('./ros2-navigation.mjs');
  nav=new Nav2SimulationBridge({simulationOnly:true});
}else nav=new GridNavigationBridge({stepDelayMs:Number(process.env.ALEX_SIM_STEP_MS??25),obstaclePresent:process.env.ALEX_SIM_OBSTACLE==='1'});

let stopping=false,streamController=null,activeNavigationId=null;const processed=new Set(),running=new Set(),cancelled=new Set();
// 连接丢失时停止当前执行，绝不把重连当作恢复旧任务的许可。
function cancelActive(){for(const id of running)cancelled.add(id);}
async function request(path,method='GET',payload,signal){
  const timeout=AbortSignal.timeout(8000);
  const r=await fetch(new URL(path,endpoint),{method,headers:{...bearer,...(payload?{'Content-Type':'application/json'}:{})},body:payload?JSON.stringify(payload):undefined,signal:signal?AbortSignal.any([signal,timeout]):timeout});
  const result=await r.json();if(!r.ok)throw new Error(result.error||result.message||`HTTP_${r.status}`);return result;
}
async function run(job,lease,signal){
  if(!job||job.deviceId!==deviceId||processed.has(job.id)||running.has(job.id)||cancelled.has(job.id))return;
  const isCancelled=()=>stopping||signal.aborted||performance.now()>=lease.deadline||cancelled.has(job.id);
  if(isCancelled())return;
  const feedback=(path,payload)=>request('/api/gateway/'+path,'POST',{...payload,deviceId,jobId:job.id,leaseId:lease.id},signal);
  running.add(job.id);
  try{
    const started=await feedback('result',{status:'running'});
    // 已由另一条连接确认 running 的任务不重新执行。
    if(!started.ok||started.duplicate||isCancelled())return;
    console.log(`[virtual] ${job.capability}: ${JSON.stringify(job.params)}`);
    if(job.capability==='sim.navigation.goto'){
      // 旧导航取消尚未退出时，不允许同一 nav bridge 执行第二个目标。
      if(activeNavigationId!==null){
        await feedback('result',{status:'failed',reason:'Previous simulation navigation still stopping'});return;
      }
      activeNavigationId=job.id;
      const outcome=await nav.navigate(job.params.destination,{
        isCancelled,
        onFeedback:async update=>{
          if(isCancelled())throw Error('DEVICE_LEASE_EXPIRED');
          const result=await feedback('telemetry',update);
          if(!result.ok)throw new Error(result.message||'NAVIGATION_FEEDBACK_REJECTED');
        }
      });
      if(outcome.status==='cancelled'||isCancelled())return;
      if(outcome.status!=='arrived'){
        await feedback('result',{status:'failed',reason:'Simulated route blocked'});
        return;
      }
    }else if(['display.face','audio.output'].includes(job.capability)){
      const observed=await presentation.render(job,{isCancelled});
      if(!observed||isCancelled())return;
      const receipt=await feedback('presentation',{
        sequence:1,phase:'rendered',
        kind:job.capability,observed
      });
      if(!receipt.ok)throw new Error('VIRTUAL_PRESENTATION_REJECTED');
    }else throw new Error('UNSUPPORTED_VIRTUAL_CAPABILITY');
    if(isCancelled())return;
    const finished=await feedback('result',{status:'succeeded'});
    if(finished.ok){processed.add(job.id);if(processed.size>256)processed.delete(processed.values().next().value);console.log(`[virtual] completed ${job.id}`);}
  }catch(e){
    if(!isCancelled()){
      console.error('[virtual] task:',e.message);
      try{await feedback('result',{status:'failed',reason:'Virtual action failed'});}
      catch(error){if(!isCancelled())console.error('[virtual] failure receipt:',error.message);}
    }
  }
  finally{if(activeNavigationId===job.id)activeNavigationId=null;running.delete(job.id);cancelled.delete(job.id);}
}
async function receive(){
  const url=new URL(`/api/gateway/stream?deviceId=${encodeURIComponent(deviceId)}`,endpoint);
  const controller=new AbortController();streamController=controller;
  const signal=controller.signal,openedAt=performance.now();
  let lease=null,renewal;
  // 从发出请求时计算本地截止，慢回执不能把设备有效期延长到服务端之后。
  const renew=async()=>{
    const requestedAt=performance.now();
    try{
      const receipt=await request('/api/devices/heartbeat','POST',{deviceId,leaseId:lease.id},signal);
      if(signal.aborted||performance.now()>=lease.deadline||receipt.leaseTtlMs!==lease.ttl)throw Error('DEVICE_LEASE_EXPIRED');
      lease.deadline=requestedAt+lease.ttl;
      renewal=setTimeout(renew,lease.ttl/3);
    }catch(error){
      if(!signal.aborted)console.error('[virtual] lease renewal:',error.message);
      controller.abort();
    }
  };
  let watchdog;const arm=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>controller.abort(),25000);};
  arm();
  try{
  const r=await fetch(url,{headers:bearer,signal});if(!r.ok)throw new Error(`STREAM_HTTP_${r.status}`);
  let buffer='',event='';const decoder=new TextDecoder();
  for await (const data of r.body){
    arm();
    if(stopping||controller.signal.aborted)break;
    buffer+=decoder.decode(data,{stream:true});
    if(buffer.length>64_000)throw new Error('INVALID_STREAM_FRAME');
    const lines=buffer.split('\n');buffer=lines.pop()??'';
    for(const line of lines){
      if(line.startsWith('event: '))event=line.slice(7).trim();
      if(!line.startsWith('data: '))continue;
      const message=JSON.parse(line.slice(6));
      if(event==='ready'){
        if(lease||message.deviceId!==deviceId||typeof message.leaseId!=='string'||
          !Number.isSafeInteger(message.leaseTtlMs)||message.leaseTtlMs<3000||message.leaseTtlMs>30000||
          performance.now()>=openedAt+message.leaseTtlMs)throw Error('INVALID_DEVICE_LEASE');
        lease={id:message.leaseId,ttl:message.leaseTtlMs,deadline:openedAt+message.leaseTtlMs};
        renewal=setTimeout(renew,Math.max(0,openedAt+lease.ttl/3-performance.now()));
        console.log('[virtual] waiting for parent capability approval');
        for(const job of message.pending??[])void run(job,lease,signal);
      }
      if(event==='gateway-event'){
        if(message.type==='job.queued'&&lease)void run(message.job,lease,signal);
        if(['job.cancelled','job.stopped'].includes(message.type)&&message.job&&running.has(message.job.id))cancelled.add(message.job.id);
        if(message.type==='device.revoked')throw new Error('DEVICE_REVOKED');
      }
    }
  }
  }finally{
    controller.abort();clearTimeout(watchdog);clearTimeout(renewal);cancelActive();
    if(streamController===controller)streamController=null;
  }
}
function shutdown(){stopping=true;cancelActive();streamController?.abort();}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
// Fail clearly before sending device credentials to a demo server.
async function assertLocalFamilyServer() {
  let response;
  try {
    response=await fetch(new URL('/api/health',endpoint),{signal:AbortSignal.timeout(5000)});
  } catch {
    throw new Error('ALEX_SERVER_UNREACHABLE: start Alex using bash scripts/start-local.sh on port 4317');
  }
  if(!response.ok)throw new Error(`ALEX_SERVER_HEALTH_HTTP_${response.status}`);
  const health=await response.json();
  if(health.authMode!=='local'){
    throw new Error('LOCAL_AUTH_REQUIRED: the running server is in demo mode; stop it, then run bash scripts/start-local.sh before starting the virtual device');
  }
}
await assertLocalFamilyServer();
await request('/api/devices/capabilities','POST',{deviceId,capabilities:caps,protocolVersion:4});
while(!stopping){
  try{await receive();}
  catch(e){
    if(e.message==='DEVICE_REVOKED'||e.message==='STREAM_HTTP_401'){console.error('[virtual] authorization revoked');break;}
    if(!stopping)console.error('[virtual] stream reconnect:',e.message);
  }
  if(!stopping)await sleep(1000);
}
