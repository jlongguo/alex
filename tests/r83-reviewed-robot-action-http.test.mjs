import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';

const cwd=resolve(import.meta.dirname,'..');
const files={
 STATE_FILE:'state.json',AUDIT_FILE:'audit.jsonl',MEMORY_FILE:'memory.json',
 DEVICES_FILE:'devices.json',PROFILES_FILE:'profiles.json',
 LEARNER_CREDENTIALS_FILE:'credentials.json',ALEX_LEARNER_PRIVACY_FILE:'privacy.json',
 ALEX_LEARNING_PLANS_FILE:'learning-plans.json',GATEWAY_FILE:'gateway.json',
 WORKFLOW_FILE:'workflows.json',PLAN_FILE:'plans.json',PROPOSAL_FILE:'proposals.json',
 ALEX_CONVERSATION_FILE:'conversations.json',ALEX_SKILL_GOVERNANCE_FILE:'skill-governance.json',
 ALEX_SKILL_TRUST_FILE:'skill-trust.json',ALEX_SKILL_PACKAGES_FILE:'skill-packages.json',
 ALEX_SKILL_TRANSACTIONS_FILE:'skill-transactions.json',ALEX_SKILL_BATCH_WAL_FILE:'skill-batch-wal.json',
 ALEX_RELEASE_APPROVAL_FILE:'release-approvals.json',ALEX_SERVER_LOCK_FILE:'server.lock'
};
const envFor=dir=>({
 HOST:'127.0.0.1',PORT:'0',AUTH_MODE:'local',ALEX_PARENT_PASSWORD:'r83-isolated-test-parent',
 ALEX_CHILD_PIN:'683683',AGENT_PROVIDER:'rules',ALEX_CHAT_PROVIDER:'offline',
 ALEX_AUDIO_PROVIDER:'disabled',ALEX_REALTIME_PROVIDER:'disabled',ALEX_SPEECH_STREAM_PROVIDER:'disabled',
 ALEX_CONVERSATION_PERSIST:'0',ALEX_SPEECH_PROVIDER_USAGE_FILE:'',
 ALEX_SPEECH_PROVIDER_BILLING_FILE:'',ALEX_SPEECH_DELIVERY_LEDGER_FILE:'',
 ...Object.fromEntries(Object.entries(files).map(([key,name])=>[key,join(dir,name)]))
});
async function stop(child){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 const done=once(child,'exit');child.kill('SIGTERM');
 const [code]=await done;assert.equal(code,0);
}
async function boot(env){
 const child=spawn(process.execPath,['scripts/server.mjs'],{cwd,env:{...process.env,...env},
  stdio:['ignore','pipe','pipe']});
 let out='',err='',base=null,spawnError=null;
 child.once('error',error=>{spawnError=error;});
 child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
 child.stdout.on('data',chunk=>{
  out=(out+chunk).slice(-4096);
  const match=out.match(/Home Agent OS ready → (http:\/\/127\.0\.0\.1:\d+)\r?\n/);
  if(match)base=match[1];
 });
 child.stderr.on('data',chunk=>{err=(err+chunk).slice(-4096);});
 try{
  for(let i=0;i<160;i++){
   if(spawnError)throw spawnError;
   if(child.exitCode!==null||child.signalCode!==null)throw Error('R83_SERVER_EXIT:'+err);
   if(base){
    try{if((await fetch(base+'/api/health',{signal:AbortSignal.timeout(1000)})).ok)return {child,base};}
    catch(error){if(!['TypeError','TimeoutError','AbortError'].includes(error.name))throw error;}
   }
   await sleep(50);
  }
  throw Error('R83_SERVER_START_TIMEOUT:'+err);
 }catch(error){await stop(child);throw error;}
}
async function req(base,path,cookie,data,token){
 const response=await fetch(base+path,{method:data===undefined?'GET':'POST',
  headers:{...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{}),...(data===undefined?{}:{'Content-Type':'application/json'})},
  ...(data===undefined?{}:{body:JSON.stringify(data)}),signal:AbortSignal.timeout(5000)});
 return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
