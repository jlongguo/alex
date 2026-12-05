import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeviceRegistry} from '../scripts/device-registry.mjs';
import {DeviceGateway} from '../scripts/device-gateway.mjs';
import {WorkflowOrchestrator} from '../scripts/workflow-orchestrator.mjs';
import {PlanOrchestrator} from '../scripts/plan-orchestrator.mjs';
import {HomeCore} from '../dist/index.js';
const state=core=>({locked:core.robot.getState().emergencyStopped,revision:core.reviewSafetyRevision()});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'alex-r84-safety-'));
 const core=new HomeCore(),registry=new DeviceRegistry(join(dir,'devices.json'));
 const gateway=new DeviceGateway(join(dir,'gateway.json'),registry,{safety:()=>state(core)});
 const workflows=new WorkflowOrchestrator(join(dir,'workflows.json'),{gateway,registry,skills:core.skills});
 const plans=new PlanOrchestrator(join(dir,'plans.json'),{gateway,registry,skills:core.skills});
 const pair=async name=>{
  const device=await registry.complete(registry.start('parent').code,name);
  const caps=['sim.navigation.goto','audio.output','display.face'];
  await gateway.announce(device.deviceId,device.token,caps,1);
  await registry.heartbeat(device.deviceId,device.token);
  await gateway.approve('parent',device.deviceId,caps);
  return device;
 };
 const nav=(d,requestId)=>({deviceId:d.deviceId,capability:'sim.navigation.goto',params:{destination:'study_desk'},requestId});
 const drain=async()=>Promise.all([gateway.stopForSafety(),workflows.stopForSafety(),plans.stopForSafety()]);
 return {dir,core,gateway,workflows,plans,pair,nav,drain,close:()=>rm(dir,{recursive:true,force:true})};
}
test('R84 全局模拟急停停止所有设备及编排，解除后不会重放旧工作',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('direct'),b=await f.pair('workflow'),c=await f.pair('plan');
  const direct=await f.gateway.dispatch('parent',f.nav(a,'r84-direct-1'));
  const workflow=await f.workflows.start('parent',{deviceId:b.deviceId,recipe:'story.corner',requestId:'r84-workflow-1'});
  const plan=await f.plans.start('parent',{deviceId:c.deviceId,templateId:'learn.at.desk',requestId:'r84-plan-1'});
  assert.ok(direct.ok&&workflow.ok&&plan.ok);
  f.core.emergencyStop('child');
  assert.deepEqual(f.gateway.pending(a.deviceId),[]);
  assert.equal((await f.gateway.dispatch('parent',f.nav(a,'r84-blocked-1'))).message,'SIM_SAFETY_INTERLOCK_ACTIVE');
  await f.drain();
  assert.ok(f.gateway.list().every(j=>j.status==='stopped'));
  assert.equal(f.workflows.get(workflow.workflow.id).status,'stopped');
  assert.equal(f.plans.get(plan.plan.id).status,'stopped');
  assert.equal(f.core.resetEmergencyStop('child').ok,false);
  f.core.resetEmergencyStop('parent');
  await Promise.all([f.plans.tick(),f.workflows.tick()]);
  assert.equal(f.gateway.list().length,3);
  assert.equal((await f.gateway.result(a.deviceId,a.token,{jobId:direct.job.id,status:'running'})).ok,false);
  assert.equal((await f.gateway.dispatch('parent',f.nav(a,'r84-direct-1'))).job.status,'stopped');
  assert.equal((await f.gateway.dispatch('parent',f.nav(a,'r84-fresh-1'))).ok,true);
 }finally{await f.close();}
});
test('R84 持久化期间发生急停，不通知设备旧 queued 任务',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('race');
  const frames=[],detach=f.gateway.attach(a.deviceId,a.token,{write:frame=>frames.push(frame)});
  let resume,entered;
  const blocked=new Promise(resolve=>{entered=resolve;});
  const wait=new Promise(resolve=>{resume=resolve;});
  const save=f.gateway.save.bind(f.gateway);
  let once=true;
  f.gateway.save=async()=>{if(once){once=false;entered();await wait;}return save();};
  const pending=f.gateway.dispatch('parent',f.nav(a,'r84-race-1'));
  await blocked;
  f.core.emergencyStop('child');
  const draining=f.drain();
  assert.deepEqual(f.gateway.pending(a.deviceId),[]);
  resume();
  assert.equal((await pending).message,'SIM_SAFETY_INTERLOCK_ACTIVE');
  await draining;
  assert.ok(!frames.some(frame=>frame.includes('"type":"job.queued"')));
  assert.equal(f.gateway.list()[0].status,'stopped');
  await detach();
 }finally{await f.close();}
});
test('R84 旧版本命令及已到达但未调用技能的编排在急停再解除后失效',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('workflow'),b=await f.pair('plan');
  const workflow=await f.workflows.start('parent',{deviceId:a.deviceId,recipe:'story.corner',requestId:'r84-old-wf'});
  const plan=await f.plans.start('parent',{deviceId:b.deviceId,templateId:'learn.at.desk',requestId:'r84-old-plan'});
  for(const [d,id] of [[a,workflow.workflow.navigationJobId],[b,plan.plan.steps[0].jobId]]){
   assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'running'})).ok,true);
   assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'succeeded'})).ok,true);
  }
  const old=state(f.core);
  f.core.emergencyStop('child');f.core.resetEmergencyStop('parent');
  // 不依赖停止事件队列及时执行，编排自身也检查安全版本。
  await Promise.all([f.workflows.tick(),f.plans.tick()]);
  assert.equal(f.workflows.get(workflow.workflow.id).status,'stopped');
  assert.equal(f.plans.get(plan.plan.id).status,'stopped');
  assert.equal(f.gateway.list().length,2);
  assert.equal((await f.gateway.dispatch('parent',f.nav(a,'r84-late-1'),old.revision)).ok,false);
  assert.equal((await f.plans.start('parent',{deviceId:b.deviceId,templateId:'story.here',requestId:'r84-late-2'},old)).ok,false);
  assert.equal(f.core.state().events.some(event=>event.type==='skill.invoked'),false);
 }finally{await f.close();}
});
test('R84 最后一条设备 SSE 断开只停止本设备，重连不重新投递',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('disconnect'),b=await f.pair('unaffected');
  const one=await f.gateway.dispatch('parent',f.nav(a,'r84-disconnect-1'));
  const two=await f.gateway.dispatch('parent',f.nav(b,'r84-disconnect-2'));
  const stream=()=>({write(){}});
  const first=f.gateway.attach(a.deviceId,a.token,stream()),last=f.gateway.attach(a.deviceId,a.token,stream());
  await first();
  assert.equal(f.gateway.pending(a.deviceId).length,1);
  await last();
  assert.equal(f.gateway.forDevice(a.deviceId)[0].status,'stopped');
  assert.equal(f.gateway.forDevice(b.deviceId)[0].status,'queued');
  assert.equal((await f.gateway.result(a.deviceId,a.token,{jobId:one.job.id,status:'running'})).ok,false);
  const frames=[],reconnect=f.gateway.attach(a.deviceId,a.token,{write:frame=>frames.push(frame)});
  assert.match(frames[0],/"pending":\[\]/);
  assert.equal(f.gateway.pending(b.deviceId)[0].id,two.job.id);
  await reconnect();
 }finally{await f.close();}
});
test('R84 网关活动任务达到容量不淘汰未停止任务',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('capacity');
  // 直接使用真实容量边界的填充方式，避免创建 200 个外部设备。
  for(let i=0;i<200;i++){
   const r=await f.gateway.dispatch('parent',{deviceId:a.deviceId,capability:'display.face',params:{expression:'happy'},requestId:'r84-capacity-'+i});
   assert.equal(r.ok,true);
  }
  assert.equal((await f.gateway.dispatch('parent',{deviceId:a.deviceId,capability:'display.face',params:{expression:'neutral'},requestId:'r84-capacity-over'})).message,'GATEWAY_CAPACITY_REACHED');
  assert.equal(f.gateway.list().length,200);
  f.core.emergencyStop('child');await f.drain();
  assert.equal(f.gateway.list().filter(j=>j.status==='stopped').length,200);
 }finally{await f.close();}
});

