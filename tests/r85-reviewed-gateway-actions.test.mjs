import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeviceRegistry} from '../scripts/device-registry.mjs';
import {DeviceGateway} from '../scripts/device-gateway.mjs';
import {ReviewedRobotActionReviews,readUnifiedReviewedTask,cancelUnifiedReviewedTask} from '../scripts/reviewed-robot-action.mjs';
import {SIM_MAP_VERSION} from '../scripts/navigation-simulator.mjs';
import {MAP} from '../dist/robot/map.js';
import {HomeCore} from '../dist/index.js';

const binding='a'.repeat(64);
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'alex-r85-'));
 const core=new HomeCore(),registry=new DeviceRegistry(join(dir,'devices.json'));
 const gateway=new DeviceGateway(join(dir,'gateway.json'),registry,{safety:()=>({locked:core.robot.getState().emergencyStopped,revision:core.reviewSafetyRevision()})});
 const reviews=new ReviewedRobotActionReviews({gateway});
 const pair=async(name,version=2)=>{
  const d=await registry.complete(registry.start('parent').code,name);
  await gateway.announce(d.deviceId,d.token,['sim.navigation.goto'],version);
  await gateway.approve('parent',d.deviceId,['sim.navigation.goto']);return d;
 };
 const confirm=(d,text='去书桌')=>{
  const p=reviews.preview(core,'parent',binding,{text,deviceId:d.deviceId});
  assert.equal(p.ok,true);
  return {text,deviceId:d.deviceId,confirmedIntent:p.intent.key,reviewId:p.reviewId,requestId:p.requestId};
 };
 const execute=data=>reviews.executeTarget(core,'parent',binding,data);
 const status=id=>readUnifiedReviewedTask(core,gateway,'parent',id).task;
 return {dir,core,registry,gateway,reviews,pair,confirm,execute,status,close:()=>rm(dir,{recursive:true,force:true})};
}
test('R85 远端动作绑定目标、会话、文字，且本地执行入口不能绕过',async()=>{
 const f=await fixture();try{
  const a=await f.pair('A'),b=await f.pair('B'),legacy=await f.pair('legacy',1);
  assert.deepEqual(f.gateway.reviewedNavigationTargets().map(d=>d.deviceId),[a.deviceId,b.deviceId]);
  assert.equal(f.reviews.preview(f.core,'parent',binding,{text:'去书桌',deviceId:legacy.deviceId}).ok,false);
  assert.throws(()=>f.reviews.preview(f.core,'child',binding,{text:'去书桌',deviceId:a.deviceId}),/PARENT_REQUIRED/);
  assert.throws(()=>f.reviews.preview(f.core,'parent',binding,{text:'急停',deviceId:a.deviceId}),/INVALID_REVIEWED_ACTION_STOP_TARGET/);
  const data=f.confirm(a);
  await assert.rejects(f.execute({...data,deviceId:b.deviceId}),/INVALID_REVIEWED_ACTION_REVIEW/);
  await assert.rejects(f.reviews.executeTarget(f.core,'parent','b'.repeat(64),data),/INVALID_REVIEWED_ACTION_REVIEW/);
  await assert.rejects(f.execute({...data,text:'请去书桌'}),/INVALID_REVIEWED_ACTION_REVIEW/);
  const {deviceId,...local}=data;
  await assert.rejects(f.execute(local),/INVALID_REVIEWED_ACTION_REVIEW/);
  assert.equal(f.gateway.list().length,0);assert.equal(f.core.listTasks().length,0);
 }finally{await f.close();}
});
test('R85 并发确认只产生一个网关任务；必须有到达反馈才能确认成功',async()=>{
 const f=await fixture();try{
  const d=await f.pair('target'),data=f.confirm(d);
  const [one,two]=await Promise.all([f.execute(data),f.execute(data)]);
  assert.equal(one.task.id,two.task.id);assert.equal(one.task.scope,'paired-virtual-device');
  assert.equal(one.task.status,'queued');assert.equal(f.gateway.list().length,1);
  assert.equal(one.task.physicalActionVerified,false);
  const id=one.task.id;
  assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'running'})).ok,true);
  assert.equal(f.status(id).simulatedArrivalReported,false);
  assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'succeeded'})).message,'NAVIGATION_ARRIVAL_EVIDENCE_REQUIRED');
  const feedback=(sequence,phase,progress,point)=>f.gateway.telemetry(d.deviceId,d.token,{jobId:id,sequence,phase,progress,pose:{x:point.x,y:point.y,heading:0},mapVersion:SIM_MAP_VERSION});
  assert.equal((await feedback(1,'planning',0,MAP.destinations.dock)).ok,true);
  assert.equal((await feedback(2,'arrived',100,MAP.destinations.study_desk)).ok,true);
  assert.equal(f.status(id).progress,99);
  assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:id,status:'succeeded'})).ok,true);
  const final=(await f.execute(data)).task;
  assert.equal(final.status,'succeeded');assert.equal(final.simulatedArrivalReported,true);
  assert.equal(final.progress,100);assert.equal(final.physicalActionVerified,false);
  const restored=new DeviceGateway(join(f.dir,'gateway.json'),f.registry);await restored.load();
  assert.equal(readUnifiedReviewedTask(f.core,restored,'parent',id).task.status,'succeeded');
 }finally{await f.close();}
});
test('R85 断连重连、急停解除和能力撤销均拒绝旧远端确认',async()=>{
 const f=await fixture();try{
  const d=await f.pair('target'),data=f.confirm(d);
  const detach=f.gateway.attach(d.deviceId,d.token,{write(){}});
  await detach();const close=f.gateway.attach(d.deviceId,d.token,{write(){}});
  await assert.rejects(f.execute(data),/INVALID_REVIEWED_ACTION_STALE_REVIEW/);
  const next=f.confirm(d);
  f.core.emergencyStop('child');await f.gateway.stopForSafety();f.core.resetEmergencyStop('parent');
  await assert.rejects(f.execute(next),/INVALID_REVIEWED_ACTION_STALE_REVIEW/);
  const revoked=f.confirm(d);await f.gateway.approve('parent',d.deviceId,[]);
  assert.equal((await f.execute(revoked)).ok,false);
  await f.gateway.approve('parent',d.deviceId,['sim.navigation.goto']);
  assert.equal((await f.execute(revoked)).ok,false,'失败确认不可重新执行');
  assert.equal(f.gateway.list().length,0);await close();
 }finally{await f.close();}
});
test('R85 降级协议不能绕过模拟到达验证，普通网关任务不冒充确认动作',async()=>{
 const f=await fixture();try{
  const d=await f.pair('target'),data=f.confirm(d),one=await f.execute(data);
  await f.gateway.result(d.deviceId,d.token,{jobId:one.task.id,status:'running'});
  await f.gateway.announce(d.deviceId,d.token,['sim.navigation.goto'],1);
  assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:one.task.id,status:'succeeded'})).ok,false);
  assert.equal(f.status(one.task.id).status,'stopped');
  const direct=await f.gateway.dispatch('parent',{deviceId:d.deviceId,capability:'sim.navigation.goto',params:{destination:'dock'},requestId:'r85-direct-job'});
  assert.equal(direct.ok,true);
  assert.throws(()=>f.status(direct.job.id),/UNKNOWN_REVIEWED_ACTION_TASK/);
  await assert.rejects(cancelUnifiedReviewedTask(f.core,f.gateway,'parent',{taskId:direct.job.id}),/UNKNOWN_REVIEWED_ACTION_TASK/);
 }finally{await f.close();}
});
test('R85 落盘失败期间不可领取任务，失败确认不自动重发',async()=>{
 const f=await fixture();try{
  const d=await f.pair('target'),data=f.confirm(d);
  const original=f.gateway.save.bind(f.gateway);let release,entered,first=true;
  const waiting=new Promise(resolve=>{release=resolve;});
  const ready=new Promise(resolve=>{entered=resolve;});
  f.gateway.save=async()=>{if(first){first=false;entered();await waiting;throw Error('R85_TEST_WRITE_FAILED');}return original();};
  const execution=f.execute(data);
  await ready;
  assert.deepEqual(f.gateway.pending(d.deviceId),[]);
  const frames=[],detach=f.gateway.attach(d.deviceId,d.token,{write:frame=>frames.push(frame)});
  assert.match(frames[0],/"pending":\[\]/);
  release();await assert.rejects(execution,/R85_TEST_WRITE_FAILED/);
  await assert.rejects(f.execute(data),/R85_TEST_WRITE_FAILED/);
  assert.equal(f.gateway.list().length,1);assert.equal(f.gateway.list()[0].status,'stopped');
  assert.deepEqual(f.gateway.pending(d.deviceId),[]);await detach();
 }finally{await f.close();}
});
test('R85 统一取消保留真实任务终态及儿童权限边界',async()=>{
 const f=await fixture();try{
  const d=await f.pair('target'),one=await f.execute(f.confirm(d));
  await assert.rejects(cancelUnifiedReviewedTask(f.core,f.gateway,'child',{taskId:one.task.id}),/PARENT_REQUIRED/);
  const cancelled=await cancelUnifiedReviewedTask(f.core,f.gateway,'parent',{taskId:one.task.id});
  assert.equal(cancelled.ok,true);assert.equal(cancelled.task.status,'cancelled');
  assert.equal(cancelled.task.simulatedArrivalReported,false);
  assert.equal((await f.gateway.result(d.deviceId,d.token,{jobId:one.task.id,status:'running'})).ok,false);
 }finally{await f.close();}
});