async function login(base,role,secret){
 const response=await req(base,'/api/auth/login',null,{role,secret});
 assert.equal(response.status,200);assert.ok(response.cookie);return response.cookie;
}
const action=(text,confirmedIntent,review={})=>({text,confirmedIntent,requestId:review.requestId??'r83-http-0001',reviewId:review.reviewId??'missing-review'});
async function previewAction(base,cookie,text){
 const result=await req(base,'/api/voice-action/preview',cookie,{text});
 assert.equal(result.status,200);return result.data;
}

test('R83 实际 HTTP：认证、预览、独立确认、取消、儿童急停及重启锁定',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r83-http-')),env=envFor(dir);
 let server=null;
 try{
  server=await boot(env);
  const base=server.base,parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD),
   child=await login(base,'child',env.ALEX_CHILD_PIN);
  const nav=action('去书桌','navigate:study_desk');
  assert.equal((await req(base,'/api/voice-action/execute',null,nav)).status,401);
  assert.equal((await req(base,'/api/voice-action/preview',child,{text:'去书桌'})).status,403);
  assert.equal((await req(base,'/api/voice-action/execute',child,nav)).status,400);
  assert.equal((await req(base,'/api/voice-action/execute',child,{...nav,actor:'parent'})).status,400);
  const preview=await req(base,'/api/voice-action/preview',parent,{text:'去书桌'});
  assert.equal(preview.status,200);assert.equal(preview.data.intent.key,'navigate:study_desk');
  assert.equal((await req(base,'/api/state',parent)).data.tasks.length,0);
  assert.equal((await req(base,'/api/voice-action/execute',parent,nav)).status,400);
  const confirmed=action('去书桌','navigate:study_desk',preview.data);
  assert.equal((await req(base,'/api/voice-action/execute',parent,{...confirmed,text:'不要去书桌'})).status,400);
  assert.equal((await req(base,'/api/voice-action/execute',parent,{...confirmed,confirmedIntent:'navigate:sofa'})).status,400);
  assert.equal((await req(base,'/api/voice-action/execute',child,confirmed)).status,400);
  const anotherParent=await login(base,'parent',env.ALEX_PARENT_PASSWORD);
  assert.equal((await req(base,'/api/voice-action/execute',anotherParent,confirmed)).status,400);
  const created=await req(base,'/api/voice-action/execute',parent,confirmed);
  assert.equal(created.status,200);assert.equal(created.data.task.status,'running');
  assert.equal(created.data.physicalActionVerified,false);
  const id=created.data.task.id,path='/api/voice-action/status?taskId='+id;
  assert.equal((await req(base,'/api/voice-action/execute',parent,confirmed)).data.task.id,id);
  assert.equal((await req(base,path,child)).status,403);
  assert.equal((await req(base,path,parent)).data.task.status,'running');
  assert.equal((await req(base,'/api/tasks/cancel',parent,{taskId:id})).status,200);
  assert.equal((await req(base,path,parent)).data.task.status,'cancelled');
  const secondReview=await previewAction(base,parent,'去客厅');
  const second=await req(base,'/api/voice-action/execute',parent,action('去客厅','navigate:sofa',secondReview));
  assert.equal(second.status,200);
  const oldReview=await previewAction(base,parent,'去故事角');
  const stopReview=await previewAction(base,child,'紧急停止');
  const stopped=await req(base,'/api/voice-action/execute',child,action('紧急停止','stop',stopReview));
  assert.equal(stopped.status,200);assert.equal(stopped.data.emergencyStopped,true);
  assert.equal((await req(base,'/api/voice-action/status?taskId='+second.data.task.id,parent)).data.task.status,'stopped');
  assert.equal((await req(base,'/api/safety/reset',child,{})).status,409);
  assert.equal((await req(base,'/api/safety/reset',parent,{})).status,200);
  assert.equal((await req(base,'/api/voice-action/execute',parent,action('去故事角','navigate:story_corner',oldReview))).status,400);
  assert.equal((await req(base,'/api/safety/stop',child,{})).status,200);
  const audit=await readFile(env.AUDIT_FILE,'utf8');
  assert.doesNotMatch(audit,/去书桌|去客厅|紧急停止/);
  assert.equal(audit.includes(preview.data.reviewId),false);
  await stop(server.child);server=null;
  server=await boot(env);
  const restored=await login(server.base,'parent',env.ALEX_PARENT_PASSWORD);
  const state=(await req(server.base,'/api/state',restored)).data;
  assert.equal(state.robot.emergencyStopped,true);assert.equal(state.activeTaskId,null);
  const third=action('去故事角','navigate:story_corner',await previewAction(server.base,restored,'去故事角'));
  assert.equal((await req(server.base,'/api/voice-action/execute',restored,third)).status,409);
  assert.equal((await req(server.base,'/api/safety/reset',restored,{})).status,200);
  assert.equal((await req(server.base,'/api/voice-action/execute',restored,third)).status,400);
  const fresh=action('去故事角','navigate:story_corner',await previewAction(server.base,restored,'去故事角'));
  assert.equal((await req(server.base,'/api/voice-action/execute',restored,fresh)).status,200);
 }finally{if(server)await stop(server.child);await rm(dir,{recursive:true,force:true});}
});

