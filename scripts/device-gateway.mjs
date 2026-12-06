import {createHash,randomUUID} from 'node:crypto';
import {JsonStateStore} from './state-store.mjs';
import {MAP, occupied} from '../dist/robot/map.js';
import {SIM_MAP_VERSION} from './navigation-simulator.mjs';

// IMPORTANT: commands in v0.5 are virtual presentation/simulation commands only.
// There is no actuator/motor transport, and no generic device execute endpoint.
export const VIRTUAL_CAPABILITIES=Object.freeze(['sim.navigation.goto','display.face','audio.output']);
const destinations=['dock','study_desk','sofa','story_corner'];
const faces=['neutral','happy','sleepy'];
const terminal=new Set(['succeeded','failed','stopped','cancelled']);
const requestPattern=/^[a-zA-Z0-9_-]{8,100}$/;
const jobPattern=/^job-[0-9a-f-]{36}$/;
const receiptLimit=4096;
const leaseMs=15_000;
const receiptKey=(actor,requestId)=>actor+':'+requestId;
const actionDigest=(deviceId,capability,params,reviewedVoice)=>
  createHash('sha256').update(JSON.stringify([deviceId,capability,params,reviewedVoice])).digest('hex');
const safeString=(s,max)=>typeof s==='string'&&s.length>0&&s.length<=max;
const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const validateCapabilities=c=>{
  if(!Array.isArray(c)||c.length>VIRTUAL_CAPABILITIES.length||new Set(c).size!==c.length||c.some(x=>!VIRTUAL_CAPABILITIES.includes(x)))throw new Error('INVALID_DEVICE_CAPABILITIES');
  return [...c].sort();
};
export function validateVirtualAction(capability,params){
  if(!VIRTUAL_CAPABILITIES.includes(capability)||!params||typeof params!=='object'||Array.isArray(params))throw new Error('INVALID_GATEWAY_ACTION');
  const keys=Object.keys(params);
  if(capability==='sim.navigation.goto'&&keys.length===1&&keys[0]==='destination'&&destinations.includes(params.destination))return {destination:params.destination};
  if(capability==='display.face'&&keys.length===1&&keys[0]==='expression'&&faces.includes(params.expression))return {expression:params.expression};
  if(capability==='audio.output'&&keys.length===1&&keys[0]==='text'&&safeString(params.text,200))return {text:params.text};
  throw new Error('INVALID_GATEWAY_ACTION');
}