test('R84 导航已成功但技能未开始时断连再重连，旧编排不可延续',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('workflow'),b=await f.pair('plan');
  const stream=()=>({write(){}});
  const detachA=f.gateway.attach(a.deviceId,a.token,stream()),detachB=f.gateway.attach(b.deviceId,b.token,stream());
  const workflow=await f.workflows.start('parent',{deviceId:a.deviceId,recipe:'story.corner',requestId:'r84-stream-wf'});
  const plan=await f.plans.start('parent',{deviceId:b.deviceId,templateId:'learn.at.desk',requestId:'r84-stream-plan'});
  assert.ok(workflow.ok&&plan.ok);
  for(const [d,id] of [[a,workflow.workflow.navigationJobId],[b,plan.plan.steps[0].jobId]]){
   assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'running'})).ok,true);
   assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'succeeded'})).ok,true);
  }
  const drainA=detachA(),drainB=detachB();
  assert.equal(f.gateway.online(a.deviceId),false);
  const reA=f.gateway.attach(a.deviceId,a.token,stream()),reB=f.gateway.attach(b.deviceId,b.token,stream());
  await Promise.all([drainA,drainB]);
  assert.equal(f.gateway.online(a.deviceId),true);
  await Promise.all([f.workflows.tick(),f.plans.tick()]);
  assert.equal(f.workflows.get(workflow.workflow.id).status,'stopped');
  assert.equal(f.plans.get(plan.plan.id).status,'stopped');
  assert.equal(f.gateway.list().length,2);
  await Promise.all([reA(),reB()]);
 }finally{await f.close();}
});