test('R84 实际 HTTP：三台虚拟设备、儿童全局急停、编排终止与重启后禁止派发',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r84-http-')),env=envFor(dir);
 let server=null;
 try{
  server=await boot(env);
  const base=server.base,parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD),
   child=await login(base,'child',env.ALEX_CHILD_PIN);
  async function pair(name){
   const code=await req(base,'/api/devices/pair/start',parent,{});
   const linked=await req(base,'/api/devices/pair/complete',null,{code:code.data.code,name});
   assert.equal(linked.status,200);
   const d=linked.data,caps=['sim.navigation.goto','audio.output'];
   assert.equal((await req(base,'/api/devices/capabilities',null,{deviceId:d.deviceId,capabilities:caps,protocolVersion:1},d.token)).status,200);
   assert.equal((await req(base,'/api/devices/heartbeat',null,{deviceId:d.deviceId},d.token)).status,200);
   assert.equal((await req(base,'/api/devices/capabilities/approve',parent,{deviceId:d.deviceId,capabilities:caps})).status,200);
   return d;
  }
  const a=await pair('direct'),b=await pair('workflow'),c=await pair('plan');
  const cmd={deviceId:a.deviceId,capability:'sim.navigation.goto',params:{destination:'sofa'},requestId:'r84-http-direct'};
  const direct=await req(base,'/api/gateway/dispatch',parent,cmd);
  const workflow=await req(base,'/api/workflows/start',parent,{deviceId:b.deviceId,recipe:'story.corner',requestId:'r84-http-workflow'});
  const plan=await req(base,'/api/plans/start',parent,{deviceId:c.deviceId,templateId:'learn.at.desk',requestId:'r84-http-plan'});
  assert.equal(direct.status,200);assert.equal(workflow.status,200);assert.equal(plan.status,200);
  assert.equal((await req(base,'/api/tasks',parent,{capability:'navigation.goto',params:{destination:'study_desk'}})).status,200);
  const stopReview=await previewAction(base,child,'紧急停止');
  assert.equal((await req(base,'/api/voice-action/execute',child,action('紧急停止','stop',stopReview))).status,200);
  assert.equal((await req(base,'/api/state',parent)).data.robot.emergencyStopped,true);
  assert.ok((await req(base,'/api/gateway/jobs',parent)).data.jobs.every(job=>job.status==='stopped'));
  assert.equal((await req(base,'/api/workflows',parent)).data.workflows[0].status,'stopped');
  assert.equal((await req(base,'/api/plans',parent)).data.plans[0].status,'stopped');
  assert.equal((await req(base,'/api/gateway/dispatch',parent,{...cmd,requestId:'r84-http-denied'})).status,409);
  assert.equal((await req(base,'/api/gateway/poll?deviceId='+a.deviceId,null,undefined,a.token)).data.jobs.length,0);
  assert.equal((await req(base,'/api/gateway/result',null,{deviceId:a.deviceId,jobId:direct.data.job.id,status:'running'},a.token)).status,409);
  assert.equal((await req(base,'/api/safety/reset',child,{})).status,409);
  await stop(server.child);server=null;
  server=await boot(env);
  const restored=await login(server.base,'parent',env.ALEX_PARENT_PASSWORD);
  assert.equal((await req(server.base,'/api/state',restored)).data.robot.emergencyStopped,true);
  assert.equal((await req(server.base,'/api/gateway/dispatch',restored,{...cmd,requestId:'r84-http-denied2'})).status,409);
  assert.equal((await req(server.base,'/api/safety/reset',restored,{})).status,200);
  assert.equal((await req(server.base,'/api/devices/heartbeat',null,{deviceId:a.deviceId},a.token)).status,200);
  assert.equal((await req(server.base,'/api/gateway/dispatch',restored,cmd)).data.job.status,'stopped');
  assert.equal((await req(server.base,'/api/gateway/dispatch',restored,{...cmd,requestId:'r84-http-fresh'})).status,200);
 }finally{if(server)await stop(server.child);await rm(dir,{recursive:true,force:true});}
});