export class DeviceGateway {
  #receipts=new Map();
  #leases=new Map();
  #authorizationPending=new Set();
  constructor(file,registry,{clock=()=>Date.now(),leaseClock=()=>performance.now(),freshMs=30_000,timeoutMs=60_000,safety=()=>({locked:false,revision:0})}={}){
    this.store=new JsonStateStore(file);this.registry=registry;this.clock=clock;this.freshMs=freshMs;this.timeoutMs=timeoutMs;
    this.safety=safety;this.leaseClock=leaseClock;
    // 只追踪曾使用 SSE 的设备。纯 poll 客户端仍兼容既有心跳协议。
    this.streamEpochs=new Map();this.streamLost=new Set();
    // 尚未持久化成功的动作不可被 poll 或 SSE ready 读取。
    this.unpublished=new Set();
    this.jobs=[];this.events=[];this.eventSeq=0;this.listeners=new Map();this.serial=Promise.resolve();
  }
  #exclusive(fn){const op=this.serial.catch(()=>{}).then(fn);this.serial=op.catch(()=>{});return op;}
  safetyState(){return this.safety();}
  safetyAllows(revision){const state=this.safetyState();return state.locked===false&&state.revision===revision;}
  connectionRevision(id){return this.streamEpochs.get(id)??0;}
  connectionAllows(id,revision){
    return !this.streamLost.has(id)&&this.connectionRevision(id)===revision&&
      (this.registry.get(id)?.protocolVersion!==4||!!this.#activeLease(id));
  }
  authorizationRevision(id){return this.registry.get(id)?.authorizationRevision??0;}
  #activeLease(id){
    const lease=this.#leases.get(id);
    return lease&&lease.expiresAt>this.leaseClock()?lease:null;
  }
  #leaseAllows(id,leaseId){
    return this.registry.get(id)?.protocolVersion!==4||
      (typeof leaseId==='string'&&this.#activeLease(id)?.id===leaseId);
  }
  async heartbeat(id,token,leaseId){
    if(this.registry.get(id)?.protocolVersion!==4)return this.registry.heartbeat(id,token);
    if(!this.registry.authenticate(id,token))throw Error('DEVICE_UNAUTHORIZED');
    const lease=this.#activeLease(id);
    if(!lease||lease.id!==leaseId)return {ok:false,message:'DEVICE_LEASE_REQUIRED'};
    await this.registry.heartbeat(id,token);
    if(this.#activeLease(id)!==lease||!this.registry.authenticate(id,token))
      return {ok:false,message:'DEVICE_LEASE_REQUIRED'};
    lease.expiresAt=this.leaseClock()+leaseMs;
    return {ok:true,deviceId:id,leaseTtlMs:leaseMs};
  }
  async load(){
    const snapshot=await this.store.load();if(!snapshot)return;
    if(![1,2].includes(snapshot.schemaVersion)||!Array.isArray(snapshot.jobs)||snapshot.jobs.length>200)throw new Error('INVALID_GATEWAY_STATE');
    if(snapshot.events!==undefined){
      if(!Number.isSafeInteger(snapshot.eventSeq)||snapshot.eventSeq<0
       ||!Array.isArray(snapshot.events)||snapshot.events.length>500)
       throw Error('INVALID_GATEWAY_EVENTS');
      let previous=0;
      for(const e of snapshot.events){
        if(!e||!Number.isSafeInteger(e.seq)||e.seq<=previous||e.seq>snapshot.eventSeq
         ||typeof e.type!=='string'||!/^[a-z][a-z.]{2,60}$/.test(e.type)
         ||typeof e.deviceId!=='string'||!/^dev-[0-9a-f-]{36}$/.test(e.deviceId)
         ||typeof e.jobId!=='string'||!/^job-[0-9a-f-]{36}$/.test(e.jobId)
         ||typeof e.at!=='string'||!Number.isFinite(Date.parse(e.at))
         ||!['queued','running','succeeded','failed','stopped','cancelled'].includes(e.status)
         ||(e.requestId!==undefined&&!/^[a-zA-Z0-9_-]{8,100}$/.test(e.requestId))
         ||!['at,deviceId,jobId,requestId,seq,status,type',
           'at,deviceId,jobId,seq,status,type'].includes(Object.keys(e).sort().join(',')))
         throw Error('INVALID_GATEWAY_EVENTS');
        previous=e.seq;
      }
      this.events=structuredClone(snapshot.events);this.eventSeq=snapshot.eventSeq;
    }
    const ids=new Set();
    this.jobs=snapshot.jobs.map(j=>{
      if(!j||!/^job-[0-9a-f-]{36}$/.test(j.id)||ids.has(j.id)||!safeString(j.deviceId,80)||!['queued','running','succeeded','failed','stopped','cancelled'].includes(j.status)||!['parent','child'].includes(j.actor)||!Number.isFinite(j.createdMs)||!safeString(j.createdAt,60)||!safeString(j.updatedAt,60)||typeof j.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(j.requestId))throw new Error('INVALID_GATEWAY_STATE');
      validateVirtualAction(j.capability,j.params);ids.add(j.id);
      return {...j,status:terminal.has(j.status)?j.status:'stopped',reason:terminal.has(j.status)?j.reason:'Interrupted by server restart; not replayed',updatedAt:terminal.has(j.status)?j.updatedAt:new Date(this.clock()).toISOString()};
    });
    const receipts=snapshot.requestReceipts;
    // v2 必须保留账本，避免损坏的快照被按只含近期任务的旧格式加载。
    if((snapshot.schemaVersion===2||receipts!==undefined)&&(!Array.isArray(receipts)||receipts.length>receiptLimit))
      throw Error('INVALID_GATEWAY_REQUEST_RECEIPTS');
    const requestReceipts=new Map(),receiptIds=new Set();
    for(const row of receipts??[]){
      if(!row||!['parent','child'].includes(row.actor)||typeof row.requestId!=='string'||!requestPattern.test(row.requestId)||
        typeof row.jobId!=='string'||!jobPattern.test(row.jobId)||typeof row.digest!=='string'||!/^[a-f0-9]{64}$/.test(row.digest))
        throw Error('INVALID_GATEWAY_REQUEST_RECEIPTS');
      const key=receiptKey(row.actor,row.requestId);
      if(requestReceipts.has(key)||receiptIds.has(row.jobId))throw Error('INVALID_GATEWAY_REQUEST_RECEIPTS');
      requestReceipts.set(key,row);receiptIds.add(row.jobId);
    }
    for(const job of this.jobs){
      const key=receiptKey(job.actor,job.requestId);
      const params=validateVirtualAction(job.capability,job.params);
      const digest=actionDigest(job.deviceId,job.capability,params,job.reviewedVoice===true);
      if(receipts===undefined&&!requestReceipts.has(key)){
        requestReceipts.set(key,{actor:job.actor,requestId:job.requestId,jobId:job.id,digest});
      }else{
        const receipt=requestReceipts.get(key);
        if(receipt?.jobId!==job.id||receipt.digest!==digest)throw Error('INVALID_GATEWAY_REQUEST_RECEIPTS');
      }
    }
    this.#receipts=requestReceipts;
    if(this.jobs.some((j,i)=>snapshot.jobs[i].status!==j.status)){
      for(const j of this.jobs.filter((x,i)=>snapshot.jobs[i].status!==x.status))
       this.#record('job.stopped',j);
      await this.save();
    }
  }
  save(){return this.store.save({schemaVersion:2,jobs:this.jobs,eventSeq:this.eventSeq,events:this.events,
    requestReceipts:[...this.#receipts.values()]});}
  async flush(){await this.serial;await this.store.flush();}
  #record(type,job){
    const entry={seq:++this.eventSeq,type,deviceId:job.deviceId,jobId:job.id,
      requestId:job.requestId,status:job.status,at:new Date(this.clock()).toISOString()};
    this.events.push(entry);if(this.events.length>500)this.events.shift();
    return entry;
  }
  getEvents(after=0,{limit=100}={}){
    if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>500)
      throw Error('INVALID_GATEWAY_EVENT_CURSOR');
    return {latestSeq:this.eventSeq,oldestSeq:this.events[0]?.seq??null,
      cursorExpired:this.events.length>0&&after<this.events[0].seq-1,
      events:structuredClone(this.events.filter(e=>e.seq>after).slice(0,limit))};
  }
  list(){return this.jobs.map(j=>({...j,params:{...j.params}}));}
  forDevice(id){return this.list().filter(j=>j.deviceId===id);}
  pending(id){return this.forDevice(id).filter(j=>j.status==='queued'&&!this.unpublished.has(j.id)&&this.safetyAllows(j.safetyRevision??0)&&this.connectionAllows(id,j.connectionRevision??0)&&this.#authorized(j)&&this.online(id));}
  #authorized(job){
    const device=this.registry.get(job.deviceId);
    return !!device&&!device.revoked&&!this.#authorizationPending.has(job.deviceId)&&
      device.authorizationRevision===(job.authorizationRevision??0)&&device.capabilities.includes(job.capability)&&
      (!job.reviewedVoice||device.protocolVersion>=2);
  }
  online(id){
    const d=this.registry.get(id);
    if(!d||d.revoked||this.streamLost.has(id)||this.#authorizationPending.has(id))return false;
    if(d.protocolVersion===4)return !!this.#activeLease(id);
    const seen=d?.lastSeenAt?Date.parse(d.lastSeenAt):0;
    const age=this.clock()-seen;
    return Number.isFinite(seen)&&age>=0&&age<=this.freshMs;
  }
  async announce(deviceId,token,capabilities,protocolVersion){
    if(![1,2,3,4].includes(protocolVersion))throw new Error('INVALID_PROTOCOL_VERSION');
    if(!this.registry.authenticate(deviceId,token))throw Error('DEVICE_UNAUTHORIZED');
    const caps=validateCapabilities(capabilities);
    if(this.#authorizationPending.has(deviceId))throw Error('DEVICE_AUTHORIZATION_PENDING');
    const upgrade=protocolVersion===4&&this.registry.get(deviceId)?.protocolVersion!==4;
    this.#authorizationPending.add(deviceId);
    try{
      await this.registry.announce(deviceId,token,caps,protocolVersion);
      if(upgrade){
        const listeners=this.listeners.get(deviceId);
        this.listeners.delete(deviceId);
        this.streamEpochs.set(deviceId,this.connectionRevision(deviceId)+1);
        for(const res of listeners??[])res.end();
      }
    }finally{this.#authorizationPending.delete(deviceId);}
    // Declared capabilities are not permissions: parent must explicitly approve them.
    return {ok:true,deviceId,protocolVersion,declaredCapabilities:caps,approvedCapabilities:this.registry.get(deviceId)?.capabilities??[]};
  }
  async approve(actor,deviceId,capabilities){
    if(actor!=='parent')throw new Error('PARENT_REQUIRED');
    const caps=validateCapabilities(capabilities);
    if(this.#authorizationPending.has(deviceId))throw Error('DEVICE_AUTHORIZATION_PENDING');
    this.#authorizationPending.add(deviceId);
    try{await this.registry.approve(actor,deviceId,caps);}
    finally{this.#authorizationPending.delete(deviceId);}
    return {ok:true,deviceId,approvedCapabilities:caps};
  }
  reviewedNavigationTargets(){
    return this.registry.list().filter(d=>!d.revoked&&d.protocolVersion>=2&&d.capabilities.includes('sim.navigation.goto'))
      .map(d=>({deviceId:d.id,name:d.name,online:this.online(d.id),protocolVersion:d.protocolVersion}));
  }
  reviewedNavigationTarget(deviceId){
    return this.reviewedNavigationTargets().find(d=>d.deviceId===deviceId)??null;
  }
  dispatchReviewedNavigation(actor,data,revision,connectionRevision){
    return this.dispatch(actor,data,revision,connectionRevision,{reviewedVoice:true});
  }
  async dispatch(actor,{deviceId,capability,params,requestId},revision=this.safetyState().revision,connectionRevision=this.connectionRevision(deviceId),{reviewedVoice=false}={}){
    if(reviewedVoice&&capability!=='sim.navigation.goto')throw Error('INVALID_GATEWAY_ACTION');
    if(actor!=='parent')throw new Error('PARENT_REQUIRED');
    if(!safeString(deviceId,80))throw new Error('INVALID_DEVICE_ID');
    const sanitized=validateVirtualAction(capability,params);
    if(!safeString(requestId,100)||!requestPattern.test(requestId))throw new Error('INVALID_REQUEST_ID');
    const allowedAtRequest=this.safetyAllows(revision);
    const authorizationRevision=this.authorizationRevision(deviceId);
    const key=receiptKey(actor,requestId),digest=actionDigest(deviceId,capability,sanitized,reviewedVoice);
    return this.#exclusive(async()=>{
      if(!allowedAtRequest||!this.safetyAllows(revision))return {ok:false,message:'SIM_SAFETY_INTERLOCK_ACTIVE'};
      if(!this.connectionAllows(deviceId,connectionRevision))return {ok:false,message:'DEVICE_CONNECTION_CHANGED'};
      const receipt=this.#receipts.get(key);
      if(receipt){
        if(receipt.digest!==digest)return {ok:false,message:'IDEMPOTENCY_CONFLICT'};
        const previous=this.jobs.find(j=>j.id===receipt.jobId);
        return previous?{ok:true,message:'Existing gateway task',job:{...previous}}:
          {ok:false,message:'GATEWAY_REQUEST_ALREADY_RECORDED',jobId:receipt.jobId};
      }
      const device=this.registry.get(deviceId);
      if(!device||device.revoked)throw new Error('UNKNOWN_DEVICE');
      if(!device.capabilities.includes(capability))return {ok:false,message:'DEVICE_CAPABILITY_NOT_APPROVED'};
      if(reviewedVoice&&device.protocolVersion<2)return {ok:false,message:'REVIEWED_NAVIGATION_PROTOCOL_REQUIRED'};
      if(!this.online(deviceId))return {ok:false,message:'DEVICE_OFFLINE'};
      if(device.authorizationRevision!==authorizationRevision)return {ok:false,message:'DEVICE_AUTHORIZATION_CHANGED'};
      if(capability==='sim.navigation.goto'&&this.jobs.some(j=>j.deviceId===deviceId&&j.capability===capability&&!terminal.has(j.status)))return {ok:false,message:'DEVICE_NAVIGATION_BUSY'};
      // 活动任务不能被有界历史淘汰，否则停止事件和结果关联会丢失。
      if(this.jobs.length>=200&&!this.jobs.some(j=>terminal.has(j.status)))return {ok:false,message:'GATEWAY_CAPACITY_REACHED'};
      // 旧请求凭据不能随任务详情淘汰，账本满时拒绝新派发。
      if(this.#receipts.size>=receiptLimit)return {ok:false,message:'GATEWAY_REQUEST_RECEIPTS_FULL'};
      const now=this.clock();
      const job={id:`job-${randomUUID()}`,actor,deviceId,capability,params:sanitized,requestId,safetyRevision:revision,connectionRevision,...(reviewedVoice?{reviewedVoice:true}:{}),status:'queued',createdMs:now,createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString(),reason:null};
      job.authorizationRevision=authorizationRevision;
      this.jobs.unshift(job);if(this.jobs.length>200)this.jobs.splice(this.jobs.findLastIndex(j=>terminal.has(j.status)),1);
      this.#receipts.set(key,{actor,requestId,jobId:job.id,digest});
      this.#record('job.queued',job);
      this.unpublished.add(job.id);
      try{await this.save();}catch(error){
        // 持久化失败时不允许设备领取该动作。内存保留终态以拒绝重复派发。
        this.#stopJobs([job],'Gateway dispatch persistence failed');
        try{await this.save();}catch{throw Error('GATEWAY_DISPATCH_PERSISTENCE_FAILED');}
        throw error;
      }finally{this.unpublished.delete(job.id);}
      // 落盘等待期间可能急停；过期任务绝不能作为新任务通知设备。
      if(!this.safetyAllows(revision)){
        this.#stopJobs([job],'Simulation safety interlock changed');await this.save();
        return {ok:false,message:'SIM_SAFETY_INTERLOCK_ACTIVE'};
      }
      if(!this.connectionAllows(deviceId,connectionRevision)){
        this.#stopJobs([job],'Device connection changed');await this.save();
        return {ok:false,message:'DEVICE_CONNECTION_CHANGED'};
      }
      if(!this.#authorized(job)||!this.online(deviceId)){
        this.#stopJobs([job],'Device authorization or availability changed');await this.save();
        return {ok:false,message:'DEVICE_AUTHORIZATION_CHANGED'};
      }
      this.#notify(deviceId,{type:'job.queued',job});
      return {ok:true,message:'Virtual device task queued',job:{...job}};
    });
  }
  #stopJobs(jobs,reason){
    const changed=jobs.filter(j=>!terminal.has(j.status));
    for(const job of changed){
      job.status='stopped';job.reason=reason;job.updatedAt=new Date(this.clock()).toISOString();
      this.#record('job.stopped',job);this.#notify(job.deviceId,{type:'job.stopped',job});
    }
    return changed.length;
  }
  // 与 dispatch 使用同一串行队列，急停时所有未终结模拟工作停止。
  stopForSafety(){return this.#exclusive(async()=>{
    const count=this.#stopJobs(this.jobs,'Simulation safety interlock active');
    await this.save();return count;
  });}
  stopDisconnected(deviceId){return this.#exclusive(async()=>{
    const count=this.#stopJobs(this.jobs.filter(j=>j.deviceId===deviceId&&
      (j.connectionRevision??0)!==this.connectionRevision(deviceId)),'Device stream disconnected; no replay');
    if(count)await this.save();return count;
  });}
  async #assertFreshFeedback(job){
    // A stale heartbeat or expired task must not produce new success
    // evidence just because the scheduled housekeeping tick has not run.
    const unsafe=!this.safetyAllows(job.safetyRevision??0);
    const stale=!this.online(job.deviceId)||!this.connectionAllows(job.deviceId,job.connectionRevision??0)||
      !this.#authorized(job);
    const timedOut=this.clock()-job.createdMs>this.timeoutMs;
    if(!unsafe&&!stale&&!timedOut)return true;
    job.status='stopped';
    job.reason=unsafe?'Simulation safety interlock changed':stale?'Device disconnected or heartbeat stale':'Gateway task timed out';
    job.updatedAt=new Date(this.clock()).toISOString();
    this.#record('job.stopped',job);
    await this.save();
    this.#notify(job.deviceId,{type:'job.stopped',job});
    return false;
  }
  async result(deviceId,token,{jobId,status,reason,leaseId}){
    if(!this.registry.authenticate(deviceId,token))throw new Error('DEVICE_UNAUTHORIZED');
    if(!['running','succeeded','failed'].includes(status)||!safeString(jobId,80)||reason!==undefined&&(typeof reason!=='string'||reason.length>160))throw new Error('INVALID_GATEWAY_RESULT');
    return this.#exclusive(async()=>{
      const job=this.jobs.find(j=>j.id===jobId&&j.deviceId===deviceId);
      if(!job)throw new Error('UNKNOWN_GATEWAY_JOB');
      if(!this.registry.authenticate(deviceId,token))throw Error('DEVICE_UNAUTHORIZED');
      if(!this.#leaseAllows(deviceId,leaseId))return {ok:false,message:'DEVICE_LEASE_REQUIRED'};
      if(!this.registry.get(deviceId)?.capabilities.includes(job.capability)){
        if(!terminal.has(job.status)){this.#stopJobs([job],'Device capability revoked');await this.save();}
        return {ok:false,message:'DEVICE_CAPABILITY_NOT_APPROVED'};
      }
      // Terminal acknowledgements remain idempotent only if they were
      // completed before expiry. An already-running device must still pass
      // current heartbeat/deadline checks even for a duplicate 'running'.
      if(terminal.has(job.status)){
        if(job.status===status)return {ok:true,job:{...job},duplicate:true};
        return {ok:false,message:'TASK_ALREADY_TERMINAL'};
      }
      if(!await this.#assertFreshFeedback(job))return {ok:false,message:'TASK_FEEDBACK_EXPIRED'};
      if(job.status===status)return {ok:true,job:{...job},duplicate:true};
      if(status==='running'&&job.status!=='queued')return {ok:false,message:'INVALID_TASK_TRANSITION'};
      if(status==='succeeded'&&job.status!=='running')return {ok:false,message:'INVALID_TASK_TRANSITION'};
      if(status==='succeeded'&&job.capability==='sim.navigation.goto'&&(job.reviewedVoice===true||this.registry.get(deviceId)?.protocolVersion>=2) && (job.telemetry?.phase!=='arrived'||job.telemetry.progress!==100))return {ok:false,message:'NAVIGATION_ARRIVAL_EVIDENCE_REQUIRED'};
      if(status==='succeeded'&&this.registry.get(deviceId)?.protocolVersion>=3
        &&['display.face','audio.output'].includes(job.capability)
        &&job.presentationEvidence?.phase!=='rendered')
        return {ok:false,message:'VIRTUAL_PRESENTATION_EVIDENCE_REQUIRED'};
      job.status=status;job.updatedAt=new Date(this.clock()).toISOString();if(status==='failed')job.reason=reason||'Device reported failure';
      this.#record('job.updated',job);
      await this.save();
      // running 回执是设备开始执行的门槛；落盘期间失效的租约不能放行。
      if(status==='running'&&!await this.#assertFreshFeedback(job))
        return {ok:false,message:'TASK_FEEDBACK_EXPIRED'};
      this.#notify(deviceId,{type:'job.updated',job});
      return {ok:true,job:{...job}};
    });
  }
  async presentation(deviceId,token,{jobId,sequence,phase,kind,observed,leaseId}={}) {
    if(!this.registry.authenticate(deviceId,token))throw new Error('DEVICE_UNAUTHORIZED');
    if(typeof jobId!=='string'||!/^job-[0-9a-f-]{36}$/.test(jobId)
      ||!Number.isSafeInteger(sequence)||sequence!==1||phase!=='rendered'
      ||!['display.face','audio.output'].includes(kind)
      ||!observed||typeof observed!=='object'||Array.isArray(observed))
      throw new Error('INVALID_PRESENTATION_FEEDBACK');
    return this.#exclusive(async()=>{
      const job=this.jobs.find(j=>j.id===jobId&&j.deviceId===deviceId);
      if(!job)throw new Error('UNKNOWN_GATEWAY_JOB');
      if(!this.registry.authenticate(deviceId,token))throw Error('DEVICE_UNAUTHORIZED');
      if(!this.#leaseAllows(deviceId,leaseId))return {ok:false,message:'DEVICE_LEASE_REQUIRED'};
      const device=this.registry.get(deviceId);
      if(device?.protocolVersion<3)throw new Error('PRESENTATION_PROTOCOL_V3_REQUIRED');
      if(!device?.capabilities.includes(kind)||job.capability!==kind)
        throw new Error('INVALID_PRESENTATION_CAPABILITY');
      if(job.status!=='running')return {ok:false,message:'INVALID_PRESENTATION_JOB_STATE'};
      if(!await this.#assertFreshFeedback(job))return {ok:false,message:'TASK_FEEDBACK_EXPIRED'};
      const expected=kind==='display.face'?{expression:job.params.expression}
        :{characters:job.params.text.length};
      if(!sameJson(observed,expected))throw new Error('INVALID_PRESENTATION_FEEDBACK');
      if(job.presentationEvidence){
        if(job.presentationEvidence.phase==='rendered'
          &&job.presentationEvidence.kind===kind)
          return {ok:true,duplicate:true,jobId};
        return {ok:false,message:'PRESENTATION_ALREADY_RECORDED'};
      }
      job.presentationEvidence={
        sequence,kind,phase:'rendered',at:new Date(this.clock()).toISOString()
      };
      job.updatedAt=new Date(this.clock()).toISOString();
      this.#record('presentation.rendered',job);
      await this.save();
      this.#notify(deviceId,{type:'presentation.rendered',jobId,kind});
      return {ok:true,jobId,kind,phase:'rendered'};
    });
  }
  async telemetry(deviceId,token,{jobId,sequence,phase,progress,pose,mapVersion,leaseId}){
    if(!this.registry.authenticate(deviceId,token))throw new Error('DEVICE_UNAUTHORIZED');
    if(typeof jobId!=='string'||!/^job-[0-9a-f-]{36}$/.test(jobId)||!Number.isSafeInteger(sequence)||sequence<1||sequence>10000||!['planning','moving','arrived','blocked'].includes(phase)||!Number.isInteger(progress)||progress<0||progress>100||mapVersion!==SIM_MAP_VERSION||!pose||typeof pose!=='object'||Array.isArray(pose)||Object.keys(pose).sort().join(',')!=='heading,x,y'||![pose.x,pose.y,pose.heading].every(Number.isFinite)||pose.heading<-Math.PI-0.01||pose.heading>Math.PI+0.01||occupied(pose.x,pose.y))throw new Error('INVALID_NAVIGATION_FEEDBACK');
    if((phase==='arrived')!== (progress===100))throw new Error('INVALID_NAVIGATION_FEEDBACK');
    return this.#exclusive(async()=>{
      const job=this.jobs.find(j=>j.id===jobId&&j.deviceId===deviceId);
      if(!job)throw new Error('UNKNOWN_GATEWAY_JOB');
      if(!this.registry.authenticate(deviceId,token))throw Error('DEVICE_UNAUTHORIZED');
      if(!this.#leaseAllows(deviceId,leaseId))return {ok:false,message:'DEVICE_LEASE_REQUIRED'};
      if(job.capability!=='sim.navigation.goto'||job.status!=='running'||this.registry.get(deviceId)?.protocolVersion<2||!this.registry.get(deviceId)?.capabilities.includes(job.capability))return {ok:false,message:'NAVIGATION_FEEDBACK_NOT_ALLOWED'};
      if(!await this.#assertFreshFeedback(job))return {ok:false,message:'TASK_FEEDBACK_EXPIRED'};
      if(job.telemetry && sequence<=job.telemetry.sequence)return {ok:false,message:'NAVIGATION_FEEDBACK_OUT_OF_ORDER'};
      if(job.telemetry && progress<job.telemetry.progress)return {ok:false,message:'NAVIGATION_PROGRESS_REGRESSION'};
      if((!job.telemetry&&phase!=='planning')||(job.telemetry?.phase==='planning'&&!['planning','moving','arrived','blocked'].includes(phase))||(job.telemetry?.phase==='blocked'))return {ok:false,message:'INVALID_NAVIGATION_PHASE'};
      if(phase==='arrived'){
        const target=MAP.destinations[job.params.destination];
        if(Math.hypot(pose.x-target.x,pose.y-target.y)>0.5)return {ok:false,message:'NAVIGATION_TARGET_MISMATCH'};
      }
      if(job.telemetry?.phase==='arrived')return {ok:false,message:'NAVIGATION_ALREADY_ARRIVED'};
      job.telemetry={sequence,phase,progress,pose:{x:pose.x,y:pose.y,heading:pose.heading},mapVersion,updatedAt:new Date(this.clock()).toISOString()};
      job.updatedAt=job.telemetry.updatedAt;
      this.#record('navigation.feedback',job);
      await this.save();this.#notify(deviceId,{type:'navigation.feedback',jobId,telemetry:job.telemetry});
      return {ok:true,jobId,telemetry:{...job.telemetry}};
    });
  }
  async cancel(actor,jobId){
    if(actor!=='parent')throw new Error('PARENT_REQUIRED');
    return this.#exclusive(async()=>{
      const job=this.jobs.find(j=>j.id===jobId);
      if(!job)throw new Error('UNKNOWN_GATEWAY_JOB');
      if(terminal.has(job.status))return {ok:false,message:'TASK_ALREADY_TERMINAL'};
      job.status='cancelled';job.reason='Cancelled by parent';job.updatedAt=new Date(this.clock()).toISOString();
      this.#record('job.cancelled',job);
      await this.save();this.#notify(job.deviceId,{type:'job.cancelled',job});return {ok:true,job:{...job}};
    });
  }
  async disconnect(deviceId){
    this.#leases.delete(deviceId);
    return this.#exclusive(async()=>{
      const now=new Date(this.clock()).toISOString();
      const changed=this.jobs.filter(j=>j.deviceId===deviceId&&!terminal.has(j.status));
      for(const job of changed){
        job.status='stopped';job.reason='Device revoked';job.updatedAt=now;
        this.#record('job.stopped',job);
      }
      if(changed.length)await this.save();
      this.#notify(deviceId,{type:'device.revoked'});
      for(const connection of this.listeners.get(deviceId)??[])try{connection.end();}catch{}
      this.listeners.delete(deviceId);
    });
  }
  async expire(){
    return this.#exclusive(async()=>{
      for(const [id,lease] of this.#leases){
        if(this.#activeLease(id)&&!this.registry.get(id)?.revoked)continue;
        // 先令代际失效，再结束 SSE，避免重连领走正在失效的旧任务。
        this.#detachStream(id,lease.response,this.listeners.get(id));
        lease.response.end();
      }
      const now=this.clock(),ts=new Date(now).toISOString();let changed=0;
      for(const job of this.jobs.filter(j=>!terminal.has(j.status))){
        const unauthorized=!this.#authorized(job);
        if(!this.safetyAllows(job.safetyRevision??0)||now-job.createdMs>this.timeoutMs || !this.online(job.deviceId)||
          !this.connectionAllows(job.deviceId,job.connectionRevision??0)||unauthorized){
          job.status='stopped';job.reason=!this.safetyAllows(job.safetyRevision??0)?'Simulation safety interlock changed':
            unauthorized?'Device authorization or protocol changed':!this.online(job.deviceId)||!this.connectionAllows(job.deviceId,job.connectionRevision??0)?'Device disconnected or heartbeat stale':'Gateway task timed out';job.updatedAt=ts;changed++;
          this.#record('job.stopped',job);
          this.#notify(job.deviceId,{type:'job.stopped',job});
        }
      }
      if(changed)await this.save();return changed;
    });
  }
  attach(deviceId,token,res){
    if(!this.registry.authenticate(deviceId,token))throw new Error('DEVICE_UNAUTHORIZED');
    if(this.#authorizationPending.has(deviceId))throw Error('DEVICE_AUTHORIZATION_PENDING');
    const leased=this.registry.get(deviceId)?.protocolVersion===4;
    if(leased&&this.#leases.has(deviceId))throw Error('DEVICE_LEASE_ALREADY_ACTIVE');
    if(!this.listeners.has(deviceId))this.listeners.set(deviceId,new Set());
    const listeners=this.listeners.get(deviceId);
    if(listeners.size>=3)throw new Error('DEVICE_CONNECTION_LIMIT');
    const lease=leased?{id:randomUUID(),response:res,expiresAt:this.leaseClock()+leaseMs}:null;
    if(lease)this.#leases.set(deviceId,lease);
    this.streamLost.delete(deviceId);
    listeners.add(res);
    const ready={deviceId,pending:this.pending(deviceId),...(lease?{leaseId:lease.id,leaseTtlMs:leaseMs}:{})};
    try{res.write(`event: ready\ndata: ${JSON.stringify(ready)}\n\n`);}
    catch(error){this.#detachStream(deviceId,res,listeners);throw error;}
    return ()=>{
      if(this.#detachStream(deviceId,res,listeners))return this.stopDisconnected(deviceId);
    };
  }
  #detachStream(id,response,listeners){
    if(!listeners?.delete(response)||listeners.size||this.listeners.get(id)!==listeners)return false;
    this.listeners.delete(id);
    this.#leases.delete(id);
    // 同步提升连接版本：即使重连早于异步停止落盘，也不能延续旧任务链。
    this.streamEpochs.set(id,this.connectionRevision(id)+1);
    this.streamLost.add(id);
    return true;
  }
  #notify(id,message){
    const frame=`event: gateway-event\ndata: ${JSON.stringify(message)}\n\n`;
    for(const res of this.listeners.get(id)??[])try{res.write(frame);}catch{ /* disconnected client cleanup on close */ }
  }
}