test('R84 模拟 Plan 停止落盘失败后，重复急停重新写入终态',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('retry-plan');
  const plan=await f.plans.start('parent',{deviceId:a.deviceId,templateId:'learn.at.desk',requestId:'r84-save-retry'});
  assert.equal(plan.ok,true);
  const original=f.plans.store.save.bind(f.plans.store);let rejectOnce=true;
  f.plans.store.save=async snapshot=>{
   if(rejectOnce){rejectOnce=false;throw Error('R84_TEST_WRITE_FAILURE');}
   return original(snapshot);
  };
  f.core.emergencyStop('child');
  await f.gateway.stopForSafety();
  await assert.rejects(f.plans.stopForSafety(),/R84_TEST_WRITE_FAILURE/);
  assert.equal(f.plans.get(plan.plan.id).status,'stopped');
  await f.plans.stopForSafety();
  const saved=await f.plans.store.load();
  assert.equal(saved.plans.find(item=>item.id===plan.plan.id).status,'stopped');
 }finally{await f.close();}
});
test('R84 活动 Workflow 达到容量时不可截断，否则会丢失停止对象',async()=>{
 const f=await fixture();
 try{
  const a=await f.pair('capacity-workflow'),b=await f.pair('capacity-other');
  f.workflows.maxWorkflows=1;
  const first=await f.workflows.start('parent',{deviceId:a.deviceId,recipe:'story.corner',requestId:'r84-wf-cap-first'});
  assert.equal(first.ok,true);
  const second=await f.workflows.start('parent',{deviceId:b.deviceId,recipe:'story.corner',requestId:'r84-wf-cap-next'});
  assert.equal(second.message,'WORKFLOW_CAPACITY_REACHED');
  assert.equal(f.workflows.list()[0].id,first.workflow.id);
  f.core.emergencyStop('child');await f.drain();
  assert.equal(f.workflows.get(first.workflow.id).status,'stopped');
 }finally{await f.close();}
});