test('R85 实际 HTTP：配对虚拟设备预览、并发确认、到达反馈、统一取消和急停',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r85-http-')),env=envFor(dir);
 let server=null;
 try{
  server=await boot(env);
  const base=server.base,parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD),
   child=await login(base,'child',env.ALEX_CHILD_PIN);
  const code=await req(base,'/api/devices/pair/start',parent,{});
  const linked=await req(base,'/api/devices/pair/complete',null,{code:code.data.code,name:'R85 virtual target'});
  assert.equal(linked.status,200);
  const d=linked.data,caps=['sim.navigation.goto'];
  assert.equal((await req(base,'/api/devices/capabilities',null,{deviceId:d.deviceId,capabilities:caps,protocolVersion:2},d.token)).status,200);
  assert.equal((await req(base,'/api/devices/capabilities/approve',parent,{deviceId:d.deviceId,capabilities:caps})).status,200);
  assert.equal((await req(base,'/api/voice-action/targets',child)).status,403);
  const targets=await req(base,'/api/voice-action/targets',parent);
  assert.equal(targets.status,200);assert.deepEqual(targets.data.targets.map(t=>t.deviceId),[d.deviceId]);
  assert.equal(JSON.stringify(targets.data).includes(d.token),false);
  const preview=async text=>{
   const r=await req(base,'/api/voice-action/preview',parent,{text,deviceId:d.deviceId});
   assert.equal(r.status,200);return {...action(text,r.data.intent.key,r.data),deviceId:d.deviceId};
  };
  const data=await preview('去书桌');
  assert.equal((await req(base,'/api/voice-action/execute',child,data)).status,403);
  assert.equal((await req(base,'/api/voice-action/execute',parent,{...data,deviceId:'dev-00000000-0000-0000-0000-000000000000'})).status,400);
  const [a,b]=await Promise.all([req(base,'/api/voice-action/execute',parent,data),req(base,'/api/voice-action/execute',parent,data)]);
  assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(a.data.task.id,b.data.task.id);
  const id=a.data.task.id,statusPath='/api/voice-action/status?taskId='+id;
  assert.equal((await req(base,'/api/voice-action/status?taskId='+id,child)).status,403);
  const feedback=(status)=>req(base,'/api/gateway/result',null,{deviceId:d.deviceId,jobId:id,status},d.token);
  assert.equal((await feedback('running')).status,200);
  assert.equal((await feedback('succeeded')).status,409);
  assert.equal((await req(base,statusPath,parent)).data.task.simulatedArrivalReported,false);
  const {MAP}=await import('../dist/robot/map.js');
  const {SIM_MAP_VERSION}=await import('../scripts/navigation-simulator.mjs');
  for(const [sequence,phase,progress,point] of [[1,'planning',0,MAP.destinations.dock],[2,'arrived',100,MAP.destinations.study_desk]]){
   assert.equal((await req(base,'/api/gateway/telemetry',null,{deviceId:d.deviceId,jobId:id,sequence,phase,progress,pose:{x:point.x,y:point.y,heading:0},mapVersion:SIM_MAP_VERSION},d.token)).status,200);
  }
  assert.equal((await feedback('succeeded')).status,200);
  const completed=(await req(base,statusPath,parent)).data.task;
  assert.equal(completed.status,'succeeded');assert.equal(completed.simulatedArrivalReported,true);assert.equal(completed.physicalActionVerified,false);
  const second=await req(base,'/api/voice-action/execute',parent,await preview('去客厅'));
  assert.equal(second.status,200);
  assert.equal((await req(base,'/api/voice-action/cancel',parent,{taskId:second.data.task.id})).data.task.status,'cancelled');
  const old=await preview('去故事角');
  assert.equal((await req(base,'/api/safety/stop',child,{})).status,200);
  assert.equal((await req(base,'/api/safety/reset',parent,{})).status,200);
  assert.equal((await req(base,'/api/voice-action/execute',parent,old)).status,400);
  assert.equal((await req(base,'/api/gateway/jobs',parent)).data.jobs.length,2);
  await stop(server.child);server=null;
  server=await boot(env);
  const restored=await login(server.base,'parent',env.ALEX_PARENT_PASSWORD);
  assert.equal((await req(server.base,statusPath,restored)).data.task.simulatedArrivalReported,true);
  assert.equal((await req(server.base,'/api/voice-action/execute',restored,data)).status,400);
 }finally{if(server)await stop(server.child);await rm(dir,{recursive:true,force:true});}
});

