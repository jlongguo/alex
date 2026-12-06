// R83：已人工核对的文本动作入口。聊天、ASR partial、模型输出均不得调用此执行器。
// 本地网格与已批准的配对虚拟设备共用确认记录；不使用云模型或任意动作参数。
import {createHash,randomUUID} from 'node:crypto';
const names=Object.freeze({dock:'充电基站',study_desk:'学习书桌',sofa:'客厅沙发',story_corner:'故事角'});
const phrases=new Map([
 ['去书桌','study_desk'],['去学习书桌','study_desk'],['请去书桌','study_desk'],['go to the desk','study_desk'],['go to the study desk','study_desk'],
 ['去客厅','sofa'],['去沙发','sofa'],['去客厅沙发','sofa'],['go to the sofa','sofa'],
 ['去故事角','story_corner'],['go to the story corner','story_corner'],
 ['回充电基站','dock'],['返回充电基站','dock'],['去充电','dock'],['return to dock','dock'],['go to the dock','dock']
]);
const stops=new Set(['停止','急停','立即停止','紧急停止','stop','emergency stop']);
const id=/^[A-Za-z0-9_-]{8,100}$/;
const fail=code=>{throw Error(code);};
const flags={scope:'local-grid-simulator',physicalActionVerified:false,cloudModelUsed:false};
const remoteFlags={scope:'paired-virtual-device',physicalActionVerified:false,cloudModelUsed:false};
const devicePattern=/^dev-[0-9a-f-]{36}$/;
const jobPattern=/^job-[0-9a-f-]{36}$/;
function requireActor(actor){
 if(!['parent','child'].includes(actor))fail('INVALID_ACTOR');
}
function fields(data,keys){
 if(!data||typeof data!=='object'||Array.isArray(data)||
  Object.keys(data).sort().join(',')!==[...keys].sort().join(','))
  fail('INVALID_REVIEWED_ACTION_FIELDS');
}
export function parseReviewedRobotIntent(text){
 if(typeof text!=='string'||text.length>500||/[\x00-\x1f\x7f]/.test(text))
  fail('INVALID_REVIEWED_ACTION_TEXT');
 // 允许常见 ASR 句末标点；不做关键词或子串匹配，不删除否定词。
 const normalized=text.trim().toLowerCase().replace(/[。.!！]$/u,'').trim().replace(/ +/g,' ');
 if(stops.has(normalized))return {kind:'stop',key:'stop',label:'锁定全局模拟急停'};
 const destination=phrases.get(normalized);
 if(destination)return {kind:'navigate',destination,key:'navigate:'+destination,label:'移动至'+names[destination]};
 return null;
}
export function previewReviewedRobotAction(actor,data){
 requireActor(actor);fields(data,['text']);
 const intent=parseReviewedRobotIntent(data.text);
 if(!intent)return {ok:false,message:'未识别到明确模拟动作；没有执行任何指令。',...flags};
 if(intent.kind==='navigate'&&actor!=='parent')fail('PARENT_REQUIRED');
 return {ok:true,intent,confirmationRequired:true,...flags};
}
export function executeReviewedRobotAction(core,actor,data){
 requireActor(actor);fields(data,['text','confirmedIntent','requestId']);
 if(typeof data.requestId!=='string'||!id.test(data.requestId))fail('INVALID_REQUEST_ID');
 const preview=previewReviewedRobotAction(actor,{text:data.text});
 if(!preview.ok)return preview;
 if(data.confirmedIntent!==preview.intent.key)fail('INVALID_REVIEWED_ACTION_CONFIRMATION');
 if(preview.intent.kind==='stop'){
  const stopped=core.emergencyStop(actor);
  return {ok:stopped.ok,message:'全局模拟急停已锁定；仅家长可解除。',intent:preview.intent.key,
   emergencyStopped:core.state().robot.emergencyStopped,...flags};
 }
 // 调用既有 PolicyEngine、任务幂等和抢占逻辑；不另建任务存储。
 const destination=preview.intent.destination;
 const result=core.navigate({actor,capability:destination==='dock'?'navigation.dock':'navigation.goto',
  params:{destination},requestId:data.requestId});
 if(!result.ok)return {ok:false,message:result.message,...flags};
 const task=describeReviewedRobotTask(result.task);
 return {ok:true,intent:preview.intent.key,task,message:task.message,...flags};
}
export function describeReviewedRobotTask(task){
 if(!task||!Object.hasOwn(names,task.destination)||
  !['queued','running','succeeded','failed','stopped','cancelled'].includes(task.status))
  fail('INVALID_REVIEWED_ACTION_TASK');
 const target=names[task.destination];
 const messages={
  queued:'模拟任务已排队：'+target,
  running:'模拟机器人正在前往'+target+'，尚未到达。',
  succeeded:'模拟机器人已到达'+target+'。',
  failed:'前往'+target+'的模拟任务失败。',
  stopped:'前往'+target+'的模拟任务已停止。',
  cancelled:'前往'+target+'的模拟任务已取消。'
 };
 return {id:task.id,destination:task.destination,status:task.status,progress:task.progress,
  message:messages[task.status],...flags};
}
export function readReviewedRobotTask(core,actor,taskId){
 requireActor(actor);
 if(actor!=='parent')fail('PARENT_REQUIRED');
 if(typeof taskId!=='string'||!/^task-[1-9]\d*$/.test(taskId))fail('INVALID_REVIEWED_ACTION_TASK_ID');
 const task=core.listTasks().find(item=>item.id===taskId&&item.actor===actor);
 if(!task)fail('UNKNOWN_REVIEWED_ACTION_TASK');
 return {ok:true,task:describeReviewedRobotTask(task)};
}

