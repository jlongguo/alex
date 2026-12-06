import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeviceRegistry} from '../scripts/device-registry.mjs';
import {DeviceGateway} from '../scripts/device-gateway.mjs';
import {ReviewedRobotActionReviews} from '../scripts/reviewed-robot-action.mjs';
import {HomeCore} from '../dist/index.js';

const navigation='sim.navigation.goto';
const binding='a'.repeat(64);

async function fixture(t,protocol=4){
 const dir=await mkdtemp(join(tmpdir(),'alex-r86-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'gateway.json'),deviceFile=join(dir,'devices.json');
 let elapsed=0;
 const core=new HomeCore();
 const options={leaseClock:()=>elapsed,safety:()=>({
  locked:core.robot.getState().emergencyStopped,revision:core.reviewSafetyRevision()
 })};
 const registry=new DeviceRegistry(deviceFile);
 const gateway=new DeviceGateway(file,registry,options);
 const device=await registry.complete(registry.start('parent').code,'R86 模拟设备');
 await gateway.announce(device.deviceId,device.token,[navigation,'display.face'],protocol);
 await gateway.approve('parent',device.deviceId,[navigation,'display.face']);
 const attach=(target=gateway)=>{
  const frames=[];
  const output={closed:false,write:frame=>frames.push(frame),end(){this.closed=true;}};
  const detach=target.attach(device.deviceId,device.token,output);
  const ready=JSON.parse(frames[0].split('\n')[1].slice(6));
  return {detach,output,ready,frames};
 };
 const restart=async()=>{
  const loaded=new DeviceRegistry(deviceFile);await loaded.load();
  const target=new DeviceGateway(file,loaded,options);await target.load();
  return {registry:loaded,gateway:target};
 };
 const dispatch=(requestId,target=gateway)=>target.dispatch('parent',{
  deviceId:device.deviceId,capability:navigation,params:{destination:'study_desk'},requestId
 });
 const result=(jobId,status,leaseId,target=gateway)=>target.result(device.deviceId,device.token,{jobId,status,leaseId});
 const renew=(leaseId,target=gateway)=>target.heartbeat(device.deviceId,device.token,leaseId);
 return {file,core,gateway,device,attach,restart,dispatch,result,renew,advance:ms=>{elapsed+=ms;}};
}

test('R86 独占租约续期、到期、换代；旧任务与凭据均不可随重连续用',async t=>{
 const f=await fixture(t),g=f.gateway,{deviceId,token}=f.device;
 assert.equal((await f.dispatch('r86-no-lease')).ok,false);
 assert.equal((await f.renew()).message,'DEVICE_LEASE_REQUIRED');
 const a=f.attach(),lease=a.ready.leaseId;
 assert.equal(a.ready.leaseTtlMs,15000);
 assert.throws(()=>f.attach(),/DEVICE_LEASE_ALREADY_ACTIVE/);
 await assert.rejects(g.announce(deviceId,token,[navigation],3),/DEVICE_LEASE_DOWNGRADE_DENIED/);
 const {job}=await f.dispatch('r86-first-job');
 assert.equal((await f.result(job.id,'running')).message,'DEVICE_LEASE_REQUIRED');
 assert.equal((await f.result(job.id,'running',lease)).ok,true);
 assert.equal((await f.result(job.id,'running',lease)).duplicate,true);
 assert.equal((await f.renew('wrong-lease')).ok,false);
 f.advance(12000);
 assert.equal((await f.renew(lease)).ok,true);
 f.advance(14999);
 assert.equal(g.online(deviceId),true);
 f.advance(1);
 assert.equal(g.online(deviceId),false);
 assert.equal((await f.renew(lease)).ok,false);
 assert.equal((await f.result(job.id,'succeeded',lease)).message,'DEVICE_LEASE_REQUIRED');
 assert.equal(await g.expire(),1);
 assert.equal(a.output.closed,true);

 const b=f.attach();
 assert.notEqual(b.ready.leaseId,lease);
 assert.deepEqual(b.ready.pending,[]);
 await a.detach();
 assert.equal(g.online(deviceId),true);
 assert.equal((await f.result(job.id,'running',lease)).message,'DEVICE_LEASE_REQUIRED');
 assert.equal((await f.result(job.id,'running',b.ready.leaseId)).message,'TASK_ALREADY_TERMINAL');
 assert.equal((await f.dispatch('r86-first-job')).job.status,'stopped');
 const fresh=await f.dispatch('r86-fresh-job');
 assert.equal(fresh.ok,true);
 assert.notEqual(fresh.job.id,job.id);
 assert.equal((await readFile(f.file,'utf8')).includes(b.ready.leaseId),false);
 await b.detach();
});

test('R86 running 回执落盘时断开，重连也不签发旧任务的执行许可',async t=>{
 const f=await fixture(t),g=f.gateway,a=f.attach();
 const {job}=await f.dispatch('r86-running-race');
 const save=g.save.bind(g);
 let entered,release,first=true;
 const reached=new Promise(resolve=>{entered=resolve;});
 const blocked=new Promise(resolve=>{release=resolve;});
 g.save=async()=>{if(first){first=false;entered();await blocked;}return save();};
 const claim=f.result(job.id,'running',a.ready.leaseId);
 await reached;
 const stopping=a.detach();
 let b;
 try{b=f.attach();assert.deepEqual(b.ready.pending,[]);}
 finally{release();}
 assert.equal((await claim).message,'TASK_FEEDBACK_EXPIRED');
 await stopping;
 assert.equal(g.list()[0].status,'stopped');
 assert.equal((await f.result(job.id,'running',b.ready.leaseId)).message,'TASK_ALREADY_TERMINAL');
 await b.detach();
});

test('R86 撤销后重新授权、急停解除和断开重连均须重新预览确认',async t=>{
 const f=await fixture(t),g=f.gateway,{deviceId}=f.device,a=f.attach();
 const reviews=new ReviewedRobotActionReviews({gateway:g});
 const prepare=()=>{
  const p=reviews.preview(f.core,'parent',binding,{text:'去书桌',deviceId});
  assert.equal(p.ok,true);
  return {text:'去书桌',confirmedIntent:p.intent.key,requestId:p.requestId,reviewId:p.reviewId,deviceId};
 };
 const execute=data=>reviews.executeTarget(f.core,'parent',binding,data);
 const withdrawn=prepare();
 await g.approve('parent',deviceId,[]);
 await g.approve('parent',deviceId,[navigation]);
 assert.equal((await execute(withdrawn)).message,'DEVICE_AUTHORIZATION_CHANGED');
 const locked=prepare();
 f.core.emergencyStop('child');await g.stopForSafety();f.core.resetEmergencyStop('parent');
 await assert.rejects(execute(locked),/INVALID_REVIEWED_ACTION_STALE_REVIEW/);
 const disconnected=prepare();
 await a.detach();
 const b=f.attach();
 await assert.rejects(execute(disconnected),/INVALID_REVIEWED_ACTION_STALE_REVIEW/);
 assert.equal(g.list().length,0);
 const fresh=await execute(prepare());
 assert.equal(fresh.ok,true);
 await b.detach();
});

test('R86 任务淘汰、重启及同请求并发均不重派，冲突参数仍返回冲突',async t=>{
 const f=await fixture(t,3),g=f.gateway,{deviceId}=f.device;
 const request={deviceId,capability:'display.face',params:{expression:'neutral'},requestId:'r86-oldest-request'};
 const [a,b]=await Promise.all([g.dispatch('parent',request),g.dispatch('parent',request)]);
 assert.equal(a.job.id,b.job.id);
 assert.equal((await g.cancel('parent',a.job.id)).ok,true);
 for(let i=0;i<200;i++){
  const {job}=await g.dispatch('parent',{...request,requestId:'r86-fill-'+i});
  assert.equal((await g.cancel('parent',job.id)).ok,true);
 }
 assert.equal(g.list().some(j=>j.id===a.job.id),false);
 const loaded=(await f.restart()).gateway;
 for(const target of [g,loaded]){
  assert.deepEqual(await target.dispatch('parent',request),{
   ok:false,message:'GATEWAY_REQUEST_ALREADY_RECORDED',jobId:a.job.id
  });
  assert.equal((await target.dispatch('parent',{...request,params:{expression:'happy'}})).message,'IDEMPOTENCY_CONFLICT');
  assert.equal(target.list().length,200);
  assert.deepEqual(target.pending(deviceId),[]);
 }
});

test('R86 迁移旧快照的保留任务，服务重启停止旧动作并要求新租约',async t=>{
 const f=await fixture(t),a=f.attach();
 const {job}=await f.dispatch('r86-before-restart');
 const snapshot=JSON.parse(await readFile(f.file,'utf8'));
 assert.equal(snapshot.schemaVersion,2);
 delete snapshot.requestReceipts;
 await writeFile(f.file,JSON.stringify(snapshot));
 await assert.rejects(f.restart(),/INVALID_GATEWAY_REQUEST_RECEIPTS/);
 snapshot.schemaVersion=1;
 await writeFile(f.file,JSON.stringify(snapshot));
 const restarted=(await f.restart()).gateway;
 assert.equal(restarted.online(f.device.deviceId),false);
 assert.equal((await f.renew(a.ready.leaseId,restarted)).ok,false);
 const b=f.attach(restarted);
 assert.deepEqual(b.ready.pending,[]);
 assert.equal((await f.dispatch('r86-before-restart',restarted)).job.status,'stopped');
 assert.equal((await f.result(job.id,'running',a.ready.leaseId,restarted)).message,'DEVICE_LEASE_REQUIRED');
 assert.equal((await f.result(job.id,'running',b.ready.leaseId,restarted)).message,'TASK_ALREADY_TERMINAL');
 await b.detach();
});