test('R85 真实虚拟设备进程从确认入口执行网格导航并回报模拟到达',{timeout:60000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r85-client-')),env=envFor(dir);
 let server=null,sim=null,simLog='';
 try{
  server=await boot(env);
  const base=server.base,parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD);
  const pairing=await req(base,'/api/devices/pair/start',parent,{});
  const linked=await req(base,'/api/devices/pair/complete',null,{code:pairing.data.code,name:'R85 grid client'});
  assert.equal(linked.status,200);
  const d=linked.data;
  sim=spawn(process.execPath,['scripts/virtual-device.mjs'],{cwd,env:{...process.env,...env,ALEX_BASE_URL:base,
   ALEX_DEVICE_ID:d.deviceId,ALEX_DEVICE_TOKEN:d.token,ALEX_NAV_BACKEND:'grid',ALEX_SIM_STEP_MS:'25',ALEX_SIM_OBSTACLE:'0'},stdio:['ignore','pipe','pipe']});
  sim.stdout.setEncoding('utf8');sim.stderr.setEncoding('utf8');
  sim.stdout.on('data',chunk=>{simLog=(simLog+chunk).slice(-2048);});
  sim.stderr.on('data',chunk=>{simLog=(simLog+chunk).slice(-2048);});
  let announced=false;
  for(let i=0;i<100;i++){
   if(sim.exitCode!==null||sim.signalCode!==null)throw Error('R85_CLIENT_EXIT');
   if(simLog.includes('waiting for parent capability approval')){announced=true;break;}
   await sleep(50);
  }
  assert.equal(announced,true);
  assert.equal((await req(base,'/api/devices/capabilities/approve',parent,{deviceId:d.deviceId,capabilities:['sim.navigation.goto']})).status,200);
  const p=await req(base,'/api/voice-action/preview',parent,{text:'去书桌',deviceId:d.deviceId});
  assert.equal(p.status,200);
  const result=await req(base,'/api/voice-action/execute',parent,{...action('去书桌',p.data.intent.key,p.data),deviceId:d.deviceId});
  assert.equal(result.status,200);
  const path='/api/voice-action/status?taskId='+result.data.task.id;
  let task=null;
  for(let i=0;i<200;i++){
   const r=await req(base,path,parent);
   assert.equal(r.status,200);task=r.data.task;
   if(['succeeded','failed','stopped','cancelled'].includes(task.status))break;
   await sleep(50);
  }
  assert.equal(task?.status,'succeeded');assert.equal(task.simulatedArrivalReported,true);
  assert.equal(task.physicalActionVerified,false);assert.equal(task.progress,100);
  assert.equal((await req(base,'/api/gateway/jobs',parent)).data.jobs.length,1);
 }finally{if(sim)await stop(sim);if(server)await stop(server.child);await rm(dir,{recursive:true,force:true});}
});