// R85：配对虚拟设备状态仅投影已有网关任务，不能从文字推断到达。
export function readReviewedGatewayTask(gateway,actor,taskId){
 requireActor(actor);if(actor!=='parent')fail('PARENT_REQUIRED');
 if(typeof taskId!=='string'||!jobPattern.test(taskId))fail('INVALID_REVIEWED_ACTION_TASK_ID');
 const job=gateway.list().find(j=>j.id===taskId&&j.actor===actor&&j.reviewedVoice===true&&j.capability==='sim.navigation.goto');
 if(!job)fail('UNKNOWN_REVIEWED_ACTION_TASK');
 const destination=job.params.destination,target=names[destination];
 const arrived=job.status==='succeeded'&&job.telemetry?.phase==='arrived'&&job.telemetry.progress===100;
 const messages={queued:'配对虚拟设备任务已排队：'+target,running:'配对虚拟设备正在模拟导航至'+target+'，尚未完成。',
  succeeded:arrived?'配对虚拟设备已报告模拟到达'+target+'。':'缺少模拟到达证据，不能确认成功。',
  failed:'配对虚拟设备导航失败。',stopped:'服务端已停止配对虚拟设备任务，非物理停止证明。',cancelled:'服务端已取消配对虚拟设备任务。'};
 if(!target||!Object.hasOwn(messages,job.status))fail('INVALID_REVIEWED_ACTION_TASK');
 return {ok:true,task:{id:job.id,deviceId:job.deviceId,destination,status:job.status==='succeeded'&&!arrived?'failed':job.status,
  progress:arrived?100:Math.min(99,job.telemetry?.progress??0),simulatedArrivalReported:arrived,message:messages[job.status],...remoteFlags}};
}
export function readUnifiedReviewedTask(core,gateway,actor,taskId){
 return typeof taskId==='string'&&jobPattern.test(taskId)?readReviewedGatewayTask(gateway,actor,taskId):readReviewedRobotTask(core,actor,taskId);
}
export async function cancelUnifiedReviewedTask(core,gateway,actor,data){
 requireActor(actor);fields(data,['taskId']);if(actor!=='parent')fail('PARENT_REQUIRED');
 const {task}=readUnifiedReviewedTask(core,gateway,actor,data.taskId);
 const result=task.scope==='paired-virtual-device'?await gateway.cancel(actor,task.id):core.cancel(task.id,actor);
 return {...result,task:readUnifiedReviewedTask(core,gateway,actor,task.id).task};
}

