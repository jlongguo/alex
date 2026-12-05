// R83：已人工核对的文本动作入口。聊天、ASR partial、模型输出均不得调用此执行器。
// 仅支持内置网格模拟器；不使用云模型、不接受设备 ID 或任意动作参数。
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
 if(stops.has(normalized))return {kind:'stop',key:'stop',label:'锁定本地模拟机器人急停'};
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
  return {ok:stopped.ok,message:'本地模拟急停已锁定；仅家长可解除。',intent:preview.intent.key,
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