test('R86 同一虚拟设备进程经历服务重启，旧导航停止，新确认可执行',{timeout:45000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r86-reconnect-')),env=envFor(dir);
 let server=null,sim=null;
 try{
  server=await boot(env);
  const base=server.base;
  let parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD);
  const pairing=await req(base,'/api/devices/pair/start',parent,{});
  const linked=await req(base,'/api/devices/pair/complete',null,{code:pairing.data.code,name:'R86 网格设备'});
  assert.equal(linked.status,200);
  const {deviceId,token}=linked.data;
  sim=spawn(process.execPath,['scripts/virtual-device.mjs'],{cwd,env:{...process.env,...env,ALEX_BASE_URL:base,
   ALEX_DEVICE_ID:deviceId,ALEX_DEVICE_TOKEN:token,ALEX_NAV_BACKEND:'grid',ALEX_SIM_STEP_MS:'250',ALEX_SIM_OBSTACLE:'0'},
   stdio:['ignore','pipe','ignore']});
  let visits=0,lines='';
  sim.stdout.setEncoding('utf8');
  sim.stdout.on('data',chunk=>{
   lines+=chunk;const ready=lines.split('\n');lines=ready.pop()??'';
   visits+=ready.filter(line=>line.includes('waiting for parent capability approval')).length;
  });
  const until=async(check,message)=>{
   for(let i=0;i<160;i++){
    assert.equal(sim.exitCode,null,'虚拟设备进程应保持运行');
    if(await check())return;
    await sleep(50);
   }
   assert.fail(message);
  };
  await until(()=>visits===1,'初次连接必须获得租约');
  const duplicateStream=await req(base,'/api/gateway/stream?deviceId='+deviceId,null,undefined,token);
  assert.equal(duplicateStream.status,409);
  assert.equal(duplicateStream.data.error,'DEVICE_LEASE_ALREADY_ACTIVE');
  assert.equal((await req(base,'/api/gateway/poll?deviceId='+deviceId,null,undefined,token)).status,409);
  assert.equal((await req(base,'/api/devices/heartbeat',null,{deviceId},token)).status,409);
  const lastSeen=async()=>(await req(base,'/api/devices',parent)).data.devices.find(d=>d.id===deviceId).lastSeenAt;
  const announcedAt=await lastSeen();
  await until(async()=>Date.parse(await lastSeen())>Date.parse(announcedAt),'设备进程应续约并更新心跳');
  assert.equal((await req(base,'/api/devices/capabilities/approve',parent,{deviceId,capabilities:['sim.navigation.goto']})).status,200);
  const confirm=async text=>{
   const p=await req(base,'/api/voice-action/preview',parent,{text,deviceId});
   assert.equal(p.status,200);
   return {...action(text,p.data.intent.key,p.data),deviceId};
  };
  const execute=data=>req(base,'/api/voice-action/execute',parent,data);
  const read=id=>req(base,'/api/voice-action/status?taskId='+id,parent);
  const previous=await confirm('去书桌'),started=await execute(previous);
  assert.equal(started.status,200);
  const oldId=started.data.task.id;
  await until(async()=>{
   const {data}=await read(oldId);
   return data.task.status==='running'&&data.task.progress>0;
  },'需要在导航执行中断开');
  await stop(server.child);server=null;
  server=await boot({...env,PORT:new URL(base).port});
  assert.equal(server.base,base);
  parent=await login(base,'parent',env.ALEX_PARENT_PASSWORD);
  await until(()=>visits>=2,'同一设备进程应自动重连并获得新租约');
  const old=await read(oldId);
  assert.equal(old.data.task.status,'stopped');
  assert.equal(old.data.task.simulatedArrivalReported,false);
  assert.equal((await execute(previous)).status,400);
  assert.equal((await req(base,'/api/gateway/jobs',parent)).data.jobs.length,1);

  const fresh=await execute(await confirm('回充电基站'));
  assert.equal(fresh.status,200);
  const newId=fresh.data.task.id;
  assert.notEqual(newId,oldId);
  await until(async()=>(await read(newId)).data.task.status==='succeeded','新确认应取得模拟到达');
  assert.equal((await read(newId)).data.task.physicalActionVerified,false);
  assert.equal((await read(oldId)).data.task.status,'stopped');
 }finally{if(sim)await stop(sim);if(server)await stop(server.child);await rm(dir,{recursive:true,force:true});}
});