// R83：确认记录只在当前服务进程内短期存在。只保存文字摘要、意图和会话摘要；
// requestId 与 reviewId 分离，审计日志的 requestId 不可充当执行凭据。
export class ReviewedRobotActionReviews {
 #reviews=new Map();
 constructor({clock=()=>Date.now(),ttlMs=60000,maxReviews=128,gateway=null}={}){
  if(typeof clock!=='function'||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>120000||
   !Number.isSafeInteger(maxReviews)||maxReviews<1||maxReviews>512)
   fail('INVALID_REVIEWED_ACTION_REVIEW_CONFIG');
  this.clock=clock;this.ttlMs=ttlMs;this.maxReviews=maxReviews;this.gateway=gateway;
 }
 #binding(value){
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value))fail('INVALID_REVIEWED_ACTION_SESSION');
  return value;
 }
 #hash(text){return createHash('sha256').update(text).digest('hex');}
 #sweep(){
  const now=this.clock();
  for(const [key,review] of this.#reviews)if(review.expiresAt<=now)this.#reviews.delete(key);
  return now;
 }
 preview(core,actor,sessionBinding,data){
  const binding=this.#binding(sessionBinding);
  const remote=!!data&&Object.hasOwn(data,'deviceId');
  if(remote)fields(data,['text','deviceId']);
  const result=previewReviewedRobotAction(actor,remote?{text:data.text}:data);
  let target=null;
  if(remote&&result.ok){
   if(!this.gateway||typeof data.deviceId!=='string'||!devicePattern.test(data.deviceId))fail('INVALID_REVIEWED_ACTION_DEVICE');
   if(result.intent.kind!=='navigate')fail('INVALID_REVIEWED_ACTION_STOP_TARGET');
   const device=this.gateway.reviewedNavigationTarget(data.deviceId);
   if(!device||!device.online)return {ok:false,message:'REVIEWED_ACTION_DEVICE_UNAVAILABLE',...remoteFlags};
   if(!this.gateway.safetyAllows(core.reviewSafetyRevision()))return {ok:false,message:'SIM_SAFETY_INTERLOCK_ACTIVE',...remoteFlags};
   target={deviceId:device.deviceId,name:device.name,connectionRevision:this.gateway.connectionRevision(device.deviceId),
    authorizationRevision:this.gateway.authorizationRevision(device.deviceId)};
  }
  if(!result.ok)return result;
  const now=this.#sweep();
  if(this.#reviews.size>=this.maxReviews)fail('REVIEWED_ACTION_REVIEW_LIMIT');
  const reviewId=randomUUID(),requestId='voice_'+randomUUID().replaceAll('-','');
  const expiresAt=now+this.ttlMs;
  this.#reviews.set(reviewId,{binding,actor,textDigest:this.#hash(data.text),
   intent:result.intent.key,requestId,expiresAt,revision:core.reviewSafetyRevision(),
   completedStop:null,target});
  return {...result,...(target?{...remoteFlags,deviceId:target.deviceId,targetName:target.name}:{}),reviewId,requestId,expiresInMs:this.ttlMs};
 }
 execute(core,actor,sessionBinding,data){
  requireActor(actor);
  fields(data,['text','confirmedIntent','requestId','reviewId']);
  const binding=this.#binding(sessionBinding);
  this.#sweep();
  const record=typeof data.reviewId==='string'?this.#reviews.get(data.reviewId):null;
  if(!record||record.binding!==binding||record.actor!==actor||
    record.requestId!==data.requestId||record.intent!==data.confirmedIntent||
    record.target||typeof data.text!=='string'||data.text.length>500||record.textDigest!==this.#hash(data.text))
   fail('INVALID_REVIEWED_ACTION_REVIEW');
  // 停止会改变 revision，因此停止重试只在锁仍有效且没有后续解除/停止时返回原结果。
  if(record.completedStop){
   if(record.completedStop.revision!==core.reviewSafetyRevision()||!core.state().robot.emergencyStopped)
    fail('INVALID_REVIEWED_ACTION_STALE_REVIEW');
   return structuredClone(record.completedStop.result);
  }
  if(record.revision!==core.reviewSafetyRevision())fail('INVALID_REVIEWED_ACTION_STALE_REVIEW');
  if(record.completedTaskId){
   // 确认凭据只能产生一个任务。即便原任务已被历史上限淘汰，也不可重新下发。
   const {task}=readReviewedRobotTask(core,actor,record.completedTaskId);
   return {ok:true,intent:record.intent,task,message:task.message,...flags};
  }
  const result=executeReviewedRobotAction(core,actor,{text:data.text,
   confirmedIntent:data.confirmedIntent,requestId:data.requestId});
  if(result.ok&&record.intent==='stop')
   record.completedStop={revision:core.reviewSafetyRevision(),result:structuredClone(result)};
  else if(result.ok&&result.task)
   record.completedTaskId=result.task.id;
  return result;
 }
 // 旧本地调用保持同步兼容；HTTP 统一入口显式 await 配对设备分支。
 async executeTarget(core,actor,sessionBinding,data){
  if(!data||!Object.hasOwn(data,'deviceId'))return this.execute(core,actor,sessionBinding,data);
  requireActor(actor);if(actor!=='parent')fail('PARENT_REQUIRED');
  fields(data,['text','confirmedIntent','requestId','reviewId','deviceId']);
  const binding=this.#binding(sessionBinding);this.#sweep();
  const record=typeof data.reviewId==='string'?this.#reviews.get(data.reviewId):null;
  if(!record?.target||record.binding!==binding||record.actor!==actor||record.target.deviceId!==data.deviceId||
    record.requestId!==data.requestId||record.intent!==data.confirmedIntent||typeof data.text!=='string'||
    data.text.length>500||record.textDigest!==this.#hash(data.text))fail('INVALID_REVIEWED_ACTION_REVIEW');
  if(record.revision!==core.reviewSafetyRevision()||!this.gateway.safetyAllows(record.revision)||
    !this.gateway.connectionAllows(data.deviceId,record.target.connectionRevision))fail('INVALID_REVIEWED_ACTION_STALE_REVIEW');
  if(this.gateway.authorizationRevision(data.deviceId)!==record.target.authorizationRevision)
   return {ok:false,message:'DEVICE_AUTHORIZATION_CHANGED',...remoteFlags};
  if(record.completedTaskId){
   const {task}=readReviewedGatewayTask(this.gateway,actor,record.completedTaskId);
   return {ok:true,intent:record.intent,task,message:task.message,...remoteFlags};
  }
  // 一个确认只能尝试一次派发。并发请求共享同一 Promise；异常后不得隐式重发。
  if(!record.remoteAttempt)record.remoteAttempt=this.#executeRemote(actor,record,data);
  return record.remoteAttempt;
 }
 async #executeRemote(actor,record,data){
  const target=this.gateway.reviewedNavigationTarget(data.deviceId);
  if(!target?.online)return {ok:false,message:'REVIEWED_ACTION_DEVICE_UNAVAILABLE',...remoteFlags};
  const intent=parseReviewedRobotIntent(data.text);
  const result=await this.gateway.dispatchReviewedNavigation(actor,{deviceId:data.deviceId,capability:'sim.navigation.goto',
   params:{destination:intent.destination},requestId:record.requestId},record.revision,record.target.connectionRevision);
  if(!result.ok)return {...result,...remoteFlags};
  record.completedTaskId=result.job.id;
  const {task}=readReviewedGatewayTask(this.gateway,actor,result.job.id);
  return {ok:true,intent:record.intent,task,message:task.message,...remoteFlags};
 }
}
