const $ = id => document.getElementById(id);
let state=null,lastTask=null,busy=false,refreshInFlight=false;
let companionActor=null,companionSessionId=null,companionBusy=false,companionProvider='offline';
const learnerResume=window.AlexLearnerResume.createLearnerResumeState();
let companionIdentityEpoch=0;
let reviewedAction=null,reviewedTaskId=null,reviewedTaskStatus=null,reviewedActionBusy=false,reviewedPollBusy=false,reviewedUiEpoch=0;
let reviewedDraftRevision=0,reviewedTranscriptPending=false;
let reviewedTargetsBusy=false,lastReviewedTargetsPoll=0;
let curriculum=[],currentLearningPlans=[];
let lastProviderBillingPoll=0,providerBillingBusy=false;
const deniedVoice={voiceInputAllowed:false,voiceOutputAllowed:false,cloudTextAllowed:false};
let companionPrivacy={...deniedVoice};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const color = {dock:'#8ac7a8',study_desk:'#79a4db',sofa:'#c4a4dc',story_corner:'#e7b76b'};
const labels={dock:'充电基站',study_desk:'学习书桌',sofa:'客厅沙发',story_corner:'故事角'};
async function api(path,data){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const json=await r.json();if(!r.ok||json.ok===false)throw new Error(json.message||json.error||'Request failed');return json;}
// One global status channel: action feedback must not disappear when a workspace is hidden.
function notify(message,isError=false){
 const text=String(message|| (isError?'操作失败':'操作已完成'));
 const el=$('notice');el.textContent=text;el.classList.remove('hidden');el.classList.toggle('error',isError);
 $('command-result').textContent=text;$('command-result').classList.toggle('error',isError);
}
async function act(path,data){
 const emergency=path==='/api/safety/stop';
 if(busy&&!emergency)return;
 if(!emergency)busy=true;
 try{const res=await api(path,data);notify(res.message||'操作已提交');await refresh();}
 catch(e){notify(e.message,true);}
 finally{if(!emergency)busy=false;}
}
async function refresh(){if(refreshInFlight)return;refreshInFlight=true;try{const r=await fetch('/api/state',{cache:'no-store'});if(r.status===401){await initAuth();$('connection').textContent='请登录家庭中枢';return;}if(!r.ok)throw new Error('Server unavailable');state=await r.json();render(state);void refreshReviewedRobotAction();void refreshReviewedRobotTargets();$('connection').textContent='中枢已连接';$('connection').style.color='#269774';}catch(e){$('connection').textContent='连接失败';$('connection').style.color='#bc6854';if(reviewedTaskId){reviewedTaskStatus=null;reviewedStatus('连接中断，无法核实动作状态。');}}finally{refreshInFlight=false;}}
function mapDraw(s){const svgScale=10;const map=s.map;
 const rect=(r,fill,stroke='',rad=4)=>`<rect x="${r.x*svgScale}" y="${r.y*svgScale}" width="${r.w*svgScale}" height="${r.h*svgScale}" rx="${rad}" fill="${fill}" ${stroke?`stroke="${stroke}" stroke-width="1"`:''}/>`;
 const rooms=[{x:1.2,y:1.5,t:'学习区',w:18},{x:23,y:1.5,t:'客厅',w:17},{x:43,y:1.5,t:'阅读区',w:15},{x:2,y:31,t:'走廊',w:50}];
 $('rooms').innerHTML=rooms.map(r=>`<text x="${(r.x+r.w/2)*10}" y="${r.y*10+18}" font-size="12" text-anchor="middle" fill="#9bafc0" font-weight="600">${r.t}</text>`).join('')+
 map.furniture.map(f=>rect(f,'#c4d4e3')+`<text x="${(f.x+f.w/2)*10}" y="${(f.y+f.h/2)*10+4}" font-size="12" fill="#607b91" text-anchor="middle">${f.label}</text>`).join('')+map.walls.map(w=>rect(w,'#879cad','',0)).join('');
 const dests=Object.entries(map.destinations).map(([k,d])=>`<circle cx="${d.x*10}" cy="${d.y*10}" r="11" fill="${color[k]}25" stroke="${color[k]}" stroke-width="2"/><circle cx="${d.x*10}" cy="${d.y*10}" r="3.5" fill="${color[k]}"/>`).join('');
 $('obstacles').innerHTML=dests+(s.robot.obstaclePresent?'<circle cx="260" cy="170" r="25" fill="#e78d7455" stroke="#d76b52" stroke-width="2" stroke-dasharray="5 3"/><text x="260" y="174" font-size="10" text-anchor="middle" fill="#a74639">障碍</text>':'');
 const r=s.robot;const path=s.path;
 const segments=path.length?`<polyline points="${[[r.x,r.y],...path.map(p=>[p.x,p.y])].map(p=>p.map(q=>q*10).join(',')).join(' ')}" stroke="#2caa91" stroke-width="2.5" stroke-dasharray="7 6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`:'';
 $('routes').innerHTML=segments;
 $('robot').innerHTML=`<circle cx="${r.x*10}" cy="${r.y*10}" r="17" fill="#72c6ba55"/><g transform="translate(${r.x*10} ${r.y*10}) rotate(${r.heading*180/Math.PI})"><circle r="12" fill="#2f9d88" stroke="white" stroke-width="2.5"/><circle cx="4" cy="-4" r="2" fill="white"/><circle cx="4" cy="4" r="2" fill="white"/><path d="M 5 -2 L 10 0 L 5 2" fill="none" stroke="white" stroke-width="1.5"/></g>`;
}
function render(s){mapDraw(s);$('device-count').innerHTML='1 <sub>台</sub>';$('skill-count').innerHTML=s.skills.length+' <sub>项</sub>';$('task-count').innerHTML=s.tasks.length+' <sub>项</sub>';
 $('nav-skill-count').textContent=String(s.skills.length);
 const robot=s.robot;const active=s.tasks.find(t=>t.id===s.activeTaskId);const latest=s.tasks[0];
 $('battery').textContent=Math.round(robot.battery)+'%';$('position').textContent=`(${robot.x.toFixed(1)}, ${robot.y.toFixed(1)})`; $('active-task').textContent=active?labels[active.destination]:(latest?.status==='succeeded'?'已完成':'空闲');
 $('safety-state').textContent=robot.emergencyStopped?'急停锁定':robot.obstaclePresent?'障碍物存在':'正常';$('safety-state').style.color=robot.emergencyStopped?'#c4564b':'';
 $('global-safety-state').textContent=robot.emergencyStopped?'全局模拟急停锁定':robot.obstaclePresent?'检测到模拟障碍物':'模拟状态正常';
 const moving=robot.movement==='moving';$('motion-pill').textContent=robot.emergencyStopped?'⛔ 急停':moving?'↗ 移动中':'● 待命';$('motion-pill').className='pill '+(robot.emergencyStopped?'':moving?'green':'green');
 const p=active?.progress ?? (latest?.status==='succeeded'?100:0);$('progress-value').textContent=p+'%';$('progress-bar').style.width=p+'%';
 $('btn-reset').disabled=!robot.emergencyStopped;$('obstacle').checked=robot.obstaclePresent;
 const icons=['📚','📖','🏠']; const skillsMarkup=s.skills.map((skill,i)=>`<div class="skill-item"><div class="skill-icon">${icons[i]??'✳'}</div><div class="skill-info"><strong>${esc(skill.name)}</strong><small>${esc(skill.description)}</small></div><button type="button" data-skill="${esc(skill.id)}">启动</button></div>`).join('');
 $('skills-list').innerHTML=skillsMarkup;
 const filter=$('events-filter').value.trim().toLowerCase();
 const events=s.events.filter(e=>!filter||`${e.type} ${e.message}`.toLowerCase().includes(filter)).slice(-100).reverse();
 $('event-counter').textContent=s.events.length+' EVENTS';
 $('events').innerHTML=events.map(e=>`<div class="event-row"><span class="event-time">${new Date(e.timestamp).toLocaleTimeString('zh-CN',{hour12:false})}</span><span class="event-kind">${esc(e.type)}</span><span class="event-message" title="${esc(e.message)}">${esc(e.message)}</span></div>`).join('')||'<p class="helper">暂无符合条件的事件。</p>';
}
$('command-form').addEventListener('submit',async e=>{e.preventDefault();const t=$('command-text').value.trim();if(t)await act('/api/command',{text:t,actor:$('actor').value,requestId:'ui_'+crypto.randomUUID().replaceAll('-','')});});
document.querySelectorAll('[data-command]').forEach(b=>b.addEventListener('click',()=>{$('command-text').value=b.dataset.command;$('command-form').requestSubmit();}));
document.querySelectorAll('[data-dest]').forEach(b=>b.addEventListener('click',()=>act('/api/tasks',{capability:b.dataset.dest==='dock'?'navigation.dock':'navigation.goto',params:{destination:b.dataset.dest},actor:$('actor').value})));
$('skills-list').addEventListener('click',async e=>{
 const button=e.target.closest('[data-skill]');if(!button)return;
 const id=button.dataset.skill;
 if(authorizedActor&&['learning.english','story.interactive','quiz.science'].includes(id)){
  if(companionBusy)return;
  companionBusy=true;
  try{
   const picked=$('companion-lesson').value;
   const lesson=curriculum.find(c=>c.id===picked&&c.skillId===id);
   const res=await api('/api/skills/invoke',{id,...(lesson?{lessonId:picked}:{})});
   if(!res.session)throw new Error('SKILL_SESSION_NOT_CREATED');
   companionSessionId=res.session.id;
   $('companion-mode').value=res.session.mode;
   fillLessonOptions(res.session.mode,res.session.lessonId);
   showCompanion(res.session);
   await refreshCompanionInfo();
   window.location.hash='#overview';
   companionNotice('已从技能中心开启 '+(id==='learning.english'?'A1 英语':id==='quiz.science'?'科学小问答':'互动故事')+' 对话。');
   notify('互动技能已启动；请在 Alex 互动终端回复。');
  }catch(err){notify(err.message,true);}
  finally{companionBusy=false;}
 }else void act('/api/skills/invoke',{id,actor:$('actor').value});
});
$('btn-stop').addEventListener('click',()=>act('/api/safety/stop',{actor:$('actor').value}));
$('btn-reset').addEventListener('click',()=>act('/api/safety/reset',{actor:$('actor').value}));
$('obstacle').addEventListener('change',e=>act('/api/environment',{obstaclePresent:e.target.checked,actor:$('actor').value}));
$('events-filter').addEventListener('input',()=>{if(state)render(state);});
setInterval(()=>{$('clock').textContent=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});},1000);
let eventStream=null,refreshTimer=null;
function refreshCurrentView(force=false){
 if(force){lastGatewayPoll=0;lastWorkflowRefresh=0;lastPlanPoll=0;lastProposalPoll=0;lastFamilyPoll=0;lastAuditPoll=0;}
 switch(document.body.dataset.currentPage){
  case 'devices':void refreshGateway();break;
  case 'tasks':void refreshWorkflows();void refreshPlans();void refreshProposals();break;
  case 'events':void refreshAudit();break;
  case 'family':void refreshFamily();break;
 }
}
function launchConsole(){
 void refresh();
 void refreshCompanionInfo();
 void refreshLearnerJourney();
 refreshCurrentView(true);
 if(refreshTimer===null)refreshTimer=setInterval(()=>{void refresh();refreshCurrentView();},1800);
 if(!eventStream){
  eventStream=new EventSource('/api/events');
  eventStream.addEventListener('home-event',()=>{void refresh();refreshCurrentView(true);});
 }
}
window.addEventListener('hashchange',()=>refreshCurrentView(true));
window.addEventListener('pagehide',stopConsole);
let currentAuthSession=null;
// Authentication cookies are shared across same-origin tabs. Notify them
// only after a committed login/logout; never put identity or draft data on
// the channel. Reload instead of retaining any previous console state.
const authChanges=typeof BroadcastChannel==='function'?new BroadcastChannel('alex-local-auth-change'):null;
authChanges?.addEventListener('message',event=>{
 if(event.data!=='session-changed')return;
 document.body.inert=true;
 stopConsole();
 location.reload();
});
function notifyOtherAuthTabs(){authChanges?.postMessage('session-changed');}
async function logoutLocal(){
 const response=await fetch('/api/auth/logout',{method:'POST'});
 if(!response.ok)throw new Error('退出家庭会话失败');
 notifyOtherAuthTabs();
 location.reload();
}
function stopConsole(){
 if(refreshTimer!==null){clearInterval(refreshTimer);refreshTimer=null;}
 eventStream?.close();eventStream=null;
}
function renderAuthEntry(session){
 currentAuthSession=session;
 const entry=$('auth-entry');
 const status=$('auth-session-status');
 const local=session.mode==='local';
 const verified=local&&session.authenticated;
 $('logout').classList.toggle('hidden',!verified);
 entry.classList.toggle('hidden',verified&&session.actor==='parent');
 if(!local){status.textContent='演示模式 · 无家长授权';entry.textContent='启用家长授权';}
 else if(!verified){status.textContent='未登录';entry.textContent='家长登录';}
 else if(session.actor==='child'){status.textContent=session.learnerId?'独立学习者已登录':'共享儿童（兼容旧版）';entry.textContent='切换为家长';}
 else {status.textContent='家长已验证';entry.textContent='家长登录';}
}
let demoGuideOpener=null;
function openAuthDialog(session){
 const demo=session.mode==='demo';
 if(demo)demoGuideOpener=document.activeElement;
 $('auth-form').classList.toggle('hidden',demo);
 $('auth-demo-guide').classList.toggle('hidden',!demo);
 $('auth-overlay').classList.remove('hidden');
 if(!demo){
  $('auth-role').value='parent';
  $('auth-code').value='';
  $('auth-code').classList.add('hidden');
  $('auth-code-label').classList.add('hidden');
  $('auth-code').required=false;
  $('auth-secret').minLength=12;
  $('auth-error').textContent='';
  $('auth-secret').value='';
  $('auth-secret').focus();
 }else $('auth-demo-close').focus();
}
function applySession(session){
 authorizedActor=session.mode==='local'&&session.authenticated?session.actor:null;
 const companionIdentity=session.learnerId?'learner:'+session.learnerId:authorizedActor;
 learnerResume.switchOwner(companionIdentity);
 renderJourneyCourse();
 $('learner-journey-resume').disabled=true;
 if(companionActor!==companionIdentity) {
  companionIdentityEpoch++;
  clearFamilyOnboarding();
  cancelVoiceHandoff();
  reviewedUiEpoch++;reviewedAction=null;reviewedTaskId=null;reviewedTaskStatus=null;
  reviewedTranscriptPending=false;
  lastReviewedTargetsPoll=0;$('reviewed-robot-target').innerHTML='<option value="">本地模拟机器人</option>';
  reviewedStatus('尚未预览动作。');
  voiceBridge.interrupt('identity-changed');
  cloudAudioBridge.interrupt('identity-changed');
  streamingAudioBridge.interrupt('identity-changed');
  realtimePcmBridge.interrupt('identity-changed');
  streamingSpeechBridge.interrupt('identity-changed');
  audioCapabilities={inputAllowed:false,outputAllowed:false,provider:'disabled'};
  companionPrivacy={...deniedVoice};voiceBridge.setConsent(companionPrivacy);
  privacyPollAt=0;
  companionActor=companionIdentity;companionSessionId=null;
  if(companionAbort){
   companionAbort.abort();companionAbort=null;companionBusy=false;
  }
  $('companion-text').value='';
  $('companion-messages').replaceChildren();
  $('companion-history').replaceChildren(new Option('选择历史会话',''));
  $('companion-assignments').replaceChildren();
  $('companion-course-progress').replaceChildren();
  $('companion-progress-summary').textContent='';
  $('learner-journey-plans').replaceChildren();
  $('learner-journey-status').textContent='';
  $('companion-cancel').disabled=true;
  companionState('idle');companionNotice('');
 }
 $('companion-demo-entry').classList.toggle('hidden',session.mode!=='demo');
 for(const id of ['companion-new','companion-delete','companion-text','companion-send','companion-mode','companion-lesson','companion-history','companion-progress-scope']){
  $(id).disabled=!authorizedActor;
 }
 $('companion-privacy').textContent=authorizedActor
  ?'当前为经过验证的 '+(authorizedActor==='parent'?'家长':'儿童')+' 会话；聊天不会控制设备。'
  :'需启用本地家庭认证并登录，才能进行 AI 对话。';
 const parent=authorizedActor==='parent',local=!!authorizedActor;
 updateReviewedRobotButtons();
 $('gateway-section').classList.toggle('hidden',!parent);
 $('device-access-note').classList.toggle('hidden',parent);
 $('workflow-section').classList.toggle('hidden',!parent);
 $('plan-section').classList.toggle('hidden',!parent);
 // Only parents can review pending proposals; children may create inert proposals.
 $('proposal-section').classList.toggle('hidden',!local);
 $('proposal-review-panel').classList.toggle('hidden',!parent);
 $('tasks-access-note').classList.toggle('hidden',parent);
 $('family-private').classList.toggle('hidden',!parent);
 $('family-access-note').classList.toggle('hidden',parent);
 $('audit-access-note').classList.toggle('hidden',parent);
 $('audit-list').classList.toggle('hidden',!parent);
 if(parent){lastGatewayPoll=0;lastFamilyPoll=0;lastAuditPoll=0;void refreshFamilyOnboarding();}
}
async function initAuth(){
 try{
  const response=await fetch('/api/auth/session',{cache:'no-store'});
  if(!response.ok)throw new Error('认证服务不可用');
  const session=await response.json();
  renderAuthEntry(session);
  $('actor').disabled=session.mode!=='demo';
  applySession(session);
  if(session.mode==='local'&&!session.authenticated){
   stopConsole();
   openAuthDialog(session);
   return;
  }
  $('auth-overlay').classList.add('hidden');
  if(session.mode==='local')$('actor').value=session.actor;
  launchConsole();
  window.dispatchEvent(new Event('alex:console-ready'));
  void refreshCompanionPrivacy(true);
 }catch(err){$('connection').textContent='认证服务连接失败';notify(err.message,true);}
}
$('auth-entry').addEventListener('click',async()=>{
 const session=currentAuthSession;
 if(!session)return;
 if(session.mode==='demo'){openAuthDialog(session);return;}
 if(!session.authenticated){openAuthDialog(session);return;}
 if(session.actor==='child'){
  if(!window.confirm('将退出儿童会话并切换到家长登录，是否继续？'))return;
  try{
   await logoutLocal();
  }catch(e){notify(e.message,true);}
 }
});
$('auth-demo-close').addEventListener('click',()=>{
 $('auth-overlay').classList.add('hidden');
 const opener=demoGuideOpener;
 demoGuideOpener=null;
 (opener instanceof HTMLButtonElement&&opener.getClientRects().length?opener:$('auth-entry')).focus();
});
document.querySelectorAll('[data-parent-auth-entry]').forEach(button=>button.addEventListener('click',()=>$('auth-entry').click()));
$('auth-role').addEventListener('change',()=>{
 const role=$('auth-role').value;
 $('auth-secret').minLength=role==='parent'?12:6;
 const learner=role==='learner';
 $('auth-code').classList.toggle('hidden',!learner);
 $('auth-code-label').classList.toggle('hidden',!learner);
 $('auth-code').required=learner;
});
$('auth-form').addEventListener('submit',async e=>{
  e.preventDefault();
  $('auth-error').textContent='';
  const role=$('auth-role').value,secret=$('auth-secret').value;
  const code=role==='learner'?$('auth-code').value.trim().toLowerCase():undefined;
  try{
    const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role,secret,...(code?{code}:{})})});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'登录失败');
    $('auth-secret').value='';
    $('auth-code').value='';
    notifyOtherAuthTabs();
    await initAuth();
  }catch(err){$('auth-error').textContent=err.message;}
});
$('logout').addEventListener('click',async()=>{
  try{await logoutLocal();}catch(e){notify(e.message,true);}
});
// v0.5 local-only virtual device dispatch. Device tokens are NEVER exposed to this console.
let lastGatewayPoll=0,gatewayBusy=false,authorizedActor=null;
let gatewayEventCursor=0,gatewayEventCache=[];
async function refreshGateway(){
  if(!authorizedActor||authorizedActor!=='parent')return;
  const now=Date.now();if(now-lastGatewayPoll<1400)return;lastGatewayPoll=now;
  try{
    const [devicesResponse,jobsResponse,mapResponse,eventResponse]=await Promise.all([
      fetch('/api/devices'),fetch('/api/gateway/jobs'),fetch('/api/gateway/navigation-map'),
      fetch('/api/gateway/events?after='+gatewayEventCursor+'&limit=100',{cache:'no-store'})
    ]);
    if(!devicesResponse.ok||!jobsResponse.ok)throw new Error('需要本地家长认证');
    const allDevices=(await devicesResponse.json()).devices.filter(d=>d.id?.startsWith('dev-'));
    const jobs=(await jobsResponse.json()).jobs;
    if(mapResponse.ok)renderGatewayNavigationMap((await mapResponse.json()).map,jobs);
    if(eventResponse.ok){
      const timeline=await eventResponse.json();
      if(timeline.cursorExpired)gatewayEventCache=[];
      gatewayEventCache.push(...timeline.events);
      if(gatewayEventCache.length>60)gatewayEventCache=gatewayEventCache.slice(-60);
      if(timeline.events.length)gatewayEventCursor=timeline.events.at(-1).seq;
      $('gateway-events-notice').textContent=timeline.cursorExpired
       ?'旧事件历史已截断；从当前保留的序列继续查看。'
       :'最新事件序列：'+timeline.latestSeq+'；所有事件仅为模拟设备元数据。';
      $('gateway-events').innerHTML=gatewayEventCache.slice(-20).reverse().map(e=>
       '<div class="event-row"><span class="event-time">#'+esc(e.seq)+'</span>'+
       '<span class="event-kind">'+esc(e.type)+'</span><span class="event-message">'+
       esc(e.status)+' · '+esc(e.deviceId)+' · '+esc(e.jobId)+
       (e.requestId?' · '+esc(e.requestId):'')+'</span></div>'
      ).join('')||'<p class="helper">暂无设备事件。</p>';
    }else $('gateway-events-notice').textContent='无法读取事件：需要本地家长认证。';
    $('device-count').innerHTML=`${1+allDevices.length} <sub>台</sub>`;
    $('nav-device-count').textContent=String(1+allDevices.length);
    const select=$('gateway-device'),current=select.value;
    select.innerHTML=allDevices.filter(d=>!d.revoked).map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    if(allDevices.some(d=>d.id===current&&!d.revoked))select.value=current;
    $('gateway-device-list').innerHTML=allDevices.length?allDevices.map(d=>{
      const needs=(d.declaredCapabilities||[]).filter(c=>!d.capabilities.includes(c));
      return `<div class="skill-item"><div class="skill-icon">🤖</div><div class="skill-info"><strong>${esc(d.name)}</strong><small>${d.revoked?'已撤销':`已授权：${esc((d.capabilities||[]).join(', ')||'暂无')} · 待批准：${esc(needs.join(', ')||'无')}`}</small></div>${needs.length&&!d.revoked?`<button type="button" data-approve="${esc(d.id)}">批准虚拟能力</button>`:''}</div>`;
    }).join(''):'<p class="helper">尚未配对设备。请在家长账户中生成配对码并运行 scripts/virtual-device.mjs。</p>';
    $('gateway-tasks').innerHTML=jobs.slice(0,8).map(j=>`<div class="event-row"><span class="event-time">${esc(j.status)}</span><span class="event-kind">${esc(j.capability)}</span><span class="event-message">${esc(j.deviceId)} · ${esc(JSON.stringify(j.params))}${j.telemetry?` · ${esc(j.telemetry.phase)} ${j.telemetry.progress}% · (${j.telemetry.pose.x.toFixed(1)},${j.telemetry.pose.y.toFixed(1)})`:''}</span>${['queued','running'].includes(j.status)?`<button type="button" data-cancel-job="${esc(j.id)}">取消</button>`:''}</div>`).join('')||'<p class="helper">暂无网关任务。</p>';
    $('gateway-notice').textContent=`已绑定 ${allDevices.length} 个设备；最近 ${jobs.length} 项任务。只有显式批准的虚拟能力才能执行。`;
  }catch(e){$('gateway-notice').textContent=e.message;}
}
function renderGatewayNavigationMap(map,jobs){
  const svg=$('gateway-navigation-map');if(!svg)return;
  const rects=[...map.walls,...map.furniture].map(x=>`<rect x="${x.x*10}" y="${x.y*10}" width="${x.w*10}" height="${x.h*10}" rx="2" fill="#c5d5e5"/>`).join('');
  const markers=Object.entries(map.destinations).map(([name,p])=>`<circle cx="${p.x*10}" cy="${p.y*10}" r="7" fill="#57b49c"/><text x="${p.x*10+10}" y="${p.y*10-8}" font-size="11" fill="#294e60">${esc(name)}</text>`).join('');
  const positions=new Map();for(const job of jobs)if(job.telemetry&&!positions.has(job.deviceId))positions.set(job.deviceId,job.telemetry);
  const robots=[...positions.values()].map(t=>`<g><circle cx="${t.pose.x*10}" cy="${t.pose.y*10}" r="9" fill="#2e7cc5" stroke="white" stroke-width="2"/><text x="${t.pose.x*10+11}" y="${t.pose.y*10+5}" font-size="12" fill="#17354b">${t.progress}%</text></g>`).join('');
  svg.innerHTML=rects+markers+robots;
}
$('gateway-pair-form').addEventListener('submit',async e=>{
  e.preventDefault();if(gatewayBusy)return;gatewayBusy=true;
  try{
    const name=$('gateway-pair-name').value.trim();if(!name)throw new Error('请填写设备名称');
    const started=await api('/api/devices/pair/start',{});
    const linked=await api('/api/devices/pair/complete',{code:started.code,name});
    const command=`ALEX_DEVICE_ID='${linked.deviceId}' ALEX_DEVICE_TOKEN='${linked.token}' npm run virtual-device`;
    $('gateway-pair-secret').textContent=`设备凭证仅显示一次，请勿分享：\n${command}\n\n在项目目录的另一个终端运行上述命令。随后在此批准设备声明的虚拟能力。`;
    $('gateway-pair-secret').classList.remove('hidden');
    $('gateway-pair-name').value='';lastGatewayPoll=0;await refreshGateway();
  }catch(err){$('gateway-notice').textContent=err.message;}
  finally{gatewayBusy=false;}
});
$('gateway-command-form').addEventListener('submit',async e=>{
  e.preventDefault();if(gatewayBusy)return;gatewayBusy=true;
  try{
    const deviceId=$('gateway-device').value,destination=$('gateway-action').value;
    if(!deviceId)throw new Error('请先配对一个虚拟设备');
    const requestId='ui_'+crypto.randomUUID().replaceAll('-','');
    const result=await api('/api/gateway/dispatch',{deviceId,capability:'sim.navigation.goto',params:{destination},requestId});
    $('gateway-notice').textContent=`已下发任务 ${result.job.id}`;lastGatewayPoll=0;await refreshGateway();
  }catch(err){$('gateway-notice').textContent=err.message;}
  finally{gatewayBusy=false;}
});
$('gateway-device-list').addEventListener('click',async e=>{
  const button=e.target.closest('[data-approve]');if(!button)return;
  try{
    const deviceId=button.dataset.approve;
    const response=await fetch('/api/devices');const devices=(await response.json()).devices;
    const device=devices.find(d=>d.id===deviceId);
    if(!device)throw new Error('设备不存在');
    await api('/api/devices/capabilities/approve',{deviceId,capabilities:device.declaredCapabilities||[]});
    $('gateway-notice').textContent='虚拟能力已获得家长授权';lastGatewayPoll=0;await refreshGateway();
  }catch(err){$('gateway-notice').textContent=err.message;}
});
$('gateway-tasks').addEventListener('click',async e=>{
  const button=e.target.closest('[data-cancel-job]');if(!button)return;
  try{await api('/api/gateway/cancel',{jobId:button.dataset.cancelJob});lastGatewayPoll=0;await refreshGateway();}
  catch(err){$('gateway-notice').textContent=err.message;}
});


// v0.6: parent-only, local-auth workflow console. No hardware actuation APIs.
let lastWorkflowRefresh=0,workflowBusy=false;
async function refreshWorkflows(){
  if(authorizedActor!=='parent')return;
  const now=Date.now();if(now-lastWorkflowRefresh<1200)return;lastWorkflowRefresh=now;
  try{
    const [workflowsResponse,devicesResponse]=await Promise.all([fetch('/api/workflows'),fetch('/api/devices')]);
    if(!workflowsResponse.ok||!devicesResponse.ok)throw new Error('需要家长登录');
    const workflows=(await workflowsResponse.json()).workflows;
    const devices=(await devicesResponse.json()).devices.filter(d=>d.id?.startsWith('dev-')&&!d.revoked&&['sim.navigation.goto','audio.output'].every(cap=>(d.capabilities||[]).includes(cap)));
    const select=$('workflow-device'),previous=select.value;
    select.innerHTML='<option value="">自动选择已授权设备</option>'+devices.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    if(devices.some(d=>d.id===previous))select.value=previous;
    $('workflow-list').innerHTML=workflows.slice(0,10).map(w=>{
      const steps=w.steps.map(s=>`${esc(s.name)}: ${esc(s.status)}`).join(' · ');
      return `<div class="event-row"><span class="event-time">${esc(w.status)}</span><span class="event-kind">${esc(w.recipe)}</span><span class="event-message">${esc(w.deviceId)} · ${steps}${w.reason?' · '+esc(w.reason):''}</span>${['dispatching','navigating','speaking'].includes(w.status)?`<button type="button" data-cancel-workflow="${esc(w.id)}">取消</button>`:''}</div>`;
    }).join('')||'<p class="helper">暂无工作流。请先启动一台已批准导航和音频输出能力的虚拟设备。</p>';
  }catch(err){$('workflow-notice').textContent=err.message;}
}
$('workflow-form').addEventListener('submit',async event=>{
  event.preventDefault();if(workflowBusy)return;workflowBusy=true;
  try{
    const recipe=$('workflow-recipe').value,deviceId=$('workflow-device').value||undefined;
    const requestId='wfui_'+crypto.randomUUID().replaceAll('-','');
    const result=await api('/api/workflows/start',{recipe,deviceId,requestId});
    $('workflow-notice').textContent=`工作流已创建：${result.workflow.id}，等待虚拟设备反馈。`;
    lastWorkflowRefresh=0;await refreshWorkflows();
  }catch(err){$('workflow-notice').textContent=err.message;}
  finally{workflowBusy=false;}
});
$('workflow-list').addEventListener('click',async event=>{
  const button=event.target.closest('[data-cancel-workflow]');if(!button)return;
  try{await api('/api/workflows/cancel',{workflowId:button.dataset.cancelWorkflow});lastWorkflowRefresh=0;await refreshWorkflows();}
  catch(err){$('workflow-notice').textContent=err.message;}
});


// R29 parent-visible read-only Plan / Skill / Virtual Gateway trace.
let lastExecutionTracePoll=0,selectedExecutionTrace=null;
let executionTraceRecords=[],executionTraceCursor=null,executionTraceBusy=false;
function renderExecutionTraceRows(){
  $('execution-trace-list').innerHTML=executionTraceRecords.map(record=>
    '<div class="event-row"><span class="event-time">'+esc(record.status)+'</span>'+
    '<span class="event-kind">'+esc(record.kind)+'</span><span class="event-message">'+
    esc(record.id)+' · '+esc(record.deviceId)+'</span>'+
    '<button type="button" data-execution-trace="'+esc(record.id)+'">查看步骤</button></div>'
  ).join('')||'<p class="helper">尚无可追踪的受控计划或工作流。</p>';
  $('execution-trace-more').classList.toggle('hidden',!executionTraceCursor);
  $('execution-trace-notice').textContent='已读取 '+executionTraceRecords.length+
    ' 项模拟执行记录；查询为只读，不会重新执行。';
}
async function refreshExecutionTraces(force=false){
  if(authorizedActor!=='parent'||executionTraceBusy)return;
  if(!force&&executionTraceRecords.length>25)return; // preserve paging while inspecting history
  if(!force&&Date.now()-lastExecutionTracePoll<1800)return;
  lastExecutionTracePoll=Date.now();executionTraceBusy=true;
  try{
    const response=await fetch('/api/executions?limit=25',{cache:'no-store'});
    if(!response.ok)throw new Error('执行追踪需要家长身份');
    const page=await response.json();
    executionTraceRecords=page.executions;
    executionTraceCursor=page.nextCursor;
    renderExecutionTraceRows();
    if(selectedExecutionTrace&&executionTraceRecords.some(r=>r.id===selectedExecutionTrace))
      await openExecutionTrace(selectedExecutionTrace);
    else if(!executionTraceRecords.length)$('execution-trace-detail').textContent='';
  }catch(error){$('execution-trace-notice').textContent=error.message;}
  finally{executionTraceBusy=false;}
}
async function loadMoreExecutionTraces(){
  if(authorizedActor!=='parent'||executionTraceBusy||!executionTraceCursor)return;
  executionTraceBusy=true;
  try{
    const response=await fetch('/api/executions?limit=25&cursor='+
      encodeURIComponent(executionTraceCursor),{cache:'no-store'});
    if(!response.ok)throw new Error('执行追踪分页读取失败；请刷新后重试。');
    const page=await response.json();
    const seen=new Set(executionTraceRecords.map(r=>r.id));
    for(const record of page.executions)
      if(!seen.has(record.id)){executionTraceRecords.push(record);seen.add(record.id);}
    executionTraceCursor=page.nextCursor;
    renderExecutionTraceRows();
  }catch(error){$('execution-trace-notice').textContent=error.message;}
  finally{executionTraceBusy=false;}
}
async function openExecutionTrace(id){
  if(authorizedActor!=='parent'||! /^(plan|wf)-[0-9a-f-]{36}$/.test(id))return;
  const response=await fetch('/api/executions/'+encodeURIComponent(id),{cache:'no-store'});
  if(!response.ok){$('execution-trace-notice').textContent='执行追踪不可用';return;}
  const trace=(await response.json()).trace;
  selectedExecutionTrace=trace.id;
  $('execution-trace-detail').innerHTML='<h3>执行明细：'+esc(trace.id)+'</h3>'+
    (trace.retention.gatewayHistoryMayBeTruncated?
     '<p class="helper">设备事件保留窗口已截断，不能认定旧事件完整。</p>':'')+
    trace.steps.map(step=>
      '<div class="event-row"><span class="event-time">'+esc(step.status)+'</span>'+
      '<span class="event-kind">'+esc(step.stepId)+'</span><span class="event-message">'+
      esc(step.kind)+' · '+esc(step.correlation)+
      (step.skillId?' · Skill: '+esc(step.skillId):'')+
      (step.job?' · Job: '+esc(step.job.jobId)+' ('+esc(step.job.status)+')':'')+
      (step.dispatchRequestId?' · Request: '+esc(step.dispatchRequestId):'')+
      ' · '+step.events.length+' 条设备事件</span></div>'
    ).join('');
}
$('execution-trace-refresh').addEventListener('click',()=>void refreshExecutionTraces(true));
$('execution-trace-more').addEventListener('click',()=>void loadMoreExecutionTraces());
$('execution-trace-list').addEventListener('click',e=>{
  const button=e.target.closest('[data-execution-trace]');
  if(button)void openExecutionTrace(button.dataset.executionTrace);
});
// v0.7 durable plan console. All state comes from authenticated server endpoints.
let lastPlanPoll=0,planBusy=false;
async function refreshPlans(){
  void refreshExecutionTraces();
  if(authorizedActor!=='parent')return;
  if(Date.now()-lastPlanPoll<1400)return;lastPlanPoll=Date.now();
  try{
    const [pr,er]=await Promise.all([fetch('/api/plans'),fetch('/api/plans/events?after=0')]);
    if(!pr.ok||!er.ok)throw new Error('需要家长登录');
    const ps=(await pr.json()).plans,ev=(await er.json()).events;
    $('plan-list').innerHTML=ps.slice(0,12).map(p=>{
      const steps=p.steps.map(s=>`${esc(s.id)}: ${esc(s.status)}`).join(' · ');
      return `<div class="event-row"><span class="event-time">${esc(p.status)}</span><span class="event-kind">${esc(p.templateId)}</span><span class="event-message">${esc(p.deviceId)} · ${steps}</span>${p.status==='running'?`<button type="button" data-cancel-plan="${esc(p.id)}">取消</button>`:''}</div>`;
    }).join('')||'<p class="helper">暂无计划。先配对并批准虚拟设备的 audio.output 与 sim.navigation.goto 能力。</p>';
    $('plan-events').innerHTML=ev.slice(-12).reverse().map(e=>`<div class="event-row"><span class="event-time">#${e.seq}</span><span class="event-kind">${esc(e.type)}</span><span class="event-message">${esc(e.planId)}${e.stepId?' · '+esc(e.stepId):''}</span></div>`).join('')||'<p class="helper">暂无计划事件。</p>';
  }catch(err){$('plan-notice').textContent=err.message;}
}
$('plan-form').addEventListener('submit',async e=>{
  e.preventDefault();if(planBusy)return;planBusy=true;
  try{
    const result=await api('/api/plans/start',{templateId:$('plan-template').value,requestId:'planui_'+crypto.randomUUID().replaceAll('-','')});
    $('plan-notice').textContent=`计划已创建 ${result.plan.id}，等待设备反馈。`;
    lastPlanPoll=0;await refreshPlans();
  }catch(err){$('plan-notice').textContent=err.message;}
  finally{planBusy=false;}
});
$('plan-list').addEventListener('click',async e=>{
  const button=e.target.closest('[data-cancel-plan]');if(!button)return;
  try{await api('/api/plans/cancel',{planId:button.dataset.cancelPlan});lastPlanPoll=0;await refreshPlans();}
  catch(err){$('plan-notice').textContent=err.message;}
});



// v0.8: family intent -> inert proposal -> parent approval -> guarded v0.7 plan.
let lastProposalPoll=0,proposalBusy=false;
const proposalNames={'learn.at.desk':'去书桌练习英语','story.at.corner':'去故事角讲故事','story.here':'原地讲故事'};
async function refreshProposals(){
  if(authorizedActor!=='parent')return;
  if(Date.now()-lastProposalPoll<1200)return;lastProposalPoll=Date.now();
  try{
    const response=await fetch('/api/proposals',{cache:'no-store'});
    if(!response.ok)throw new Error('需家长登录才能查看建议队列');
    const result=await response.json(),list=result.proposals;
    $('proposal-list').innerHTML=list.slice(0,15).map(p=>`<div class="event-row">
      <span class="event-time">${esc(p.status)}</span>
      <span class="event-kind">${esc(proposalNames[p.templateId]||p.templateId)}</span>
      <span class="event-message">${esc(p.actor)} · ${esc(p.deviceId||'自动选择')} ${p.planId?'· '+esc(p.planId):''}</span>
      ${p.status==='pending'?`<button type="button" data-proposal-approve="${esc(p.id)}">家长批准</button><button type="button" data-proposal-reject="${esc(p.id)}">拒绝</button>`:''}
      <button type="button" data-proposal-timeline="${esc(p.id)}">事件</button>
    </div>`).join('')||'<p class="helper">暂无待审核建议。</p>';
    $('proposal-notice').textContent=`建议分类器：${result.provider} · ${list.length} 条记录。请检查任务目标、权限与设备能力后再批准。`;
  }catch(err){$('proposal-notice').textContent=err.message;}
}
$('proposal-form').addEventListener('submit',async event=>{
  event.preventDefault();if(proposalBusy)return;proposalBusy=true;
  try{
    const result=await api('/api/proposals/create',{text:$('proposal-text').value.trim(),requestId:'pui_'+crypto.randomUUID().replaceAll('-','')});
    $('proposal-notice').textContent=result.ok?'计划建议已生成，尚未执行。':'无法生成：'+(result.message||'不支持的意图');
    lastProposalPoll=0;await refreshProposals();
  }catch(err){$('proposal-notice').textContent=err.message;}
  finally{proposalBusy=false;}
});
$('proposal-list').addEventListener('click',async event=>{
  const a=event.target.closest('[data-proposal-approve]'),r=event.target.closest('[data-proposal-reject]'),t=event.target.closest('[data-proposal-timeline]');
  if(!a&&!r&&!t)return;
  try{
    if(t){
      const response=await fetch('/api/proposals/timeline/'+encodeURIComponent(t.dataset.proposalTimeline));
      if(!response.ok)throw new Error('无法读取计划事件');
      const data=await response.json();
      $('proposal-timeline').innerHTML=data.events.map(e=>`<div class="event-row"><span class="event-time">#${esc(e.seq)}</span><span class="event-kind">${esc(e.type)}</span><span class="event-message">${esc(e.source)} · ${esc(e.planId||e.proposalId)}</span></div>`).join('');
      return;
    }
    if(proposalBusy)return;proposalBusy=true;
    const result=await api(a?'/api/proposals/approve':'/api/proposals/reject',{proposalId:a?a.dataset.proposalApprove:r.dataset.proposalReject});
    $('proposal-notice').textContent=result.ok?(a?'计划已通过审核并进入执行器':'计划已拒绝'):'操作未执行：'+(result.message||'失败');
    lastProposalPoll=0;await refreshProposals();
  }catch(err){$('proposal-notice').textContent=err.message;}
  finally{proposalBusy=false;}
});


// Family and privacy controls. Private writes require server-validated parent session.
let lastFamilyPoll=0,lastAuditPoll=0,familyBusy=false;
async function refreshProviderBilling(force=false){
 if(authorizedActor!=='parent')return;
 if(!force&&Date.now()-lastProviderBillingPoll<10000)return;
 lastProviderBillingPoll=Date.now();
 try{
  const query=new URLSearchParams();
  const from=$('provider-billing-from').value,to=$('provider-billing-to').value;
  if(!!from!==!!to)throw new Error('请选择完整的开始日期和结束日期');
  if(from){
   const fromDate=new Date(from+'T00:00:00.000Z');
   const toDate=new Date(to+'T00:00:00.000Z');
   if(!Number.isFinite(fromDate.getTime())||!Number.isFinite(toDate.getTime())
    ||toDate<fromDate)throw new Error('账单筛选日期范围无效');
   toDate.setUTCDate(toDate.getUTCDate()+1);
   query.set('from',fromDate.toISOString());query.set('to',toDate.toISOString());
  }
  const provider=$('provider-billing-provider').value.trim();
  if(provider)query.set('provider',provider);
  const reconciliationUrl='/api/audio/provider-billing/reconciliation'+
   (query.size?'?'+query.toString():'');
  const responses=await Promise.all([
   fetch('/api/audio/provider-usage',{cache:'no-store'}),
   fetch('/api/audio/provider-billing/statements',{cache:'no-store'}),
   fetch(reconciliationUrl,{cache:'no-store'})
  ]);
  if(responses.some(response=>!response.ok))
   throw new Error('无法读取供应商用量或账单；请确认本地家长登录及服务端配置。');
  const usageData=await responses[0].json();
  const statementData=await responses[1].json();
  const reconciliationData=await responses[2].json();
  const usage=usageData.usage;
  $('provider-billing-status').textContent=
   '供应商用量账本：'+(usageData.configured?'已启用':'未配置')+
   '；账单存储：'+(statementData.configured?'已启用':'未配置')+
   '；自动对账：'+(reconciliationData.configured?'可用':'等待两套账本配置');
  $('provider-billing-summary').innerHTML=usage?[
   ['上游请求',usage.requests],['已完成',usage.completed],
   ['失败／取消',usage.failed+' / '+usage.cancelled],
   ['供应商返回 PCM',usage.responseBytes.toLocaleString()+' bytes'],
   ['PCM 采样数',usage.responseSamples.toLocaleString()],
   ['未完成请求',usage.inflight]
  ].map(([label,value])=>'<div class="provider-usage-tile"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong></div>').join('')
   :'<p class="helper">尚未启用上游供应商用量账本，配置 ALEX_SPEECH_PROVIDER_USAGE_FILE 后可记录 TTS 请求。</p>';
  const summary=reconciliationData.summary;
  $('provider-billing-cost-summary').innerHTML=summary?
   '<h3>按币种汇总（不换汇）</h3>'+
   (summary.currencyTotals??[]).map(total=>'<div class="provider-usage-tile"><small>'+
    esc(total.currency)+' · '+total.statementIds.length+' 张账单</small><strong>'+
    esc(total.amountMinor)+' 最小货币单位</strong></div>').join('')+
   '<h3>供应商／模型／计费单位</h3>'+
   (summary.groups??[]).map(group=>'<div class="provider-billing-line"><span>'+
    esc(group.provider)+' · '+esc(group.model)+' · '+esc(group.metric)+
    '</span><strong>'+esc(group.currency)+' '+esc(group.amountMinor)+' 最小单位</strong><small>'+
    '账单用量：'+esc(group.billedQuantity)+' · 本地用量：'+
    (group.localQuantity===null?'未核对':esc(group.localQuantity))+
    ' · 差值：'+(group.variance===null?'—':esc(group.variance))+
    ' · '+(group.status==='comparable'?'可比':'未核对')+'</small></div>').join('')
   :'<p class="helper">当前未启用自动对账。</p>';
  $('provider-billing-reports').innerHTML=(reconciliationData.reports??[]).map(report=>{
   const items=report.items.map(item=>'<div class="provider-billing-line"><span>'+
    esc(item.model)+' · '+esc(item.metric)+'</span><strong>'+
    (item.status==='comparable'?'可比':'未核对')+'</strong><small>供应商：'+
    esc(item.quantity)+' · 本地：'+(item.localQuantity===null?'—':esc(item.localQuantity))+
    ' · 差值：'+(item.variance===null?'—':esc(item.variance))+' · 金额：'+
    esc(item.amountMinor)+' '+esc(report.currency)+' 最小单位</small>'+
    (item.reason?'<small>'+esc(item.reason)+'</small>':'')+'</div>').join('');
   return '<div class="provider-billing-report"><strong>'+esc(report.provider)+' · '+
    esc(report.statementId)+'</strong><small>'+esc(report.periodStart)+' 至 '+
    esc(report.periodEnd)+'</small>'+items+'<small>'+esc(report.note)+'</small></div>';
  }).join('')||'<p class="helper">暂无可对账账单。导入供应商官方用量数据后将在这里显示。</p>';
  $('provider-billing-statements').innerHTML=(statementData.statements??[]).map(statement=>
   '<div class="event-row"><span class="event-kind">'+esc(statement.currency)+'</span>'+
   '<span class="event-message">'+esc(statement.provider)+' · '+esc(statement.statementId)+
   ' · '+statement.items.length+' 项 · '+esc(statement.periodStart)+' — '+
   esc(statement.periodEnd)+'</span><small>'+(statement.provenance?
    '来源：'+esc(statement.provenance.source)+' · 导入：'+esc(statement.provenance.importedAt)+
    ' · SHA-256：'+esc(statement.provenance.sourceDigest.slice(0,12))+'…':'旧账单，无来源摘要')+
   '</small></div>'
  ).join('')||'<p class="helper">尚未导入账单。</p>';
 }catch(error){
  $('provider-billing-status').textContent=error.message;
 }
}
let skillGovernanceBusy=false;
async function refreshSkillGovernance(){
 if(authorizedActor!=='parent'||skillGovernanceBusy)return;
 try{
  const response=await fetch('/api/skills/governance',{cache:'no-store'});
  if(!response.ok)throw Error('技能管理需要本地家长授权');
  const skills=(await response.json()).skills;
  $('skill-governance-list').innerHTML=skills.map(skill=>
   '<div class="event-row"><span class="event-kind">'+esc(skill.enabled?'已启用':'已停用')+'</span>'+
   '<span class="event-message"><strong>'+esc(skill.name)+'</strong> · '+
   esc(skill.id)+' @ '+esc(skill.version)+
   '<small>角色：'+esc(skill.allowedActors.join(', '))+' · 权限：'+
   esc(skill.capabilities.join(', ')||'无')+' · 仅内置可信代码</small></span>'+
   '<button type="button" data-skill-toggle="'+esc(skill.id)+'" data-skill-version="'+
   esc(skill.version)+'" data-skill-enabled="'+esc(skill.enabled?'0':'1')+'">'+
   (skill.enabled?'停用':'启用')+'</button></div>'
  ).join('');
  $('skill-governance-notice').textContent='只管理内置可信技能的启用状态，不支持安装可执行代码。';
 }catch(error){$('skill-governance-notice').textContent=error.message;}
}
$('skill-governance-refresh').addEventListener('click',()=>void refreshSkillGovernance());
$('skill-governance-list').addEventListener('click',async event=>{
 const button=event.target.closest('[data-skill-toggle]');
 if(!button||authorizedActor!=='parent'||skillGovernanceBusy)return;
 skillGovernanceBusy=true;
 try{
  const id=button.dataset.skillToggle,expectedVersion=button.dataset.skillVersion;
  const enabled=button.dataset.skillEnabled==='1';
  await api('/api/skills/governance',{id,expectedVersion,enabled});
  notify(enabled?'已启用内置技能：'+id:'已停用内置技能：'+id);
 }catch(error){notify(error.message,true);}
 finally{skillGovernanceBusy=false;await refreshSkillGovernance();}
});
// R33: parent-managed declarative packages. Not executable Skill plugins.
let skillPackagesBusy=false;
// R34: trust UI handles public keys and offline signatures only; never private keys.
let skillTrustBusy=false;
async function refreshSkillTrust(){
 if(authorizedActor!=='parent'||skillTrustBusy)return;
 try{
  const response=await fetch('/api/skills/trust',{cache:'no-store'});
  if(!response.ok)throw Error('签名证明管理需要本地家长授权');
  const state=await response.json();
  $('skill-trust-publishers').innerHTML=state.publishers.map(p=>
   '<div class="event-row"><span class="event-kind">'+esc(p.revoked?'已撤销':'可信')+'</span>'+
   '<span class="event-message"><strong>'+esc(p.id)+'</strong> · SHA256:'+esc(p.fingerprint.slice(0,16))+
   '…</span>'+(p.revoked?'':'<button type="button" data-revoke-publisher="'+esc(p.id)+'">撤销信任</button>')+'</div>'
  ).join('')||'<p class="helper">暂无可信发布者。</p>';
  $('skill-trust-events').innerHTML=state.events.slice(-30).reverse().map(e=>
   '<div class="event-row"><span class="event-kind">'+esc(e.action)+'</span>'+
   '<span class="event-message">'+esc(e.target)+' · '+esc(e.at)+
   '<small>链摘要 '+esc(e.hash.slice(0,16))+'…</small></span></div>'
  ).join('')||'<p class="helper">暂无信任变更事件。</p>';
  $('skill-trust-notice').textContent='发布者 '+state.publishers.length+
   ' 个；已验证版本 '+state.attestations.length+
   ' 个。签名证明不等于运行隔离或执行授权。';
 }catch(error){$('skill-trust-notice').textContent=error.message;}
}
$('skill-publisher-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||skillTrustBusy)return;
 skillTrustBusy=true;
 try{
  await api('/api/skills/trust',{action:'enroll',publisherId:$('skill-publisher-id').value.trim(),
   publicKeyPem:$('skill-publisher-key').value});
  $('skill-publisher-key').value='';
  notify('已登记发布者的公开密钥；私钥始终保留在本地签名端');
 }catch(error){notify(error.message,true);}
 finally{skillTrustBusy=false;await refreshSkillTrust();}
});
$('skill-attestation-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||skillTrustBusy)return;
 let doc;
 try{doc=JSON.parse($('skill-attestation-json').value);}
 catch{notify('签名证明必须是有效 JSON',true);return;}
 skillTrustBusy=true;
 try{
  await api('/api/skills/trust',{action:'attest',...doc});
  $('skill-attestation-json').value='';
  notify('包内容 SHA-256 与发布者签名均已校验');
 }catch(error){notify(error.message,true);}
 finally{skillTrustBusy=false;await refreshSkillTrust();await refreshSkillPackages();}
});
$('skill-trust-publishers').addEventListener('click',async event=>{
 const button=event.target.closest('[data-revoke-publisher]');
 if(!button||authorizedActor!=='parent'||skillTrustBusy)return;
 const publisherId=button.dataset.revokePublisher;
 if(!window.confirm('撤销 '+publisherId+' 的发布者信任？未来审批与安装将被阻止。'))return;
 skillTrustBusy=true;
 try{
  await api('/api/skills/trust',{action:'revoke',publisherId});
  notify('发布者已撤销：'+publisherId);
 }catch(error){notify(error.message,true);}
 finally{skillTrustBusy=false;await refreshSkillTrust();}
});
// R36: read-only recovery readiness, never silently repairs installed state.
// R42 发布门槛只读核对：绝不把未执行的真实使用验收显示为通过。
async function refreshReleaseReadiness(){
 if(authorizedActor!=='parent')return;
 const status=$('release-readiness-status'),checks=$('release-readiness-checks');
 const matrixStatus=$('release-readiness-matrix-status');
 const matrixList=$('release-readiness-matrix');
 try{
  const response=await fetch('/api/release/readiness',{cache:'no-store'});
  if(!response.ok)throw Error('需要家长登录才能核对上线条件');
  const {report,matrix}=await response.json();
  const state=report.status==='blocked'?'当前禁止发布：'+report.blockers.length+' 项阻断':
   report.status==='manual-validation-required'?'静态检查无阻断，但还有 '+report.manual.length+' 项需人工实测':
   '检查项已齐全，但尚未取得正式上线批准';
  status.textContent=state+'。此报告不能代替实际内测和产品验收。';
  checks.innerHTML=report.checks.map(item=>
   '<div class="event-row"><span class="event-kind">'+
    esc(item.status==='pass'?'静态通过':item.status==='blocked'?'阻断':'待实测')+'</span>'+
    '<span class="event-message"><strong>'+esc(item.id)+'</strong>'+
    '<small>'+esc(item.detail)+'</small></span></div>').join('');

  const domainNames={
   staticConfiguration:'静态配置',ci:'当前 CI',browserJourney:'真实 Chromium',
   voiceProvider:'真实 Voice Provider',rosSimulation:'ROS/Gazebo 仿真',
   realAcousticIo:'真实麦克风/扬声器',realChildJourney:'真实儿童旅程',
   recoveryDrill:'恢复演练',physicalSafety:'实体安全'
  };
  const statusNames={
   pass:'通过',blocked:'阻断','evidence-required':'缺证据',
   'manual-required':'需人工'
  };
  matrixStatus.textContent=matrix.status==='blocked'
   ?'证据矩阵存在阻断项：'+matrix.blockers.length+' 项'
   :matrix.status==='evidence-required'
    ?'静态检查之外仍缺 '+matrix.evidenceRequired.length+' 类运行或 CI 证据'
    :'自动证据已齐，但仍需人工发布复核';
  matrixList.innerHTML=Object.entries(matrix.domains).map(([id,item])=>
   '<div class="event-row"><span class="event-kind">'+esc(statusNames[item.status]??item.status)+'</span>'+
   '<span class="event-message"><strong>'+esc(domainNames[id]??id)+'</strong>'+
   '<small>'+esc(item.detail)+'</small></span></div>').join('');
  const robot=matrix.targets.robotCandidate;
  $('release-readiness-robot-status').textContent='机器人候选：'+
   (robot.status==='blocked'?'存在阻断':
    robot.status==='evidence-required'?'仍缺真实运行证据':'等待最终人工安全复核')+
   '；实体设备安全认证不能由 CI、Gazebo 或静态检查证明。';
 }catch(error){
  status.textContent=error.message;
  checks.textContent='';
  matrixStatus.textContent='证据矩阵读取失败';
  matrixList.textContent='';
 }
}
let releaseCandidateState=null;
function updateReleaseCandidateButtons(){
 const approve=$('release-candidate-approve'),reject=$('release-candidate-reject');
 const candidate=releaseCandidateState?.candidate;
 if(!candidate){approve.disabled=true;reject.disabled=true;return;}
 const approved=releaseCandidateState.releaseApproved===true;
 const boxes=[...$('release-candidate-checks').querySelectorAll('input[data-release-check]')];
 const allChecked=boxes.length===candidate.requiredHumanChecks.length&&
  boxes.every(box=>box.checked);
 approve.disabled=approved||!allChecked;
 reject.disabled=false;
}
async function refreshReleaseCandidate(){
 if(authorizedActor!=='parent')return;
 const status=$('release-candidate-status'),meta=$('release-candidate-meta');
 const checks=$('release-candidate-checks');
 try{
  const response=await fetch('/api/release/candidate',{cache:'no-store'});
  if(!response.ok)throw Error('需要家长登录才能读取软件候选');
  const state=await response.json();
  releaseCandidateState=state;
  if(!state.candidate){
   status.textContent=state.status==='candidate-missing'
    ?'已配置候选路径，但尚未找到候选文件。'
    :'尚未配置发布候选；先在本机生成并配置候选文件。';
   meta.textContent='浏览器不能上传候选文件。';
   checks.replaceChildren();updateReleaseCandidateButtons();return;
  }
  const candidate=state.candidate;
  status.textContent=state.releaseApproved
   ?'当前软件候选已由家长明确批准；此状态仍不会自动部署。'
   :state.status==='rejected'
    ?'当前软件候选已被拒绝；如需重新批准，必须重新确认全部人工检查项。'
    :'当前软件候选等待家长人工复核。';
  meta.textContent='Commit '+candidate.commitSha.slice(0,12)+'… · Candidate '+
   candidate.candidateId+' · Digest '+candidate.candidateDigestSha256.slice(0,16)+'…';
  checks.innerHTML=candidate.requiredHumanChecks.map(check=>
   '<label class="event-row"><input type="checkbox" data-release-check="'+esc(check)+'" '+
    (state.releaseApproved?'checked disabled':'')+'>'+
    '<span class="event-message"><strong>'+esc(check)+'</strong>'+
    '<small>请在真实环境完成并确认该人工验收项；勾选不是自动测试结果。</small></span></label>'
  ).join('');
  updateReleaseCandidateButtons();
 }catch(error){
  releaseCandidateState=null;status.textContent=error.message;meta.textContent='';
  checks.replaceChildren();updateReleaseCandidateButtons();
 }
}
async function decideReleaseCandidate(action){
 if(authorizedActor!=='parent'||!releaseCandidateState?.candidate)return;
 const candidate=releaseCandidateState.candidate;
 const acknowledgements=action==='approved'
  ?[...$('release-candidate-checks').querySelectorAll('input[data-release-check]:checked')]
    .map(box=>box.dataset.releaseCheck)
  :[];
 if(action==='approved'&&acknowledgements.length!==candidate.requiredHumanChecks.length)return;
 const prompt=action==='approved'
  ?'确认已真实完成列出的人工验收，并批准当前软件候选？此操作只记录审批，不会部署。'
  :'确认拒绝当前软件候选？此操作不会删除候选文件。';
 if(!window.confirm(prompt))return;
 $('release-candidate-approve').disabled=true;
 $('release-candidate-reject').disabled=true;
 try{
  const requestId='release_'+globalThis.crypto.randomUUID().replaceAll('-','');
  await api('/api/release/candidate/decision',{
   action,candidateId:candidate.candidateId,
   candidateDigestSha256:candidate.candidateDigestSha256,
   acknowledgements,requestId
  });
  notify(action==='approved'?'已记录当前软件候选的家长批准；未执行部署。':'已记录当前软件候选拒绝。');
 }catch(error){notify(error.message,true);}
 await refreshReleaseCandidate();
}
$('release-candidate-checks').addEventListener('change',updateReleaseCandidateButtons);
$('release-candidate-approve').addEventListener('click',()=>void decideReleaseCandidate('approved'));
$('release-candidate-reject').addEventListener('click',()=>void decideReleaseCandidate('rejected'));
$('release-readiness-refresh').addEventListener('click',()=>void Promise.all([
 refreshReleaseReadiness(),refreshReleaseCandidate()
]));
async function refreshSkillReconciliation(){
 if(authorizedActor!=='parent')return;
 try{
  const response=await fetch('/api/skills/reconciliation',{cache:'no-store'});
  if(!response.ok)throw Error('需家长授权进行一致性检查');
  const health=await response.json();
  $('skill-reconciliation-status').textContent=(health.status==='consistent'?
   '已核对：未发现已建模的不一致':'发现 '+health.findings.length+' 项待处理问题')+
   ' · 注册版本 '+health.checked.packages+' · 已安装元数据 '+health.checked.installed+
   ' · 运行时引用 '+health.checked.runtimeReferences+
   '。仅只读检查，不代表事务恢复或执行成功。';
  $('skill-reconciliation-findings').innerHTML=health.findings.map(f=>
   '<div class="event-row"><span class="event-kind">'+esc(f.kind)+'</span>'+
   '<span class="event-message">'+esc(f.id??'依赖图')+
   ' · '+esc(f.version??'无固定版本')+'</span></div>'
  ).join('')||'<p class="helper">本次检查没有发现异常。</p>';
 }catch(error){$('skill-reconciliation-status').textContent=error.message;}
}
$('skill-reconciliation-refresh').addEventListener('click',()=>void refreshSkillReconciliation());
// R37 durable metadata apply; only an explicit parent action supplies the operation ID.
async function refreshSkillTransactions(){
 if(authorizedActor!=='parent')return;
 try{
  const response=await fetch('/api/skills/transactions',{cache:'no-store'});
  if(!response.ok)throw Error('需家长身份读取事务恢复记录');
  const state=await response.json();
  const pending=state.records.filter(r=>r.phase==='prepared');
  $('skill-transaction-notice').textContent='事务总数 '+state.records.length+
   ' · 待恢复 '+pending.length+' · 剩余容量 '+state.readiness.remaining+
   ' / '+state.readiness.capacity+'。仅涉及技能包元数据，不代表第三方执行成功。';
  $('skill-transaction-list').innerHTML=state.records.slice(-25).reverse().map(r=>
   '<div class="event-row"><span class="event-kind">'+esc(r.phase)+'</span>'+
   '<span class="event-message"><strong>'+esc(r.id)+' @ '+esc(r.version)+'</strong>'+
   '<small>操作ID '+esc(r.operationId)+' · 发布者 '+esc(r.publisherId)+
   ' · Manifest '+esc(r.manifestSha256.slice(0,16))+'…</small></span>'+ 
   (r.phase==='prepared'?'<button type="button" data-abandon-transaction="'+esc(r.operationId)+'">安全放弃（未生效）</button>':'')+'</div>'
  ).join('')||'<p class="helper">暂无持久化元数据事务。</p>';
 }catch(error){$('skill-transaction-notice').textContent=error.message;}
}
$('skill-transaction-recover').addEventListener('click',async()=>{
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 if(!window.confirm('核对并尝试恢复已由家长确认的未完成元数据事务？不会重放设备命令。'))return;
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'recover'});
  notify('已检查恢复记录：'+result.reports.length+' 项；仍待处理 '+result.pending+' 项');
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillTransactions();await refreshSkillPackages();}
});
$('skill-transaction-list').addEventListener('click',async event=>{
 const button=event.target.closest('[data-abandon-transaction]');
 if(!button||authorizedActor!=='parent'||skillPackagesBusy)return;
 const operationId=button.dataset.abandonTransaction;
 if(!window.confirm('仅当此事务尚未产生审批或安装效果时才可放弃；有部分效果的事务必须恢复或人工检查。确认申请安全放弃 '+operationId+'？'))return;
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'abandon',operationId});
  notify('事务状态：'+result.status);
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillTransactions();}
});
// R39: advisory plan is explicitly bound to its full installed-pin snapshot.
async function refreshSkillBatchWAL(){
 if(authorizedActor!=='parent')return;
 try{
  const response=await fetch('/api/skills/batch-transactions',{cache:'no-store'});
  if(!response.ok)throw Error('家长授权后才可查看批量事务');
  const state=await response.json();
  $('skill-batch-wal-status').textContent='批量事务 '+state.records.length+
   ' · 待处理 '+state.readiness.pending.length+' · 剩余容量 '+state.readiness.remaining+
   ' / '+state.readiness.capacity+'。仅元数据，不代表设备或 Skill 已执行。';
  $('skill-batch-wal-list').innerHTML=state.records.slice(-25).reverse().map(r=>
   '<div class="event-row"><span class="event-kind">'+esc(r.phase)+'</span>'+
   '<span class="event-message">'+esc(r.operationId)+
   '<small>目标 '+esc(r.targets.map(x=>x.id+'@'+x.version).join(', '))+
   ' · 审计检查点 '+esc(r.baseline.historyHash.slice(0,12))+'…</small></span>'+
   (r.phase==='prepared'?'<button type="button" data-batch-abandon="'+esc(r.operationId)+'">安全放弃（未提交）</button>':'')+
   '</div>').join('')||'<p class="helper">无批量 WAL 历史。</p>';
 }catch(error){$('skill-batch-wal-status').textContent=error.message;}
}
$('skill-batch-wal-recover').addEventListener('click',async()=>{
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 if(!window.confirm('重试已由家长确认的批量元数据请求？有冲突时会停止，不会执行设备命令。'))return;
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'batch-recover'});
  notify('批量恢复核对 '+result.reports.length+' 项；仍待处理 '+result.pending+' 项');
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillBatchWAL();await refreshSkillPackages();}
});
$('skill-batch-wal-list').addEventListener('click',async event=>{
 const button=event.target.closest('[data-batch-abandon]');
 if(!button||authorizedActor!=='parent'||skillPackagesBusy)return;
 const operationId=button.dataset.batchAbandon;
 if(!window.confirm('仅注册表完全未变更时可安全放弃操作 '+operationId+'，确认？'))return;
 skillPackagesBusy=true;
 try{
  await api('/api/skills/packages',{action:'batch-abandon',operationId});
  notify('已放弃尚未生效的批量意图');
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillBatchWAL();}
});
let atomicSkillBatchPlan=null;
$('skill-atomic-batch-preview').addEventListener('click',async()=>{
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 let targets;
 try{targets=JSON.parse($('skill-upgrade-targets').value);}
 catch{notify('目标版本必须是 JSON 数组',true);return;}
 atomicSkillBatchPlan=null;
 $('skill-atomic-batch-commit').disabled=true;
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'atomic-plan',targets});
  const plan=result.plan;
  $('skill-atomic-batch-status').textContent=plan.ready?
   '原子注册表版本变更可行，仍须家长明确确认。':'原子注册表版本变更被阻断；未修改任何数据。';
  $('skill-atomic-batch-results').innerHTML=(plan.ready?plan.changes.map(change=>
   '<div class="event-row"><span class="event-kind">变更</span>'+
   '<span class="event-message">'+esc(change.id)+' · '+esc(change.from??'未安装')+
   ' → '+esc(change.to)+'</span></div>'):plan.blockers.map(blocker=>
   '<div class="event-row"><span class="event-kind">阻断</span>'+
   '<span class="event-message">'+esc(blocker.id)+' · '+esc(blocker.reason)+'</span></div>'
  )).join('')||'<p class="helper">当前目标没有版本变化。</p>';
  if(plan.ready&&plan.changes.length){
   atomicSkillBatchPlan={targets:plan.changes.map(change=>({id:change.id,version:change.to})),
    expectedPins:plan.currentPins};
   $('skill-atomic-batch-commit').disabled=false;
  }
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;}
});
$('skill-atomic-batch-commit').addEventListener('click',async()=>{
 if(authorizedActor!=='parent'||skillPackagesBusy||!atomicSkillBatchPlan)return;
 const plan=atomicSkillBatchPlan;
 if(!window.confirm('确认同时修改 '+plan.targets.length+
  ' 个 Skill 的注册表固定版本？仅原子写入元数据，不执行第三方代码或设备命令。'))return;
 atomicSkillBatchPlan=null;
 $('skill-atomic-batch-commit').disabled=true;
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'atomic-batch',
   ...plan,operationId:'parent-batch-'+crypto.randomUUID()});
  notify('已原子更新 '+result.changes.length+' 个 Skill 元数据版本');
  $('skill-atomic-batch-status').textContent='注册表快照已提交；独立信任与设备状态未修改。';
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillPackages();await refreshSkillTransactions();
  await refreshSkillBatchWAL();}
});
$('skill-upgrade-plan-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 let targets;
 try{targets=JSON.parse($('skill-upgrade-targets').value);}
 catch{notify('目标版本必须是 JSON 数组',true);return;}
 skillPackagesBusy=true;
 try{
  const result=await api('/api/skills/packages',{action:'upgrade-plan',targets});
  const plan=result.plan;
  $('skill-upgrade-plan-status').textContent=plan.ready?
   '依赖顺序可行；仅为只读规划，尚未执行任何操作。':
   '规划被阻断：'+plan.blockers.length+' 项；不会执行部分升级。';
  $('skill-upgrade-plan-results').innerHTML=(plan.ready?plan.steps.map((step,i)=>
   '<div class="event-row"><span class="event-kind">'+esc(String(i+1))+'</span>'+
   '<span class="event-message">'+esc(step.id)+' @ '+esc(step.version)+
   '<small>旧版本 '+esc(step.expectedCurrentVersion??'未安装')+'</small></span></div>'
  ):plan.blockers.map(b=>
   '<div class="event-row"><span class="event-kind">阻断</span>'+
   '<span class="event-message">'+esc(b.id)+' · '+esc(b.reason)+'</span></div>'
  )).join('')||'<p class="helper">无需版本变更。</p>';
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;}
});
async function refreshSkillPackages(){
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 try{
  const [packagesResponse,usageResponse]=await Promise.all([
   fetch('/api/skills/packages',{cache:'no-store'}),
   fetch('/api/skills/usage',{cache:'no-store'})
  ]);
  if(!packagesResponse.ok||!usageResponse.ok)throw Error('需要家长授权查看技能包与引用审计');
  const registry=await packagesResponse.json(),usage=await usageResponse.json();
  const installed=new Map(registry.installed.map(i=>[i.id,i.version]));
  const references=new Map();
  for(const row of [...usage.runtime,...usage.explicit])
   references.set(row.skillId,(references.get(row.skillId)||0)+1);
  $('skill-packages-list').innerHTML=registry.packages.map(item=>{
   const m=item.manifest,version=installed.get(m.id),installedHere=version===m.version;
   const controls=item.status==='pending'
    ?'<button type="button" data-package-action="approve" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">批准</button>'+
     '<button type="button" data-package-action="revoke" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">拒绝</button>'
    :item.status==='approved'
     ?(installedHere
       ?'<button type="button" data-package-action="uninstall" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">卸载元数据</button>'
       :'<button type="button" data-package-action="install" data-package-current="'+esc(version??'')+'" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">安装元数据</button>')+
      '<button type="button" data-package-action="revoke" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">撤销审核</button>'
     :'';
   const inspect='<button type="button" data-package-action="preview" data-package-current="'+esc(version??'')+
     '" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">影响预览</button>';
   const apply=!installedHere&&['pending','approved'].includes(item.status)
     ?'<button type="button" data-package-action="apply" data-package-current="'+esc(version??'')+
       '" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">审批并安装（事务）</button>':'';
   const rollback=version&&version!==m.version&&item.status==='approved'
     ?'<button type="button" data-package-action="rollback" data-package-current="'+esc(version)+
       '" data-package-id="'+esc(m.id)+'" data-package-version="'+esc(m.version)+'">回滚元数据</button>':'';
   return '<div class="event-row"><span class="event-kind">'+esc(item.status)+'</span>'+
    '<span class="event-message"><strong>'+esc(m.name)+'</strong> · '+esc(m.id)+' @ '+esc(m.version)+
    '<small>权限：'+esc(m.permissions.join(', ')||'无')+' · 角色：'+
    esc(m.allowedActors.join(', '))+' · 依赖：'+esc(m.dependencies.map(x=>x.id+'@'+x.version).join(', ')||'无')+
    ' · '+(installedHere?'已安装元数据':'未安装')+' · 关联项 '+(references.get(m.id)||0)+'</small></span>'+inspect+controls+rollback+apply+'</div>';
  }).join('')||'<p class="helper">尚无提交的技能包。</p>';
  const renderReference=row=>'<div class="event-row"><span class="event-kind">'+esc(row.kind)+'</span>'+
    '<span class="event-message">'+esc(row.skillId)+' @ '+esc(row.version??'未指定')+
    '<small>'+esc(row.resourceId)+' · '+esc(row.source)+' · '+
    esc(row.status??'无运行状态')+' · '+esc(row.provenance)+'</small></span></div>';
  $('skill-usage-list').innerHTML=[...usage.runtime,...usage.explicit].map(renderReference).join('')||
   '<p class="helper">暂无引用。</p>';
  $('skill-usage-notice').textContent='运行关系 '+usage.runtime.length+
   ' 项；家长手工登记 '+usage.explicit.length+' 项。模板声明或任务引用不代表实际执行。';
  $('skill-packages-notice').textContent='共 '+registry.packages.length+
   ' 个版本；'+registry.installed.length+' 个元数据安装。不会加载第三方代码。';
 }catch(error){$('skill-packages-notice').textContent=error.message;}
}
$('skill-packages-refresh').addEventListener('click',()=>void refreshSkillPackages());
$('skill-package-submit-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||skillPackagesBusy)return;
 let manifest;
 try{manifest=JSON.parse($('skill-package-manifest').value);}
 catch{notify('Manifest 必须是有效 JSON',true);return;}
 skillPackagesBusy=true;
 try{
  await api('/api/skills/packages',{action:'submit',manifest});
  $('skill-package-manifest').value='';
  notify('已提交技能包元数据，等待家长单独审批');
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillPackages();}
});
$('skill-packages-list').addEventListener('click',async event=>{
 const button=event.target.closest('[data-package-action]');
 if(!button||authorizedActor!=='parent'||skillPackagesBusy)return;
 const action=button.dataset.packageAction,id=button.dataset.packageId,version=button.dataset.packageVersion;
 if(!['approve','revoke','install','uninstall','preview','rollback','apply'].includes(action))return;
 if(action==='preview'){
  try{
   const res=await api('/api/skills/packages',{action:'preview',id,version,
    expectedCurrentVersion:button.dataset.packageCurrent||null});
   const p=res.preview;
   $('skill-package-impact').innerHTML='<div class="event-row"><span class="event-kind">'+esc(p.change)+'</span>'+
    '<span class="event-message"><strong>'+esc(id)+' @ '+esc(version)+'</strong>'+
    '<small>现版本 '+esc(p.currentVersion??'未安装')+' · 新增权限 '+esc(p.addedPermissions.join(', ')||'无')+
    ' · 移除权限 '+esc(p.removedPermissions.join(', ')||'无')+
    ' · 新增角色 '+esc(p.addedActors.join(', ')||'无')+
    ' · 移除角色 '+esc(p.removedActors.join(', ')||'无')+
    ' · 缺失依赖 '+esc(p.missingDependencies.map(x=>x.id+'@'+x.version).join(', ')||'无')+
    ' · 现有引用 '+esc(p.impactedReferences.length)+
    ' · 依赖者 '+esc(p.dependentPins.length)+
    ' · 阻断原因 '+esc(p.blockers.join(', ')||'无')+'</small></span></div>';
   notify(p.blocked?'发现安装约束，请先处理冲突':'已计算版本变更影响，未执行任何安装');
  }catch(error){notify(error.message,true);}
  return;
 }
 if(action==='apply'&&!window.confirm('家长确认审批并安装 '+id+' @ '+version+
  ' 的元数据？需要已验证发布者签名；该操作不授权第三方代码运行。'))return;
 if(action==='rollback'&&!window.confirm('确认显式回滚 '+id+' 从 '+button.dataset.packageCurrent+' 到 '+version+'？仅更新元数据。'))return;
 if((action==='revoke'||action==='uninstall')&&!window.confirm('确认修改 '+id+' @ '+version+' 的安装/审批状态？'))return;
 skillPackagesBusy=true;
 try{
  let payload={action,id,version};
  if(action==='approve'||action==='revoke')payload={action:'review',id,version,decision:action};
  if(action==='install')payload.expectedCurrentVersion=button.dataset.packageCurrent||null;
  if(action==='uninstall')payload={action,id,expectedVersion:version};
  if(action==='rollback')payload={action,id,version,expectedCurrentVersion:button.dataset.packageCurrent||null};
  if(action==='apply')payload={action,id,version,
   expectedCurrentVersion:button.dataset.packageCurrent||null,
   operationId:'parent-'+crypto.randomUUID()};
  await api('/api/skills/packages',payload);
  notify('技能包元数据操作完成：'+id+' @ '+version);
 }catch(error){notify(error.message,true);}
 finally{skillPackagesBusy=false;await refreshSkillPackages();}
});
// Parent-only first run. The report is server-derived; guided links do not write.
const onboardingLabels={
 'parent-auth':'家长身份','create-profile':'孩子档案',
 'learner-credential':'独立登录','privacy-review':'隐私与语言偏好'
};
let onboardingRequest=0,onboardingCanCreate=false,onboardingReport=null;
function clearFamilyOnboarding(){
 onboardingRequest++;onboardingCanCreate=false;onboardingReport=null;
 $('family-first-run-entry').classList.add('hidden');
 $('onboarding-form').reset();
 loadedPrivacyProfile=null;loadingPrivacyProfile=null;privacyLoadRequest++;
 $('onboarding-form').classList.add('hidden');
 $('onboarding-terminal-link').classList.add('hidden');
 $('onboarding-result').textContent='';
 $('onboarding-status').textContent='尚未检查家庭初始化。';
 $('onboarding-steps').replaceChildren();
 $('onboarding-resume').replaceChildren();
}
function renderOnboardingResume(){
 const list=$('onboarding-resume');
 const profiles=$('learner-profile').options;
 const choices=onboardingReport?.learners??[];
 const rows=[];
 for(const learner of choices){
  if(learner.hasCredential&&learner.privacyReviewed)continue;
  const profile=[...profiles].find(item=>item.value===learner.profileId);
  if(!profile)continue;
  const button=document.createElement('button');
  button.type='button';button.className='secondary-btn';
  button.dataset.onboardingProfile=learner.profileId;
  button.dataset.onboardingStep=learner.hasCredential?'privacy':'pin';
  button.textContent=(learner.hasCredential?'核对隐私：':'设置独立 PIN：')+profile.textContent;
  rows.push(button);
 }
 list.replaceChildren(...rows);
}
async function refreshFamilyOnboarding(){
 if(authorizedActor!=='parent')return;
 const request=++onboardingRequest,identity=companionIdentityEpoch;
 const current=()=>authorizedActor==='parent'&&identity===companionIdentityEpoch&&request===onboardingRequest;
 const status=$('onboarding-status'),list=$('onboarding-steps');
 try{
  const response=await fetch('/api/family/onboarding',{cache:'no-store'});
  if(!response.ok)throw Error('需家长授权读取初始化状态');
  const {report}=await response.json();
  if(!current())return;
  onboardingReport=report;
  onboardingCanCreate=report.nextStep==='create-profile'&&report.learners.length===0;
  $('onboarding-form').classList.toggle('hidden',!onboardingCanCreate);
  const pending=report.pendingLearnerCount;
  $('family-first-run-entry').classList.toggle('hidden',report.complete&&pending===0);
  $('onboarding-terminal-link').classList.toggle('hidden',!report.complete);
  status.textContent=report.complete?
   (pending>0?'已有孩子完成基础配置；还有 '+pending+' 个孩子的登录或隐私设置待补齐。':
    '家庭基础配置已齐全；真实语音及儿童操作仍需单独验收。'):
   '下一步：'+(onboardingLabels[report.nextStep]??'核对配置')+'。如果已有档案，可直接补齐未完成的步骤。';
  list.innerHTML=report.steps.map(step=>
   '<div class="event-row"><span class="event-kind">'+(step.done?'已完成':'待设置')+
   '</span><span class="event-message"><strong>'+esc(onboardingLabels[step.id]??step.id)+
   '</strong><small>'+esc(step.detail)+'</small></span></div>').join('');
  renderOnboardingResume();
 }catch(error){
  if(!current())return;
  onboardingCanCreate=false;onboardingReport=null;status.textContent=error.message;
  $('onboarding-form').classList.add('hidden');
  $('family-first-run-entry').classList.add('hidden');
  $('onboarding-terminal-link').classList.add('hidden');
  list.replaceChildren();renderOnboardingResume();
 }
}
$('onboarding-resume').addEventListener('click',async event=>{
 const button=event.target.closest('button[data-onboarding-profile]');
 if(!button||authorizedActor!=='parent')return;
 const {onboardingProfile:id,onboardingStep:step}=button.dataset;
 // Privacy navigation is read-only and remains usable during the previous
 // PIN save refresh. Both PIN and privacy writes still require !familyBusy.
 if(step==='pin'&&familyBusy)return;
 const learner=onboardingReport?.learners.find(x=>x.profileId===id);
 if(!learner)return;
 if(step==='pin'&&!learner.hasCredential){
  const select=$('learner-profile');
  if(![...select.options].some(item=>item.value===id))return;
  select.value=id;$('learner-pin').focus();return;
 }
 if(step==='privacy'&&learner.hasCredential&&!learner.privacyReviewed){
  const select=$('learner-privacy-profile');
  if(![...select.options].some(item=>item.value===id))return;
  select.value=id;select.focus();await loadSelectedLearnerPrivacy();
 }
});
$('onboarding-refresh').addEventListener('click',()=>void refreshFamilyOnboarding());
$('onboarding-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(familyBusy||authorizedActor!=='parent')return;
 if(!onboardingCanCreate)return;
 const form=$('onboarding-form');
 if(!form.reportValidity())return;
 const pin=$('onboarding-pin').value;
 if(!/^\d{6,12}$/.test(pin)){notify('请输入 6–12 位数字 PIN',true);return;}
 // 隐私默认拒绝：绝不凭首次设置表单暗中获取云端上传授权。
 const preferences={voiceInputAllowed:false,voiceOutputAllowed:false,
  cloudTextAllowed:false,cloudAudioInputAllowed:false,cloudAudioOutputAllowed:false,
  preferredLanguage:$('onboarding-language').value,
  learningPace:$('onboarding-pace').value,topics:[]};
 if(!window.confirm('将创建新的儿童档案和独立登录 PIN。云端与语音权限保持全部关闭。确认继续？'))return;
 familyBusy=true;
 const identity=companionIdentityEpoch;
 const stillParent=()=>authorizedActor==='parent'&&identity===companionIdentityEpoch;
 let stage='创建档案',profileId=null,loginCode=null;
 const result=$('onboarding-result');
 result.textContent='正在创建家庭档案…';
 try{
  const created=await api('/api/profiles',{
   nickname:$('onboarding-name').value.trim(),ageBand:$('onboarding-age').value,interests:[]});
  profileId=created.profile.id;
  if(!stillParent())return;
  stage='设置 PIN';
  const credential=await api('/api/learners/set-pin',{profileId,pin});
  loginCode=credential.learner.code;
  if(!stillParent())return;
  stage='设置默认隐私';
  await api('/api/learner/privacy',{profileId,preferences});
  if(!stillParent())return;
  form.reset();
  result.textContent='初始化成功。孩子登录代码：'+loginCode+
   '。请家长私下保存；PIN 不会再次显示。所有云端权限默认关闭。';
  notify('儿童档案、独立身份和默认隐私已建立');
 }catch(error){
  if(!stillParent())return;
  result.textContent='初始化中断于「'+stage+'」：'+error.message+
   (profileId?'。已创建档案，不能重复盲目创建；请在下方使用现有档案补齐 PIN / 隐私。':'')+
   (loginCode?' 登录代码：'+loginCode+'（请私下保存）。':'');
  notify('首次设置未全部完成：'+error.message,true);
 }finally{
  familyBusy=false;
  if(stillParent()){
   $('onboarding-pin').value='';lastFamilyPoll=0;
   await refreshFamily();
   await refreshFamilyOnboarding();
  }
 }
});
async function refreshFamily(){
 if(authorizedActor!=='parent')return;
 if(Date.now()-lastFamilyPoll<1500)return;lastFamilyPoll=Date.now();
 try{
  const identity=companionIdentityEpoch;
  const [pr,mr,lr,cr,plansResponse]=await Promise.all([
    fetch('/api/profiles',{cache:'no-store'}),
    fetch('/api/memory',{cache:'no-store'}),
    fetch('/api/learners/access',{cache:'no-store'}),
    fetch('/api/learning/catalog',{cache:'no-store'}),
    fetch('/api/learning/overview',{cache:'no-store'})
  ]);
  if(!pr.ok||!mr.ok||!lr.ok||!cr.ok||!plansResponse.ok)
    throw new Error('需要家长身份读取家庭资料');
  const profiles=(await pr.json()).profiles,memories=(await mr.json()).entries;
  const learners=(await lr.json()).learners;
  const courses=(await cr.json()).courses;
  const plans=(await plansResponse.json()).overview;
  if(authorizedActor!=='parent'||identity!==companionIdentityEpoch)return;
  curriculum=courses;
  currentLearningPlans=plans;
  const profileSelect=$('learner-profile'),selectedProfile=profileSelect.value;
  profileSelect.replaceChildren();
  for(const profile of profiles){
   const option=document.createElement('option');
   option.value=profile.id;option.textContent=profile.nickname;profileSelect.append(option);
  }
  if(profiles.some(p=>p.id===selectedProfile))profileSelect.value=selectedProfile;
  const privacySelect=$('learner-privacy-profile'),priorPrivacy=privacySelect.value;
  privacySelect.replaceChildren();
  for(const profile of profiles){
    const option=document.createElement('option');
    option.value=profile.id;option.textContent=profile.nickname;privacySelect.append(option);
  }
  if(profiles.some(p=>p.id===priorPrivacy))privacySelect.value=priorPrivacy;
  void refreshFamilyOnboarding();
  if(privacySelect.value!==priorPrivacy||
   (privacySelect.value!==loadedPrivacyProfile&&privacySelect.value!==loadingPrivacyProfile))
   void loadSelectedLearnerPrivacy();
  const pSelect=$('learning-plan-profile'),priorProfile=pSelect.value;
  pSelect.replaceChildren();
  for(const profile of profiles){
    const item=document.createElement('option');
    item.value=profile.id;item.textContent=profile.nickname;pSelect.append(item);
  }
  if(profiles.some(p=>p.id===priorProfile))pSelect.value=priorProfile;
  const cSelect=$('learning-plan-course'),priorCourse=cSelect.value;
  cSelect.replaceChildren();
  for(const course of curriculum){
    const item=document.createElement('option');
    item.value=course.id;item.textContent=course.title+' · '+course.version;
    cSelect.append(item);
  }
  if(curriculum.some(c=>c.id===priorCourse))cSelect.value=priorCourse;
  $('learning-plan-list').innerHTML=plans.map(plan=>{
    const profile=profiles.find(p=>p.id===plan.profileId);
    const course=curriculum.find(c=>c.id===plan.courseId);
    return `<div class="skill-item"><div class="skill-info"><strong>${esc(profile?.nickname||'学习者')}：${esc(course?.title||plan.courseId)}</strong><small>已完成 ${plan.completed}/${plan.targetCompletions} 次 · ${plan.status==='active'?'进行中':'已暂停'} · 内容版本 ${esc(course?.version||'未知')}</small></div><button type="button" data-learning-pause="${esc(plan.id)}" data-next-status="${plan.status==='active'?'paused':'active'}">${plan.status==='active'?'暂停':'恢复'}</button><button type="button" data-learning-delete="${esc(plan.id)}">删除计划</button></div>`;
  }).join('')||'<p class="helper">暂无已分配课程。</p>';
  $('learner-access-list').innerHTML=learners.map(row=>{
   const profile=profiles.find(p=>p.id===row.profileId);
   return `<div class="skill-item"><div class="skill-info"><strong>${esc(profile?.nickname||'已删除的学习者')}</strong><small>登录代码：<code>${esc(row.code)}</code>（与 PIN 分开保管）</small></div><button type="button" data-revoke-learner="${esc(row.profileId)}">撤销登录</button></div>`;
  }).join('')||'<p class="helper">尚未给任何学习者设置独立 PIN。</p>';
  $('profile-list').innerHTML=profiles.map(p=>`<div class="skill-item"><div class="skill-icon">♧</div><div class="skill-info"><strong>${esc(p.nickname)}</strong><small>${esc(p.ageBand)} · ${esc(p.interests.join('、')||'无兴趣标签')}</small></div><button type="button" data-remove-profile="${esc(p.id)}">删除档案</button></div>`).join('')||'<p class="helper">尚无学习者档案。</p>';
  $('memory-list').innerHTML=memories.slice(-40).reverse().map(m=>`<div class="event-row"><span class="event-time">${esc(m.scope)}</span><span class="event-kind">记忆</span><span class="event-message" title="${esc(m.text)}">${esc(m.text)}</span><button type="button" data-remove-memory="${esc(m.id)}">删除</button></div>`).join('')||'<p class="helper">没有已保存的长期记忆。</p>';
  await refreshProviderBilling();
  await refreshSkillGovernance();
  await refreshSkillPackages();
  await refreshSkillReconciliation();
  await refreshSkillTransactions();
  await refreshSkillBatchWAL();
  await refreshSkillTrust();
 }catch(err){$('family-notice').textContent=err.message;notify(err.message,true);}
}
$('provider-billing-refresh').addEventListener('click',()=>void refreshProviderBilling(true));
for(const id of ['provider-billing-from','provider-billing-to','provider-billing-provider'])
 $(id).addEventListener('change',()=>void refreshProviderBilling(true));
$('provider-billing-import-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||providerBillingBusy)return;
 providerBillingBusy=true;
 try{
  let statement;
  try{statement=JSON.parse($('provider-billing-json').value);}
  catch{throw new Error('账单内容不是有效 JSON');}
  if(!statement||typeof statement!=='object'||Array.isArray(statement))
   throw new Error('账单必须是 JSON 对象');
  const result=await api('/api/audio/provider-billing/statements',statement);
  $('provider-billing-json').value='';
  notify(result.duplicate?'该账单已导入，无需重复处理':'供应商账单已导入');
  lastProviderBillingPoll=0;
  await refreshProviderBilling(true);
 }catch(error){
  $('provider-billing-status').textContent=error.message;
  notify(error.message,true);
 }finally{providerBillingBusy=false;}
});
$('provider-billing-csv-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||providerBillingBusy)return;
 providerBillingBusy=true;
 try{
  let mapping;
  try{mapping=JSON.parse($('provider-billing-csv-mapping').value);}
  catch{throw new Error('CSV 列映射不是有效 JSON');}
  if(!mapping||typeof mapping!=='object'||Array.isArray(mapping))
   throw new Error('CSV 列映射必须是 JSON 对象');
  const result=await api('/api/audio/provider-billing/csv',{
   csv:$('provider-billing-csv').value,mapping
  });
  $('provider-billing-csv').value='';
  notify(result.duplicate?'该 CSV 对应账单已导入':'CSV 账单已导入，共 '+result.rowsImported+' 行');
  lastProviderBillingPoll=0;
  await refreshProviderBilling(true);
 }catch(error){
  $('provider-billing-status').textContent=error.message;
  notify(error.message,true);
 }finally{providerBillingBusy=false;}
});
async function refreshAudit(){
 if(authorizedActor!=='parent')return;
 if(Date.now()-lastAuditPoll<1800)return;lastAuditPoll=Date.now();
 try{
  const response=await fetch('/api/audit',{cache:'no-store'});
  if(!response.ok)throw new Error('需要家长身份读取操作审计');
  const events=(await response.json()).events;
  $('audit-list').innerHTML=events.slice(-50).reverse().map(e=>`<div class="event-row"><span class="event-time">${esc(e.timestamp||e.at||'—')}</span><span class="event-kind">${esc(e.action||e.type||'操作')}</span><span class="event-message">${esc(e.actor||'—')} · ${esc(e.outcome||'—')}</span></div>`).join('')||'<p class="helper">暂无审计记录。</p>';
 }catch(err){$('audit-access-note').textContent=err.message;}
}
$('learning-plan-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||familyBusy)return;
 familyBusy=true;
 try{
  const result=await api('/api/learning/assign',{
   profileId:$('learning-plan-profile').value,courseId:$('learning-plan-course').value,
   targetCompletions:Number($('learning-plan-target').value)
  });
  lastFamilyPoll=0;await refreshFamily();
  notify('已为学习者安排文字课程：'+result.plan.courseId);
 }catch(error){notify(error.message,true);}
 finally{familyBusy=false;}
});
$('learning-plan-list').addEventListener('click',async event=>{
 if(authorizedActor!=='parent'||familyBusy)return;
 const changed=event.target.closest('[data-learning-pause]');
 const removed=event.target.closest('[data-learning-delete]');
 if(!changed&&!removed)return;
 if(removed&&!window.confirm('仅删除课程计划，不删除已完成的文字练习成果。确定？'))return;
 familyBusy=true;
 try{
  if(changed)await api('/api/learning/change',{id:changed.dataset.learningPause,status:changed.dataset.nextStatus});
  else await api('/api/learning/delete',{id:removed.dataset.learningDelete});
  lastFamilyPoll=0;await refreshFamily();notify('学习计划已更新');
 }catch(error){notify(error.message,true);}
 finally{familyBusy=false;}
});
let loadedPrivacyProfile=null,loadingPrivacyProfile=null,privacyLoadRequest=0;
async function loadSelectedLearnerPrivacy(){
 if(authorizedActor!=='parent')return;
 const id=$('learner-privacy-profile').value;
 const request=++privacyLoadRequest,identity=companionIdentityEpoch;
 const current=()=>authorizedActor==='parent'&&identity===companionIdentityEpoch&&request===privacyLoadRequest&&$('learner-privacy-profile').value===id;
 loadedPrivacyProfile=null;loadingPrivacyProfile=id||null;
 if(!id){$('learner-privacy-status').textContent='请先创建学习者档案。';return;}
 $('learner-privacy-status').textContent='正在加载当前孩子的授权…';
 try{
  const response=await fetch('/api/learner/privacy?profileId='+encodeURIComponent(id),{cache:'no-store'});
  if(!response.ok)throw new Error('无法加载学习者隐私授权');
  const data=(await response.json()).preferences;
  if(!current())return;
  loadedPrivacyProfile=id;
  $('learner-privacy-mic').checked=data.voiceInputAllowed;
  $('learner-privacy-speech').checked=data.voiceOutputAllowed;
  $('learner-privacy-cloud-asr').checked=!!data.cloudAudioInputAllowed;
  $('learner-privacy-cloud-tts').checked=!!data.cloudAudioOutputAllowed;
  $('learner-privacy-cloud').checked=data.cloudTextAllowed;
  $('learner-privacy-language').value=data.preferredLanguage;
  $('learner-privacy-pace').value=data.learningPace;
  $('learner-privacy-topic').value=data.topics?.[0]??'';
  $('learner-privacy-status').textContent='当前孩子授权已加载。云端文字：'+
    (data.cloudTextAllowed?'允许':'禁止')+'；语音输入：'+
    (data.voiceInputAllowed?'允许':'禁止')+'；朗读：'+
    (data.voiceOutputAllowed?'允许':'禁止')+'。';
 }catch(err){if(current())$('learner-privacy-status').textContent=err.message;}
 finally{if(request===privacyLoadRequest)loadingPrivacyProfile=null;}
}
$('learner-privacy-profile').addEventListener('change',()=>void loadSelectedLearnerPrivacy());
$('learner-privacy-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(authorizedActor!=='parent'||familyBusy)return;
 const profileId=$('learner-privacy-profile').value;
 if(!profileId||profileId!==loadedPrivacyProfile){notify('请先等该孩子的当前授权加载完成。',true);return;}
 const cloudTextAllowed=$('learner-privacy-cloud').checked;
 if(cloudTextAllowed&&!window.confirm('启用云端文字模型会将该孩子输入的文字和近期聊天发送给家长配置的第三方模型服务商。确认授权？'))return;
 const cloudAudioInputAllowed=$('learner-privacy-cloud-asr').checked;
 const cloudAudioOutputAllowed=$('learner-privacy-cloud-tts').checked;
 if((cloudAudioInputAllowed||cloudAudioOutputAllowed)&&
   !window.confirm('云端语音会向家长配置的第三方供应商上传短音频（识别）或选中的文字（合成）；与浏览器权限不同。确认单独授权？'))return;
 familyBusy=true;
 try{
  await api('/api/learner/privacy',{
   profileId,preferences:{
    voiceInputAllowed:$('learner-privacy-mic').checked,
    voiceOutputAllowed:$('learner-privacy-speech').checked,
    cloudTextAllowed,cloudAudioInputAllowed,cloudAudioOutputAllowed,
    preferredLanguage:$('learner-privacy-language').value,
    learningPace:$('learner-privacy-pace').value,
    topics:$('learner-privacy-topic').value?[$('learner-privacy-topic').value]:[]
   }
  });
  lastFamilyPoll=0;await refreshFamily();notify('学习者隐私授权与偏好已保存');
 }catch(err){notify(err.message,true);}
 finally{familyBusy=false;}
});
$('learner-pin-form').addEventListener('submit',async e=>{
 e.preventDefault();
 if(authorizedActor!=='parent'||familyBusy)return;
 familyBusy=true;
 try{
  const profileId=$('learner-profile').value;
  const pin=$('learner-pin').value;
  const result=await api('/api/learners/set-pin',{profileId,pin});
  $('learner-pin').value='';
  lastFamilyPoll=0;await refreshFamily();
  notify('学习者专属登录代码：'+result.learner.code+'。请私下保存；旧登录及其活动会话已停止，PIN 不会再次显示。');
 }catch(error){notify(error.message,true);}
 finally{familyBusy=false;}
});
$('learner-access-list').addEventListener('click',async event=>{
 const button=event.target.closest('[data-revoke-learner]');
 if(!button||authorizedActor!=='parent'||familyBusy)return;
 if(!window.confirm('撤销此学习者的登录凭据并使已登录会话失效？历史对话暂保留，删除档案时将一起删除。'))return;
 familyBusy=true;
 try{
  await api('/api/learners/revoke',{profileId:button.dataset.revokeLearner});
  lastFamilyPoll=0;await refreshFamily();
  notify('已撤销此学习者登录凭据，并停止该孩子的进行中对话、录音和语音播放。');
 }catch(error){notify(error.message,true);}
 finally{familyBusy=false;}
});
$('profile-form').addEventListener('submit',async e=>{
 e.preventDefault();if(familyBusy||authorizedActor!=='parent')return;familyBusy=true;
 try{
  const interests=$('profile-interests').value.split(/[,，]/).map(v=>v.trim()).filter(Boolean);
  await api('/api/profiles',{nickname:$('profile-name').value.trim(),ageBand:$('profile-age').value,interests});
  $('profile-form').reset();lastFamilyPoll=0;await refreshFamily();notify('学习者档案已保存');
 }catch(err){notify(err.message,true);}finally{familyBusy=false;}
});
$('memory-form').addEventListener('submit',async e=>{
 e.preventDefault();if(familyBusy||authorizedActor!=='parent')return;familyBusy=true;
 try{await api('/api/memory',{scope:$('memory-scope').value,text:$('memory-text').value.trim()});$('memory-text').value='';lastFamilyPoll=0;await refreshFamily();notify('记忆已保存');}
 catch(err){notify(err.message,true);}finally{familyBusy=false;}
});
$('profile-list').addEventListener('click',async e=>{
 const button=e.target.closest('[data-remove-profile]');if(!button||authorizedActor!=='parent')return;
 if(!window.confirm('删除此学习者档案会同时撤销专属登录凭据、注销会话并清除其聊天及文字学习记录。确定继续？'))return;
 try{await api('/api/profiles/delete',{id:button.dataset.removeProfile});lastFamilyPoll=0;await refreshFamily();notify('档案已删除');}catch(err){notify(err.message,true);}
});
$('memory-list').addEventListener('click',async e=>{
 const button=e.target.closest('[data-remove-memory]');if(!button||authorizedActor!=='parent')return;
 if(!window.confirm('确定永久删除这条记忆？'))return;
 try{await api('/api/memory/delete',{id:button.dataset.removeMemory});lastFamilyPoll=0;await refreshFamily();notify('记忆已删除');}catch(err){notify(err.message,true);}
});
$('privacy-export').addEventListener('click',async()=>{
 if(authorizedActor!=='parent')return;
 try{
  const r=await fetch('/api/privacy/export',{cache:'no-store'});if(!r.ok)throw new Error('导出需要家长登录');
  const payload=await r.json();
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='alex-family-private-export.json';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  notify('隐私数据已导出至本地文件。请妥善保管');
 }catch(err){notify(err.message,true);}
});
$('privacy-erase').addEventListener('click',async()=>{
 if(authorizedActor!=='parent')return;
 const scope=$('privacy-erase-scope').value;
 if(!window.confirm(`确定清除 ${scope} 范围的记忆及相关聊天记录？此操作不可撤销，审计、档案及第三方模型已接收的数据不会被删除。`))return;
 try{const r=await api('/api/privacy/erase',{scope});lastFamilyPoll=0;await refreshFamily();companionSessionId=null;$('companion-messages').replaceChildren();await refreshCompanionInfo();notify(`清理完成：${r.deletedMemoryEntries} 条记忆，${r.deletedConversations??0} 组对话`);}catch(err){notify(err.message,true);}
});


function fillLessonOptions(mode,selected){
 const picker=$('companion-lesson'),previous=selected??picker.value;
 picker.replaceChildren();
 const choices=curriculum.filter(c=>c.mode===mode);
 for(const lesson of choices){
   const option=document.createElement('option');
   option.value=lesson.id;option.textContent=lesson.title+(lesson.localOnly?' · 离线':'')+' · '+lesson.version;
   picker.append(option);
 }
 if(choices.some(x=>x.id===previous))picker.value=previous;
 picker.disabled=!authorizedActor||mode==='chat';
}
$('companion-mode').addEventListener('change',()=>{
 if(!companionBusy)fillLessonOptions($('companion-mode').value);
});
// Alex text-first virtual terminal. No model or browser audio event may invoke
// device controls. Provisional tokens only become history on committed SSE.
let companionAbort=null;
let voiceHandoffEpoch=0,voiceHandoffPending=false;
function cancelVoiceHandoff(){
 voiceHandoffEpoch++;voiceHandoffPending=false;
 updateVoiceHandoffButtons();
}
function updateVoiceHandoffButtons(){
 const local=voiceBridge.snapshot().state;
 const phase=streamingSpeechBridge.snapshot().phase;
 $('companion-barge-in').disabled=!authorizedActor||voiceHandoffPending||
  !(local==='speaking'||['requesting','buffering','playing'].includes(phase));
 $('companion-stop-browser-voice').disabled=!voiceHandoffPending&&local!=='listening';
}
async function startVoiceHandoff(){
 if(!authorizedActor||document.hidden||voiceHandoffPending)return;
 const epoch=++voiceHandoffEpoch,identity=companionIdentityEpoch,draft=reviewedDraftRevision;
 const isCurrent=()=>epoch===voiceHandoffEpoch&&identity===companionIdentityEpoch&&
  draft===reviewedDraftRevision&&!!authorizedActor&&!document.hidden;
 voiceHandoffPending=true;
 try{
  // Stop old generation and playback synchronously, even if a policy lookup stalls.
  companionAbort?.abort();
  voiceBridge.interrupt('user-barge-in');
  streamingSpeechBridge.interrupt('user-barge-in');
  cloudAudioBridge.interrupt('barge-in');
  streamingAudioBridge.interrupt('barge-in');
  realtimePcmBridge.interrupt('barge-in');
  voiceDuplexGuard.playbackStopped({bargeIn:true});
  updateVoiceHandoffButtons();
  await refreshCompanionPrivacy(true);
  if(!isCurrent())return;
  if(!companionPrivacy.voiceInputAllowed){
   companionNotice('未获得浏览器语音识别授权，已中止播放。',true);return;
  }
  await waitForVoiceCaptureWindow({bargeIn:true});
  if(!isCurrent()||!companionPrivacy.voiceInputAllowed)return;
  voiceBridge.startListening({lang:$('companion-mode').value==='english'?'en-US':'zh-CN'});
  companionNotice('已停止朗读并开启语音识别。请核对后手动发送。');
 }catch(error){
  if(isCurrent())companionNotice('无法接续语音：'+error.message,true);
 }finally{
  if(epoch===voiceHandoffEpoch){
   voiceHandoffPending=false;updateVoiceHandoffButtons();
  }
 }
}
const voiceDuplexGuard=new globalThis.AlexVoiceDuplexGuard();
async function waitForVoiceCaptureWindow({bargeIn=false}={}){
 try{return await voiceDuplexGuard.beforeCapture({bargeIn});}
 catch(error){
  companionNotice('语音输入暂不可开始：'+error.message,true);
  throw error;
 }
}
const streamingSpeechBridge=new globalThis.AlexStreamingSpeechBridge({
 onStatus:({phase,message,playedMsClaimed,underruns})=>{
  try{
   if(['buffering','playing'].includes(phase))voiceDuplexGuard.playbackStarted();
   else if(['complete','error','idle'].includes(phase))voiceDuplexGuard.playbackStopped();
  }catch(error){
   companionNotice('语音双工状态冲突：'+error.message,true);
  }
  const mapped={requesting:'thinking',buffering:'thinking',
    playing:'speaking',complete:'idle',error:'error',idle:'idle'}[phase];
  if(mapped&&$('companion-runtime').dataset.state!==mapped)
    companionState(mapped);
  $('companion-playback-status').textContent=(message??'音频播放状态')+
    ' · 播放事件估计 '+playedMsClaimed+' ms · 缓冲空档 '+underruns;
  updateVoiceHandoffButtons();
  $('companion-stream-speak').textContent=
    ['buffering','playing'].includes(phase)
    ?'停止流式朗读':'流式朗读最后回复（实验）';
  if(['buffering','playing'].includes(phase))
    $('companion-audio-cancel').disabled=false;
 }
});
let speechStreamCapabilities={outputAllowed:false,provider:'disabled'};
async function refreshSpeechStreamCapabilities(){
 const identity=companionActor;
 if(!authorizedActor){
  streamingSpeechBridge.interrupt('not-authenticated');
  speechStreamCapabilities={outputAllowed:false,provider:'disabled'};
  $('companion-stream-speak').disabled=true;
  $('companion-send-voice-turn').disabled=true;
  updateVoiceHandoffButtons();return;
 }
 try{
  const response=await fetch('/api/audio/playback/capabilities',{cache:'no-store'});
  if(!response.ok)throw Error('SPEECH_POLICY_UNAVAILABLE');
  const next=await response.json();
  if(identity!==companionActor)return;
  if(!next.outputAllowed&&streamingSpeechBridge.snapshot().playing)
    streamingSpeechBridge.interrupt('parent-revoked');
  speechStreamCapabilities=next;
  try{
    const usage=await fetch('/api/audio/playback/metrics',{cache:'no-store'});
    if(!usage.ok)throw Error('SPEECH_BUDGET_UNAVAILABLE');
    const data=await usage.json();
    if(identity!==companionActor)return;
    const quota=data.deliveryBudget;
    $('companion-speech-budget').textContent=quota
      ?'本日 Alex 已下发语音 '+(quota.deliveredMs/1000).toFixed(1)+
       ' 秒；剩余 '+(quota.remainingMs/1000).toFixed(1)+
       ' 秒（UTC 日额度，仅本地内存，不代表供应商计费）。'
      :'语音额度：未启用流式语音供应商。';
    if(quota&&quota.remainingSamples===0)next.outputAllowed=false;
  }catch{
    if(identity!==companionActor)return;
    $('companion-speech-budget').textContent='语音额度暂无法查询；不代表免费或无限额。';
  }
  $('companion-stream-speak').disabled=!next.outputAllowed||
    !(globalThis.AudioContext||globalThis.webkitAudioContext);
  $('companion-send-voice-turn').disabled=$('companion-stream-speak').disabled;
 }catch{
  if(identity!==companionActor)return;
  streamingSpeechBridge.interrupt('policy-unavailable');
  speechStreamCapabilities={outputAllowed:false,provider:'disabled'};
  $('companion-stream-speak').disabled=true;
  $('companion-send-voice-turn').disabled=true;
  updateVoiceHandoffButtons();
 }
}
const realtimePcmBridge=new globalThis.AlexRealtimePcmBridge({
 onPartial:({text})=>{
  // Never auto-send intermediate transcript to chat or an Agent tool.
  $('companion-realtime-partial').textContent='实时转写预览：'+text;
 },
 onTranscript:({text,metrics})=>{
  setCompanionTranscript(text);
  $('companion-realtime-partial').textContent='已完成实时转写（'+
    (metrics?.frames??0)+' 帧，供应商完成耗时 '+
    (metrics?.finalizeMs??0)+' ms）。请检查文字并手动发送。';
 },
 onStatus:({phase,message,frames,pcmBytes})=>{
  try{
   if(phase==='recording')voiceDuplexGuard.captureStarted();
   else if(['idle','error'].includes(phase))voiceDuplexGuard.captureStopped();
  }catch(error){companionNotice('语音双工状态冲突：'+error.message,true);}
  const mapped={requesting:'listening',recording:'listening',flushing:'thinking',
    committing:'thinking',error:'error',idle:'idle'}[phase];
  if(mapped&&$('companion-runtime').dataset.state!==mapped)
    companionState(mapped);
  $('companion-realtime-record').textContent=phase==='recording'
    ?'停止并提交实时转写':'开始实时转写（实验）';
  if(message)$('companion-realtime-partial').textContent=message+
    ' · '+frames+' 帧 / '+pcmBytes+' PCM 字节';
 }
});
let realtimeCapabilities={inputAllowed:false,provider:'disabled'};
async function refreshRealtimeCapabilities(){
 const identity=companionActor;
 if(!authorizedActor){
  realtimePcmBridge.interrupt('not-authenticated');
  realtimeCapabilities={inputAllowed:false,provider:'disabled'};
  $('companion-realtime-record').disabled=true;return;
 }
 try{
  const response=await fetch('/api/audio/realtime/capabilities',{cache:'no-store'});
  if(!response.ok)throw Error('AUDIO_REALTIME_POLICY_UNAVAILABLE');
  const next=await response.json();
  if(identity!==companionActor)return;
  if(!next.inputAllowed&&realtimePcmBridge.snapshot().phase!=='idle')
    realtimePcmBridge.interrupt('parent-revoked');
  realtimeCapabilities=next;
  $('companion-realtime-record').disabled=!next.inputAllowed||
    !(navigator.mediaDevices?.getUserMedia
      &&(globalThis.AudioContext||globalThis.webkitAudioContext)
      &&globalThis.AudioWorkletNode);
 }catch{
  if(identity!==companionActor)return;
  realtimeCapabilities={inputAllowed:false,provider:'disabled'};
  realtimePcmBridge.interrupt('policy-unavailable');
  streamingSpeechBridge.interrupt('policy-unavailable');
  $('companion-stream-speak').disabled=true;
  $('companion-realtime-record').disabled=true;
 }
}
const streamingAudioBridge=new globalThis.AlexStreamingAudioBridge({
 monitorFactory:options=>new globalThis.AlexEnergyAudioMonitor(options),
 onTranscript:({text,metrics})=>{
  setCompanionTranscript(text);
  $('companion-stream-notice').textContent='增量录音：'+(metrics?.chunks??0)+
    ' 片，音频采集 '+(metrics?.captureMs??0)+' ms。请检查文字后手动发送。';
 },
 onStatus:({state,message,sentChunks,sentBytes})=>{
  try{
   if(state==='recording')voiceDuplexGuard.captureStarted();
   else if(['idle','error'].includes(state))voiceDuplexGuard.captureStopped();
  }catch(error){companionNotice('语音双工状态冲突：'+error.message,true);}
  const mapped={requesting:'listening',recording:'listening',
    finishing:'thinking',transcribing:'thinking',error:'error',idle:'idle'}[state];
  if(mapped&&$('companion-runtime').dataset.state!==mapped)
    companionState(mapped);
  $('companion-stream-record').textContent=state==='recording'
    ?'结束增量录音':'开始增量录音（实验）';
  $('companion-stream-notice').textContent=(message??'增量语音')+
    ' · 已上传 '+sentChunks+' 片 / '+sentBytes+' 字节。';
  $('companion-audio-cancel').disabled=
    (state==='idle'||state==='error')
    &&['idle','error'].includes(cloudAudioBridge?.snapshot?.().state??'idle');
 }
});
const cloudAudioBridge=new globalThis.AlexCloudAudioBridge({
 onTranscript:({text})=>{
  setCompanionTranscript(text);
  companionNotice('云端转写已完成。请检查文字，再手动点击发送。');
 },
 onStatus:({state,message})=>{
  try{
   if(state==='recording')voiceDuplexGuard.captureStarted();
   else if(state==='speaking'){
    voiceDuplexGuard.captureStopped();voiceDuplexGuard.playbackStarted();
   }else if(['idle','error'].includes(state)){
    voiceDuplexGuard.captureStopped();voiceDuplexGuard.playbackStopped();
   }
  }catch(error){companionNotice('语音双工状态冲突：'+error.message,true);}
  const mapped={recording:'listening',transcribing:'thinking',
    synthesizing:'thinking',speaking:'speaking',error:'error',idle:'idle'}[state];
  if(mapped&&$('companion-runtime').dataset.state!==mapped)
    companionState(mapped);
  $('companion-audio-policy').textContent=message??'云端语音短音频操作';
  $('companion-cloud-record').textContent=state==='recording'?'结束并转写短录音':'开始云端短录音';
  $('companion-audio-cancel').disabled=state==='idle'||state==='error';
 }
});
let audioCapabilities={inputAllowed:false,outputAllowed:false,provider:'disabled'};
async function refreshAudioCapabilities(){
 const identity=companionActor;
 if(!authorizedActor){
  audioCapabilities={inputAllowed:false,outputAllowed:false,provider:'disabled'};
  cloudAudioBridge.interrupt('not-authenticated');
  streamingAudioBridge.interrupt('not-authenticated');
  realtimePcmBridge.interrupt('not-authenticated');
  streamingSpeechBridge.interrupt('not-authenticated');
  $('companion-stream-speak').disabled=true;
  $('companion-realtime-record').disabled=true;
  $('companion-stream-record').disabled=true;
  $('companion-cloud-record').disabled=true;$('companion-cloud-speak').disabled=true;return;
 }
 try{
  const response=await fetch('/api/audio/capabilities',{cache:'no-store'});
  if(!response.ok)throw new Error('AUDIO_POLICY_UNAVAILABLE');
  const next=await response.json();
  if(identity!==companionActor)return;
  const state=cloudAudioBridge.snapshot().state;
  if((!next.inputAllowed&&['recording','transcribing'].includes(state))
     ||(!next.outputAllowed&&['synthesizing','speaking'].includes(state)))
    cloudAudioBridge.interrupt('parent-revoked');
  if(!next.inputAllowed&&streamingAudioBridge.snapshot().state!=='idle')
    streamingAudioBridge.interrupt('parent-revoked');
  await refreshRealtimeCapabilities();
  await refreshSpeechStreamCapabilities();
  audioCapabilities=next;
  $('companion-stream-record').disabled=!next.inputAllowed||
    !(navigator.mediaDevices?.getUserMedia&&globalThis.MediaRecorder);
  $('companion-cloud-record').disabled=!next.inputAllowed||
    !(navigator.mediaDevices?.getUserMedia&&globalThis.MediaRecorder);
  $('companion-cloud-speak').disabled=!next.outputAllowed;
  if(state==='idle')$('companion-audio-cancel').disabled=true;
  $('companion-audio-policy').textContent=
    '第三方 ASR：'+(next.inputAllowed?'已授权':'禁止或未配置')+
    '；第三方 TTS：'+(next.outputAllowed?'已授权':'禁止或未配置')+
    '。录音不超过 '+Math.round(next.maxDurationMs/1000)+' 秒；识别结果须手动发送。';
 }catch{
  if(identity!==companionActor)return;
  audioCapabilities={inputAllowed:false,outputAllowed:false,provider:'disabled'};
  cloudAudioBridge.interrupt('policy-unavailable');
  streamingAudioBridge.interrupt('policy-unavailable');
  realtimePcmBridge.interrupt('policy-unavailable');
  $('companion-realtime-record').disabled=true;
  $('companion-stream-record').disabled=true;
  $('companion-cloud-record').disabled=true;$('companion-cloud-speak').disabled=true;
  $('companion-audio-policy').textContent='无法验证云端音频权限，已停止录音与播放。';
 }
}
const voiceBridge=new globalThis.AlexVoiceBridge({
 recognitionFactory:(window.SpeechRecognition||window.webkitSpeechRecognition)
   ?()=>new (window.SpeechRecognition||window.webkitSpeechRecognition)():null,
 synthesis:window.speechSynthesis??null,
 utteranceFactory:typeof window.SpeechSynthesisUtterance==='function'
   ?text=>new window.SpeechSynthesisUtterance(text):null,
 onState:next=>{
  try{
   if(next==='listening')voiceDuplexGuard.captureStarted();
   else if(next==='speaking'){
    voiceDuplexGuard.captureStopped();voiceDuplexGuard.playbackStarted();
   }else if(['idle','error'].includes(next)){
    voiceDuplexGuard.captureStopped();voiceDuplexGuard.playbackStopped();
   }
  }catch(error){companionNotice('语音双工状态冲突：'+error.message,true);}
  companionState(next);
  updateVoiceHandoffButtons();
 },
 onTranscript:({text,isFinal})=>{
  setCompanionTranscript(text,isFinal);
  companionNotice(isFinal?'识别文字已完成，请检查后手动发送。':
    '语音识别文字预览（可能调用浏览器厂商服务）。');
 },
 onError:code=>{companionState('error');companionNotice('语音失败：'+code,true);}
});
let privacyPollAt=0;
async function refreshCompanionPrivacy(force=false){
 if(!authorizedActor){
  companionPrivacy={...deniedVoice};voiceBridge.setConsent(companionPrivacy);return;
 }
 if(!force&&Date.now()-privacyPollAt<3000)return;
 const identity=companionActor;privacyPollAt=Date.now();
 try{
  const response=await fetch('/api/learner/privacy',{cache:'no-store'});
  if(!response.ok)throw new Error('VOICE_POLICY_UNAVAILABLE');
  const next=(await response.json()).preferences;
  if(identity!==companionActor)return;
  companionPrivacy=next;voiceBridge.setConsent(next);
  await refreshAudioCapabilities();
  const support=voiceBridge.snapshot();
  $('companion-microphone').disabled=!next.voiceInputAllowed||!support.recognitionSupported;
  $('companion-read-aloud').disabled=!next.voiceOutputAllowed||!support.speechSupported;
  if($('companion-read-aloud').disabled)$('companion-read-aloud').checked=false;
  $('companion-voice-policy').textContent='当前：麦克风'+(next.voiceInputAllowed?'已授权':'已关闭')+
    ' · 朗读'+(next.voiceOutputAllowed?'已授权':'已关闭')+
    ' · 云模型文字'+(next.cloudTextAllowed?'已授权':'禁止')+
    '。识别可能使用浏览器厂商云端；需检查文字并手动发送。';
 }catch{
  if(identity!==companionActor)return;
  companionPrivacy={...deniedVoice};voiceBridge.setConsent(companionPrivacy);
  cloudAudioBridge.interrupt('policy-error');
  $('companion-cloud-record').disabled=true;$('companion-cloud-speak').disabled=true;
  $('companion-microphone').disabled=true;$('companion-read-aloud').disabled=true;
  $('companion-read-aloud').checked=false;
  $('companion-voice-policy').textContent='隐私授权暂无法验证：语音和云端文字使用默认关闭。';
 }
}
const terminalRuntime=new globalThis.AlexTerminalRuntime();
function companionState(next) {
 terminalRuntime.transition(next,{reason:'browser-ui'});
 const labels={
  idle:'Alex · 等待交流',listening:'Alex · 正在听写（浏览器识别）',
  thinking:'Alex · 正在生成文字',speaking:'Alex · 本地朗读中',
  error:'Alex · 本轮未完成'
 };
 if(!(next in labels))return;
 $('companion-runtime').dataset.state=next;
 $('companion-runtime-label').textContent=labels[next];
}
function companionNotice(text,error=false){
 $('companion-notice').textContent=text;
 $('companion-notice').style.color=error?'#bc6854':'';
}
function makeCompanionBubble(role,text,source='offline',preview=false) {
 const line=document.createElement('div');
 line.className='companion-message';
 line.dataset.role=role;
 if(preview)line.dataset.preview='true';
 const who=document.createElement('small');
 who.textContent=role==='user'?'你':preview?'Alex · 尚未保存的预览':
  source==='model'?'Alex · AI 模型':source==='offline'?'Alex · 离线互动':'Alex · 开场';
 const body=document.createElement('p');
 body.textContent=text; // All untrusted user/model content is plain text, never HTML.
 line.append(who,body);
 return {line,body};
}
function showCompanion(session) {
 const container=$('companion-messages');
 container.replaceChildren();
 for(const message of session.messages)
  container.append(makeCompanionBubble(message.role,message.text,message.source).line);
 container.scrollTop=container.scrollHeight;
}
function stopCompanionSpeech(){
 voiceBridge.stopSpeaking();
 cloudAudioBridge.interrupt('stop-speech');
 streamingSpeechBridge.interrupt('stop-speech');
}
function speakCompanion(text,mode){
 if(!$('companion-read-aloud').checked)return;
 if(!companionPrivacy.voiceOutputAllowed){
  $('companion-read-aloud').checked=false;companionNotice('家长尚未授权朗读。',true);return;
 }
 try{
  cloudAudioBridge.interrupt('browser-speech-start');
  streamingAudioBridge.interrupt('browser-speech-start');
  realtimePcmBridge.interrupt('browser-speech-start');
  streamingSpeechBridge.interrupt('browser-speech-start');
  voiceBridge.speak(text,{lang:mode==='english'?'en-US':'zh-CN',
    rate:mode==='english'?.85:1});
 }catch(err){companionNotice(err.message,true);companionState('error');}
}
async function refreshCompanionProgress(){
 const identity=companionActor,epoch=companionIdentityEpoch;
 if(!authorizedActor){$('companion-progress-summary').textContent='请登录后查看学习记录。';return;}
 try{
  const selector=$('companion-progress-scope');
  const scope=selector.value==='self'?'self':selector.value;
  const res=await fetch('/api/companion/progress?scope='+encodeURIComponent(scope),{cache:'no-store'});
  if(!res.ok)throw new Error('学习记录暂时不可用');
  const progress=(await res.json()).progress;
  if(identity!==companionActor||epoch!==companionIdentityEpoch||!authorizedActor)return;
  $('companion-progress-summary').textContent='A1 文字练习完成 '+progress.englishTextExercisesCompleted
    +' 次；分支故事完成 '+progress.storyBranchesCompleted
    +' 次；科学文字问答完成 '+(progress.scienceTextQuizzesCompleted??0)
    +' 次。有界独立成果记录不因会话自动轮换而消失；删除或隐私擦除会清理。非发音／成绩测评。';
  $('companion-course-progress').replaceChildren();
  for(const course of curriculum){
   const times=progress.byCourse?.[course.id]??0;
   const line=document.createElement('p');
   line.textContent=course.title+'：'+times+' 次文本练习完成';
   $('companion-course-progress').append(line);
  }
 }catch(error){
  if(identity===companionActor&&epoch===companionIdentityEpoch&&authorizedActor)
   companionNotice(error.message,true);
 }
}
let companionInfoRequest=0;
async function refreshCompanionInfo(){
 const identity=companionActor,epoch=companionIdentityEpoch,request=++companionInfoRequest;
 // A slow list from before opening a lesson must not evict the selection
 // or render over a later refresh for the same learner.
 const stillCurrent=()=>request===companionInfoRequest&&identity===companionActor
  &&epoch===companionIdentityEpoch&&!!authorizedActor;
 if(!authorizedActor){
  const demo=currentAuthSession?.mode==='demo';
  $('companion-provider').textContent=demo?'演示模式 · 互动未启用':'需登录';
  $('companion-privacy').textContent=demo
   ?'可在上方使用家庭地图体验模拟机器人。英语练习、互动故事和科学问答请使用本地家庭身份登录。'
   :'请登录本地家长或儿童账号，才能开启互动会话。';
  return;
 }
 try{
  const r=await fetch('/api/companion/sessions',{cache:'no-store'});
  if(!r.ok)throw new Error('无法获取对话服务');
  const data=await r.json();
  if(!stillCurrent())return;
  await refreshCompanionPrivacy(true);
  if(!stillCurrent())return;
  const courseResponse=await fetch('/api/learning/catalog',{cache:'no-store'});
  if(courseResponse.ok){
   const courses=(await courseResponse.json()).courses;
   if(!stillCurrent())return;
   curriculum=courses;
   renderJourneyCourse();
  }
  fillLessonOptions($('companion-mode').value);
  const assigned=await fetch('/api/learning/overview',{cache:'no-store'});
  const assignedPlans=assigned.ok?(await assigned.json()).overview:[];
  if(!stillCurrent())return;
  $('companion-assignments').replaceChildren();
  for(const plan of assignedPlans.filter(p=>p.status==='active')){
    const course=curriculum.find(c=>c.id===plan.courseId);
    if(!course)continue;
    const el=document.createElement('p');
    el.textContent='家长建议：'+course.title+'（已完成 '+plan.completed+' / '+plan.targetCompletions+' 次文字练习）';
    $('companion-assignments').append(el);
  }
  const history=$('companion-history');
  const selected=companionSessionId;
  history.replaceChildren();
  const empty=document.createElement('option');empty.value='';empty.textContent='选择历史会话';history.append(empty);
  for(const entry of data.sessions){
   const option=document.createElement('option');option.value=entry.id;
   option.textContent=(entry.mode==='english'?'A1 英语':entry.mode==='story'?'互动故事':entry.mode==='quiz'?'科学小问答':'自由聊天')
     +' · '+entry.turns+' 轮 · '+new Date(entry.updatedAt).toLocaleString('zh-CN');
   history.append(option);
  }
  if(selected&&data.sessions.some(x=>x.id===selected))history.value=selected;
  companionProvider=data.provider;
  $('companion-provider').textContent=data.provider==='compatible'?'模型已配置':'离线互动';
  $('companion-privacy').textContent=(data.transcriptsPersisted?'对话原文和已完成的文字练习记录保存在本机工作区':'本次对话和文字练习记录只在 Alex 运行期间保留，停止或重启后会消失')
   +' · 不会自动控制设备 · 浏览器语音识别可能使用厂商在线服务';
  const scopeSelector=$('companion-progress-scope');
  const oldScope=scopeSelector.value;
  const scopes=[{value:'self',text:'当前身份'}];
  if(authorizedActor==='parent'){
   scopes.push({value:'child',text:'所有儿童（含共享账号）'});
   const profilesResponse=await fetch('/api/profiles',{cache:'no-store'});
   if(profilesResponse.ok){
    const learnerProfiles=(await profilesResponse.json()).profiles;
    if(!stillCurrent())return;
    for(const profile of learnerProfiles)
      scopes.push({value:'learner:'+profile.id,text:'学习者：'+profile.nickname});
   }
  }
  if(!stillCurrent())return;
  scopeSelector.replaceChildren();
  for(const item of scopes){
   const option=document.createElement('option');
   option.value=item.value;option.textContent=item.text;scopeSelector.append(option);
  }
  if(scopes.some(x=>x.value===oldScope))scopeSelector.value=oldScope;
  if(companionSessionId){
   const owned=data.sessions.some(x=>x.id===companionSessionId);
   if(!owned){companionSessionId=null;$('companion-messages').replaceChildren();}
   else{
    const response=await fetch('/api/companion/session?id='+encodeURIComponent(companionSessionId),{cache:'no-store'});
    if(response.ok){
     const loaded=(await response.json()).session;
     if(!stillCurrent())return;
     if(loaded?.id===companionSessionId)showCompanion(loaded);
    }
   }
  }
  if(stillCurrent())await refreshCompanionProgress();
 }catch(err){if(stillCurrent())companionNotice(err.message,true);}
}
async function restoreCompanion(id,canApply=()=>true) {
 const identity=companionActor,epoch=companionIdentityEpoch;
 const res=await fetch('/api/companion/session?id='+encodeURIComponent(id),{cache:'no-store'});
 if(!canApply())return null;
 if(identity!==companionActor||epoch!==companionIdentityEpoch||!authorizedActor)
  throw new Error('SESSION_IDENTITY_CHANGED');
 if(!res.ok)throw new Error(res.status===401||res.status===403
  ?'会话权限已失效，请重新登录':'无法读取当前身份的历史会话');
 const session=(await res.json()).session;
 if(!canApply())return null;
 // 响应可能在切换儿童期间返回；只允许仍然同一身份的结果更新页面。
 if(identity!==companionActor||epoch!==companionIdentityEpoch||!authorizedActor)
  throw new Error('SESSION_IDENTITY_CHANGED');
 if(!session||session.id!==id)throw new Error('INVALID_COMPANION_SESSION_RESPONSE');
 companionSessionId=session.id;
 $('companion-mode').value=session.mode;
 fillLessonOptions(session.mode,session.lessonId);
 showCompanion(session);
 return session;
}
$('companion-progress-scope').addEventListener('change',()=>void refreshCompanionProgress());
function recommendedJourneyCourse(){
 if(authorizedActor!=='child')return null;
 const id=learnerResume.recommendedCourse(companionActor,learnerResume.token());
 return curriculum.find(course=>course.id===id&&['english','story','quiz'].includes(course.mode))??null;
}
function renderJourneyCourse(){
 const button=$('learner-journey-start-course');
 const course=recommendedJourneyCourse();
 button.classList.toggle('hidden',!course);
 button.disabled=!course;
 const resumeCourse=learnerResume.recommendedSession(companionActor,learnerResume.token());
 button.textContent=course?(resumeCourse?'继续：':'开始：')+course.title:'开始推荐课程';
}
$('learner-journey-start-course').addEventListener('click',()=>{
 const course=recommendedJourneyCourse();
 const launcher=$('companion-new');
 if(!course||companionBusy||launcher.disabled)return;
 const session=learnerResume.recommendedSession(companionActor,learnerResume.token());
 if(session){void resumeOwnLearnerSession(session);return;}
 $('companion-mode').value=course.mode;
 fillLessonOptions(course.mode,course.id);
 launcher.click();
});
// R46 只读旅程：儿童只能看到自己的会话元数据，不能触发设备动作。
let learnerJourneyRequest=0;
async function refreshLearnerJourney(){
 const status=$('learner-journey-status'),list=$('learner-journey-plans');
 const button=$('learner-journey-resume');
 const identity=companionActor,token=learnerResume.token(),request=++learnerJourneyRequest;
 // Identity alone cannot distinguish overlapping refreshes by the same learner.
 const stillCurrent=()=>request===learnerJourneyRequest&&learnerResume.current(identity,token);
 button.disabled=true;
 if(authorizedActor!=='child'||!identity?.startsWith('learner:')){
  status.textContent='请使用独立学习者账号登录后查看自己的学习旅程。';
  list.replaceChildren();return;
 }
 try{
  const response=await fetch('/api/learning/journey',{cache:'no-store'});
  if(!stillCurrent())return;
  if(!response.ok)throw Error(response.status===401||response.status===403
   ?'学习者登录已失效，请重新登录':'学习旅程暂不可用，请检查本地服务连接');
  const {report}=await response.json();
  if(!stillCurrent())return;
  if(!learnerResume.acceptJourney(identity,token,report))
   throw Error('学习旅程身份或会话数据验证失败');
  renderJourneyCourse();
  status.textContent='已有 '+report.sessions.length+' 个可恢复会话 · 文字练习记录 '+
   report.completedTextExercises+' 次。'+(report.nextCourseId?'有家长推荐课程。':'目前没有待完成的学习计划。');
  list.innerHTML=report.plans.map(plan=>{
   const title=curriculum.find(c=>c.id===plan.courseId)?.title??plan.courseId;
   return '<p>'+esc(title)+' · '+esc(plan.status)+
    ' · 完成 '+esc(plan.completed)+'/'+esc(plan.targetCompletions)+'</p>';
  }).join('');
  button.disabled=!learnerResume.latest(identity,token);
 }catch(error){
  if(!stillCurrent())return;
  learnerResume.forget();
  renderJourneyCourse();
  status.textContent=error.message;
  list.replaceChildren();button.disabled=true;
 }
}
$('learner-journey-refresh').addEventListener('click',()=>void refreshLearnerJourney());
async function resumeOwnLearnerSession(id){
 if(companionBusy||authorizedActor!=='child')return;
 const identity=companionActor,token=learnerResume.token();
 if(!id||!learnerResume.owns(identity,token,id))return;
 companionBusy=true;
 $('learner-journey-resume').disabled=true;
 try{
  const session=await restoreCompanion(id);
  if(!learnerResume.current(identity,token))return;
  $('companion-history').value=session.id;
  companionNotice('已恢复最近的学习会话，可继续输入。');
  $('companion-text').focus();
 }catch(error){
  if(learnerResume.current(identity,token)){
   companionNotice(error.message,true);
   await refreshLearnerJourney();
  }
 }finally{
  companionBusy=false;
  $('learner-journey-resume').disabled=!learnerResume.latest(companionActor,learnerResume.token());
 }
}
$('learner-journey-resume').addEventListener('click',()=>{
 void resumeOwnLearnerSession(learnerResume.latest(companionActor,learnerResume.token()));
});
let companionHistoryChoice=0;
$('companion-history').addEventListener('change',async()=>{
 const history=$('companion-history');
 if(!authorizedActor||companionBusy){history.value=companionSessionId??'';return;}
 const id=history.value,choice=++companionHistoryChoice,epoch=companionIdentityEpoch;
 const previousSession=companionSessionId;
 const currentChoice=()=>choice===companionHistoryChoice&&epoch===companionIdentityEpoch&&
  history.value===id&&!!authorizedActor&&!companionBusy;
 const canApply=()=>currentChoice()&&companionSessionId===previousSession;
 if(!id){companionSessionId=null;$('companion-messages').replaceChildren();return;}
 try{
  if(await restoreCompanion(id,canApply)&&currentChoice())
   companionNotice('已恢复历史会话，继续输入即可对话。');
 }catch(err){
  if(!canApply())return;
  history.value=previousSession??'';
  companionNotice(err.message,true);
 }
});
$('companion-new').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 companionBusy=true;stopCompanionSpeech();
 try{
  const res=await api('/api/companion/open',{mode:$('companion-mode').value,
   ...($('companion-mode').value!=='chat'?{lessonId:$('companion-lesson').value}:{})});
  companionSessionId=res.session.id;
  showCompanion(res.session);
  await refreshCompanionInfo();
  if(authorizedActor==='child')await refreshLearnerJourney();
  companionState('idle');
  companionNotice('新的文字对话已开始。');
  $('companion-text').focus();
 }catch(err){companionNotice(err.message,true);companionState('error');}
 finally{companionBusy=false;}
});

// Browser fetch reads standard SSE frames. A client-side preview is discarded
// after an incomplete stream, cancel, server error or connection loss.
async function receiveCompanionStream(response,onDelta) {
 if(!response.ok){
  const failure=await response.json().catch(()=>({}));
  throw new Error(failure.error||'无法开始流式对话');
 }
 if(!response.body)throw new Error('STREAM_BODY_UNAVAILABLE');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let buffer='',committed=null;
 try{
  for(;;){
   const part=await reader.read();
   if(part.done)break;
   buffer+=decoder.decode(part.value,{stream:true});
   buffer=buffer.replace(/\r\n/g,'\n');
   if(buffer.length>150000)throw new Error('STREAM_DATA_TOO_LARGE');
   let boundary;
   while((boundary=buffer.indexOf('\n\n'))>=0){
    const frame=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
    const event=frame.split('\n').find(x=>x.startsWith('event:'))?.slice(6).trim();
    const raw=frame.split('\n').filter(x=>x.startsWith('data:'))
      .map(x=>x.slice(5).trimStart()).join('\n');
    if(!event||!raw)continue;
    const data=JSON.parse(raw);
    if(event==='delta'){
     if(committed)throw new Error('INVALID_STREAM_ORDER');
     if(typeof data.text!=='string')throw new Error('INVALID_STREAM_DELTA');
     onDelta(data.text);
    }else if(event==='committed'){
     if(committed||!data.session||!data.assistant)throw new Error('INVALID_STREAM_COMMIT');
     committed=data;
    }else if(event==='error'){
     throw new Error(data.error||'STREAM_FAILED');
    }
   }
  }
  if(!committed)throw new Error('STREAM_INCOMPLETE_NO_COMMIT');
  return committed;
 }finally{reader.releaseLock();}
}
// R83：独立的动作确认入口。ASR 只更新输入框，任何普通聊天提交均不进入此路径。
async function refreshReviewedRobotTargets(){
 if(authorizedActor!=='parent'||reviewedTargetsBusy||Date.now()-lastReviewedTargetsPoll<5000)return;
 lastReviewedTargetsPoll=Date.now();reviewedTargetsBusy=true;
 const epoch=companionIdentityEpoch;
 try{
  const response=await fetch('/api/voice-action/targets',{cache:'no-store'});
  if(!response.ok)throw Error('ACTION_TARGETS_UNAVAILABLE');
  const {targets}=await response.json();
  if(epoch!==companionIdentityEpoch||authorizedActor!=='parent')return;
  const select=$('reviewed-robot-target'),selected=select.value;
  select.innerHTML='<option value="">本地模拟机器人</option>'+targets.map(t=>
   '<option value="'+esc(t.deviceId)+'"'+(t.online?'':' disabled')+'>'+esc(t.name)+'（配对模拟设备'+(t.online?'':' · 离线')+'）</option>').join('');
  if(selected&&targets.some(t=>t.deviceId===selected&&t.online))select.value=selected;
  else if(selected){reviewedAction=null;reviewedUiEpoch++;reviewedStatus('原目标不可用，请重新选择并预览。');}
 }catch{
  if(epoch===companionIdentityEpoch&&authorizedActor==='parent'){
   const select=$('reviewed-robot-target');
   if(select.value){reviewedAction=null;reviewedUiEpoch++;reviewedStatus('无法核实配对设备，请重新选择。');}
   select.innerHTML='<option value="">本地模拟机器人</option>';
  }
 }finally{reviewedTargetsBusy=false;updateReviewedRobotButtons();}
}
function updateReviewedRobotButtons(){
 const local=!!authorizedActor;
 const parent=authorizedActor==='parent';
 $('reviewed-robot-target').disabled=!parent||reviewedActionBusy;
 $('reviewed-robot-preview').disabled=!local||reviewedActionBusy||reviewedTranscriptPending;
 $('reviewed-robot-execute').disabled=!local||reviewedActionBusy||reviewedTranscriptPending||!reviewedAction
  ||reviewedAction.text!==$('companion-text').value.trim()||(reviewedAction.deviceId??'')!==$('reviewed-robot-target').value;
 $('reviewed-robot-stop').disabled=!local;
 $('reviewed-robot-cancel').disabled=!parent||reviewedActionBusy||!reviewedTaskStatus
  ||!['queued','running'].includes(reviewedTaskStatus.status);
 $('reviewed-robot-speak').disabled=!local||!reviewedTaskStatus||companionBusy;
}
function reviewedStatus(message){
 $('reviewed-robot-status').textContent=message;
 updateReviewedRobotButtons();
}
async function refreshReviewedRobotAction(){
 if(!reviewedTaskId||authorizedActor!=='parent'||reviewedPollBusy)return;
 const id=reviewedTaskId,epoch=reviewedUiEpoch;
 reviewedPollBusy=true;
 try{
  const response=await fetch('/api/voice-action/status?taskId='+encodeURIComponent(id),{cache:'no-store'});
  if(!response.ok)throw Error('ACTION_STATUS_UNAVAILABLE');
  const {task}=await response.json();
  if(epoch!==reviewedUiEpoch||id!==reviewedTaskId)return false;
  if(task.id!==id||task.physicalActionVerified!==false)throw Error('ACTION_STATUS_INVALID');
  reviewedTaskStatus=task;
  if(!reviewedAction)reviewedStatus(task.message);
  return true;
 }catch{
  if(epoch===reviewedUiEpoch&&id===reviewedTaskId){
   reviewedTaskStatus=null;reviewedStatus('动作状态暂无法核实；不代表已停止或已到达。');
  }
  return false;
 }finally{reviewedPollBusy=false;updateReviewedRobotButtons();}
}
function changeReviewedDraft(message,announce=false){
 // 文字改动废弃预览，包括内容恰好相同的新转写。已发出的动作仍保留回执。
 reviewedDraftRevision++;
 const hadPreview=reviewedAction!==null;
 reviewedAction=null;
 if(hadPreview||announce)reviewedStatus(message);
 else updateReviewedRobotButtons();
}
function setCompanionTranscript(text,isFinal=true){
 $('companion-text').value=text.slice(0,500);
 reviewedTranscriptPending=!isFinal;
 changeReviewedDraft(isFinal?'转写已完成，请核对文字并预览动作。':'转写尚未完成，暂不能预览动作。',
  reviewedTranscriptPending||!reviewedTaskId);
}
$('companion-text').addEventListener('input',()=>{
 const wasPending=reviewedTranscriptPending;
 reviewedTranscriptPending=false;
 changeReviewedDraft('输入已改变，请重新预览动作。',wasPending);
});
$('reviewed-robot-target').addEventListener('change',()=>{
 reviewedAction=null;reviewedUiEpoch++;reviewedStatus('动作目标已改变，请重新预览。');
});
$('reviewed-robot-preview').addEventListener('click',async()=>{
 if(!authorizedActor||reviewedActionBusy||reviewedTranscriptPending)return;
 const text=$('companion-text').value.trim(),epoch=reviewedUiEpoch,deviceId=$('reviewed-robot-target').value;
 const draftRevision=reviewedDraftRevision;
 reviewedAction=null;reviewedActionBusy=true;updateReviewedRobotButtons();
 try{
  const result=await api('/api/voice-action/preview',{text,...(deviceId?{deviceId}:{})});
  if(epoch!==reviewedUiEpoch||draftRevision!==reviewedDraftRevision||text!==$('companion-text').value.trim()||
    deviceId!==$('reviewed-robot-target').value)return;
  reviewedAction={text,confirmedIntent:result.intent.key,
   requestId:result.requestId,reviewId:result.reviewId,...(deviceId?{deviceId:result.deviceId}:{})};
  const skill=result.skill?result.skill.name+' · ':'';
  reviewedStatus('待确认：'+(result.targetName?result.targetName+' · ':'本地模拟机器人 · ')+skill+result.intent.label+'（尚未执行；'+Math.ceil(result.expiresInMs/1000)+' 秒内确认）');
 }catch(error){if(epoch===reviewedUiEpoch&&draftRevision===reviewedDraftRevision)reviewedStatus(error.message);}
 finally{reviewedActionBusy=false;updateReviewedRobotButtons();}
});
$('reviewed-robot-execute').addEventListener('click',async()=>{
 if(!authorizedActor||reviewedActionBusy||reviewedTranscriptPending||!reviewedAction)return;
 const pending=reviewedAction,epoch=reviewedUiEpoch;
 if(pending.text!==$('companion-text').value.trim()||(pending.deviceId??'')!==$('reviewed-robot-target').value){
  reviewedAction=null;reviewedStatus('文字已变化，请重新预览。');return;
 }
 reviewedActionBusy=true;updateReviewedRobotButtons();
 try{
  const result=await api('/api/voice-action/execute',pending);
  if(epoch!==reviewedUiEpoch)return;
  reviewedAction=null;reviewedTaskId=result.task?.id??null;
  reviewedTaskStatus=result.task??null;
  reviewedStatus(result.message);
  await refresh();
 }catch(error){
  if(epoch===reviewedUiEpoch){
   if(/^INVALID_REVIEWED_ACTION_/.test(error.message)){
    reviewedAction=null;reviewedStatus('确认已失效或不匹配，请重新预览；没有下发新动作。');
   }else reviewedStatus('未能确认执行结果：'+error.message+'。如需重试，请保留本次确认。');
  }
 }finally{reviewedActionBusy=false;updateReviewedRobotButtons();}
});
$('reviewed-robot-stop').addEventListener('click',async()=>{
 if(!authorizedActor)return;
 const epoch=++reviewedUiEpoch;
 // 急停不等待预览、语音模型或动作执行请求结束。
 reviewedAction=null;reviewedTaskId=null;reviewedTaskStatus=null;updateReviewedRobotButtons();
 try{
  await api('/api/safety/stop',{});
  if(epoch!==reviewedUiEpoch)return;
  reviewedStatus('全局模拟急停已获服务端确认；模拟任务已停止，非物理急停。');await refresh();
 }catch(error){if(epoch===reviewedUiEpoch)reviewedStatus('急停未获确认：'+error.message);}
});
$('reviewed-robot-cancel').addEventListener('click',async()=>{
 if(authorizedActor!=='parent'||reviewedActionBusy||!reviewedTaskId)return;
 const id=reviewedTaskId,epoch=reviewedUiEpoch;
 reviewedActionBusy=true;updateReviewedRobotButtons();
 try{
  await api('/api/voice-action/cancel',{taskId:id});
  if(epoch===reviewedUiEpoch&&id===reviewedTaskId)await refreshReviewedRobotAction();
 }catch(error){if(epoch===reviewedUiEpoch)reviewedStatus('取消未获确认：'+error.message);}
 finally{reviewedActionBusy=false;updateReviewedRobotButtons();}
});
$('reviewed-robot-speak').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy||!reviewedTaskStatus)return;
 const epoch=reviewedUiEpoch;
 // 朗读前重新检查隐私与任务状态；不得把过期状态或未确认的动作当成功。
 if(!reviewedTaskId||!await refreshReviewedRobotAction())return;
 await refreshCompanionPrivacy(true);
 if(epoch!==reviewedUiEpoch||!reviewedTaskStatus||companionBusy)return;
 if(!companionPrivacy.voiceOutputAllowed||!$('companion-read-aloud').checked){
  reviewedStatus('朗读需要家长授权并开启浏览器朗读。');return;
 }
 speakCompanion(reviewedTaskStatus.message,'chat');
});

// A separate opt-in turn, preserving the ordinary text-only send path.
$('companion-send-voice-turn').addEventListener('click',()=>{
 if(!authorizedActor||companionBusy||!companionSessionId
   ||!speechStreamCapabilities.outputAllowed)return;
 const text=$('companion-text').value.trim();
 if(!text)return;
 cancelVoiceHandoff();
 companionBusy=true;
 $('companion-send').disabled=true;
 $('companion-send-voice-turn').disabled=true;
 $('companion-cancel').disabled=false;
 voiceBridge.interrupt('voice-turn-submit');
 cloudAudioBridge.interrupt('voice-turn-submit');
 realtimePcmBridge.interrupt('voice-turn-submit');
 streamingAudioBridge.interrupt('voice-turn-submit');
 const principal=companionActor,conversationId=companionSessionId;
 companionState('thinking');
 // No await before AudioContext.resume(): preserve the browser gesture.
 void streamingSpeechBridge.playVoiceTurn({
  conversationId,text,
  language:$('companion-mode').value==='english'?'en':'zh',
  onCommitted:payload=>{
   if(companionActor!==principal||companionSessionId!==conversationId)return;
   $('companion-text').value='';
   showCompanion(payload.session);
   void refreshCompanionInfo();
   companionNotice('文字回复已提交，正在播放音频；播放事件不代表孩子实际听到。');
  }
 }).catch(async error=>{
  if(companionActor===principal&&companionSessionId===conversationId){
   try{await restoreCompanion(conversationId);}catch{}
   companionNotice('语音轮次未完成：'+error.message,true);
  }
 }).finally(()=>{
  companionBusy=false;
  $('companion-send').disabled=!authorizedActor;
  $('companion-send-voice-turn').disabled=!authorizedActor
    ||!speechStreamCapabilities.outputAllowed;
  $('companion-cancel').disabled=true;
 });
});
$('companion-form').addEventListener('submit',async e=>{
 e.preventDefault();
 if(!authorizedActor||companionBusy)return;
 const text=$('companion-text').value.trim();
 if(!text)return;
 cancelVoiceHandoff();
 companionBusy=true;$('companion-send').disabled=true;
 $('companion-cancel').disabled=false;
 voiceBridge.interrupt('chat-submit');cloudAudioBridge.interrupt('chat-submit');
 streamingAudioBridge.interrupt('chat-submit');
 realtimePcmBridge.interrupt('chat-submit');
 streamingSpeechBridge.interrupt('chat-submit');
 companionState('thinking');
 const controller=new AbortController();companionAbort=controller;
 const epoch=companionIdentityEpoch;
 const active=()=>companionAbort===controller&&epoch===companionIdentityEpoch&&!!authorizedActor;
 try{
  if(!companionSessionId){
   const created=await api('/api/companion/open',{mode:$('companion-mode').value,
    ...($('companion-mode').value!=='chat'?{lessonId:$('companion-lesson').value}:{})});
   if(!active())return;
   companionSessionId=created.session.id;
   showCompanion(created.session);
  }
  const baseId=companionSessionId,container=$('companion-messages');
  container.append(makeCompanionBubble('user',text,'user',true).line);
  const preview=makeCompanionBubble('assistant','', 'model',true);
  container.append(preview.line);container.scrollTop=container.scrollHeight;
  const response=await fetch('/api/companion/stream',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({id:baseId,text}),signal:controller.signal
  });
  const result=await receiveCompanionStream(response,delta=>{
   if(!active())return;
   preview.body.textContent+=delta;container.scrollTop=container.scrollHeight;
  });
  if(!active())return;
  $('companion-text').value='';
  showCompanion(result.session);
  await refreshCompanionInfo();
  if(!active())return;
  if(result.milestone&&authorizedActor==='child')void refreshLearnerJourney();
  companionNotice(result.source==='model'
    ?'模型回复已完整保存；不能生成教学达标证明，也未执行设备动作。'
    :result.milestone
      ?'已完成这组离线文字练习，记录为一项学习成果（非发音或语言能力评分）。'
      :'离线互动已完成；未调用云端模型。');
  if(!controller.signal.aborted){
   companionState('idle');speakCompanion(result.assistant.text,result.session.mode);
  }
 }catch(err){
  if(!active())return;
  if(companionSessionId){
   try{await restoreCompanion(companionSessionId);}
   catch{if(active())$('companion-messages').replaceChildren();}
  }
  if(!active())return;
  companionState(controller.signal.aborted?'idle':'error');
  companionNotice(controller.signal.aborted?'已取消本轮，未完成的预览不作为会话记录。':
    '回复未完成，已丢弃页面预览：'+err.message,!controller.signal.aborted);
 }finally{
  if(companionAbort===controller){
   companionAbort=null;
   companionBusy=false;$('companion-send').disabled=!authorizedActor;
   $('companion-cancel').disabled=true;
  }
 }
});
$('companion-cancel').addEventListener('click',()=>{
 cancelVoiceHandoff();
 voiceBridge.stopListening();
 companionAbort?.abort();
 streamingSpeechBridge.interrupt('voice-turn-cancel');
 companionNotice('已请求取消本轮生成或语音。');
});
$('companion-stop-speaking').addEventListener('click',()=>stopCompanionSpeech());
$('companion-delete').addEventListener('click',async()=>{
 if(!authorizedActor||!companionSessionId||companionBusy)return;
 if(!window.confirm('删除当前对话记录及其关联的文字练习记录？'))return;
 const identity=companionActor,epoch=companionIdentityEpoch,id=companionSessionId;
 const stillCurrent=()=>identity===companionActor&&epoch===companionIdentityEpoch&&!!authorizedActor;
 companionBusy=true;
 try{
  await api('/api/companion/delete',{id});
  if(!stillCurrent())return;
  companionSessionId=null;$('companion-messages').replaceChildren();
  stopCompanionSpeech();
  if(authorizedActor==='child'&&identity?.startsWith('learner:')){
   // Invalidate any in-flight pre-deletion journey reply before refetching.
   learnerResume.forget();
   renderJourneyCourse();
   $('learner-journey-resume').disabled=true;
   $('learner-journey-status').textContent='正在更新学习旅程…';
   await Promise.all([refreshCompanionInfo(),refreshLearnerJourney()]);
  }else await refreshCompanionInfo();
  if(!stillCurrent())return;
  companionState('idle');
  companionNotice('当前对话已删除。');
 }catch(err){if(stillCurrent())companionNotice(err.message,true);}
 finally{companionBusy=false;}
});
$('companion-cloud-record').disabled=true;
$('companion-cloud-speak').disabled=true;
$('companion-audio-cancel').disabled=true;
$('companion-cloud-record').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 if(cloudAudioBridge.snapshot().recording){
  cloudAudioBridge.stopCapture();return;
 }
 await refreshCompanionPrivacy(true);
 if(!audioCapabilities.inputAllowed){
  companionNotice('没有单独的云端录音授权，或尚未配置语音供应商。',true);return;
 }
 voiceBridge.interrupt('cloud-capture-start');
 streamingAudioBridge.interrupt('cloud-capture-start');
 realtimePcmBridge.interrupt('cloud-capture-start');
 streamingSpeechBridge.interrupt('cloud-capture-start');
 try{
  await waitForVoiceCaptureWindow();
  await cloudAudioBridge.startCapture({
   language:$('companion-mode').value==='english'?'en':'zh'
 });}
 catch(err){companionNotice(err.message,true);}
});
$('companion-cloud-speak').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 await refreshCompanionPrivacy(true);
 if(!audioCapabilities.outputAllowed){
  companionNotice('没有单独的云端朗读授权，或尚未配置语音供应商。',true);return;
 }
 const messages=$('companion-messages').querySelectorAll(
   '.companion-message[data-role="assistant"] p');
 const reply=messages.length?messages[messages.length-1].textContent?.trim():'';
 if(!reply){companionNotice('没有可朗读的回复。',true);return;}
 voiceBridge.interrupt('cloud-speech-start');
 streamingAudioBridge.interrupt('cloud-speech-start');
 realtimePcmBridge.interrupt('cloud-speech-start');
 streamingSpeechBridge.interrupt('cloud-speech-start');
 await cloudAudioBridge.speak(reply.slice(0,500),{
   language:$('companion-mode').value==='english'?'en':'zh'
 });
});
$('companion-stream-record').disabled=true;
$('companion-stream-record').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 if(streamingAudioBridge.snapshot().recording){
  streamingAudioBridge.stopCapture();return;
 }
 await refreshCompanionPrivacy(true);
 if(!audioCapabilities.inputAllowed){
  companionNotice('该身份未获得独立云端录音授权，或语音供应商尚未配置。',true);
  return;
 }
 voiceBridge.interrupt('incremental-capture-start');
 cloudAudioBridge.interrupt('incremental-capture-start');
 realtimePcmBridge.interrupt('incremental-capture-start');
 streamingSpeechBridge.interrupt('incremental-capture-start');
 try{
  await waitForVoiceCaptureWindow();
  await streamingAudioBridge.startCapture({
    language:$('companion-mode').value==='english'?'en':'zh',
    autoStopOnSilence:$('companion-stream-vad').checked
  });
 }catch(err){companionNotice(err.message,true);}
});
$('companion-realtime-record').disabled=true;
$('companion-realtime-record').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 if(realtimePcmBridge.snapshot().recording){
  await realtimePcmBridge.stop();return;
 }
 await refreshCompanionPrivacy(true);
 await refreshRealtimeCapabilities();
 if(!realtimeCapabilities.inputAllowed){
  companionNotice('实时转写供应商未配置或当前身份未获得单独云端录音授权。',true);
  return;
 }
 voiceBridge.interrupt('realtime-capture-start');
 cloudAudioBridge.interrupt('realtime-capture-start');
 streamingAudioBridge.interrupt('realtime-capture-start');
 streamingSpeechBridge.interrupt('realtime-capture-start');
 try{
  await waitForVoiceCaptureWindow();
  await realtimePcmBridge.start({
    language:$('companion-mode').value==='english'?'en':'zh',
    autoStopOnSilence:$('companion-stream-vad').checked
  });
 }catch(err){companionNotice(err.message,true);}
});
$('companion-stream-speak').disabled=true;
$('companion-barge-in').disabled=true;
$('companion-stream-speak').addEventListener('click',async()=>{
 if(!authorizedActor||companionBusy)return;
 if(streamingSpeechBridge.snapshot().playing){
  streamingSpeechBridge.interrupt('user-stop');return;
 }
 await refreshCompanionPrivacy(true);
 await refreshSpeechStreamCapabilities();
 if(!speechStreamCapabilities.outputAllowed){
  companionNotice('没有独立的云端语音合成授权或尚未配置流式供应商。',true);return;
 }
 const messages=$('companion-messages').querySelectorAll(
   '.companion-message[data-role="assistant"] p');
 const reply=messages.length?messages[messages.length-1].textContent?.trim():'';
 if(!reply){companionNotice('没有可供朗读的回复。',true);return;}
 voiceBridge.interrupt('streaming-speech-start');
 cloudAudioBridge.interrupt('streaming-speech-start');
 realtimePcmBridge.interrupt('streaming-speech-start');
 streamingAudioBridge.interrupt('streaming-speech-start');
 try{await streamingSpeechBridge.play(reply.slice(0,500),{
  language:$('companion-mode').value==='english'?'en':'zh'
 });}catch(error){companionNotice(error.message,true);}
});
$('companion-barge-in').addEventListener('click',()=>void startVoiceHandoff());
$('companion-stop-browser-voice').addEventListener('click',()=>{
 cancelVoiceHandoff();
 voiceBridge.stopListening();
 companionNotice('语音输入已停止。');
});
$('companion-audio-cancel').addEventListener('click',async()=>{
 cancelVoiceHandoff();
 voiceBridge.stopListening();
 cloudAudioBridge.interrupt('user-cancel');
 streamingAudioBridge.interrupt('user-cancel');
 realtimePcmBridge.interrupt('user-cancel');
 streamingSpeechBridge.interrupt('user-cancel');
 if(authorizedActor)fetch('/api/audio/cancel',{method:'POST'}).catch(()=>{});
});
$('companion-microphone').disabled=true;
$('companion-read-aloud').disabled=true;
$('companion-microphone').addEventListener('click',async()=>{
 if(!authorizedActor||voiceHandoffPending)return;
 if(voiceBridge.snapshot().state==='speaking'||['requesting','buffering','playing'].includes(streamingSpeechBridge.snapshot().phase)){
  await startVoiceHandoff();return;
 }
 if(companionBusy)return;
 await refreshCompanionPrivacy(true);
 if(!companionPrivacy.voiceInputAllowed){
  companionNotice('家长未授予此学习者麦克风权限。',true);return;
 }
 try{
  if(voiceBridge.snapshot().state==='listening'){
   voiceBridge.stopListening();companionNotice('已停止语音识别。');return;
  }
  cloudAudioBridge.interrupt('browser-webspeech-start');
  streamingAudioBridge.interrupt('browser-webspeech-start');
  realtimePcmBridge.interrupt('browser-webspeech-start');
  streamingSpeechBridge.interrupt('browser-webspeech-start');
  await waitForVoiceCaptureWindow();
  voiceBridge.startListening({lang:$('companion-mode').value==='english'?'en-US':'zh-CN'});
  companionNotice('浏览器开始识别；可能使用厂商在线服务。文字须检查并手动发送。');
 }catch(err){companionNotice(err.message,true);}
});
window.addEventListener('pagehide',()=>{
 cancelVoiceHandoff();
 terminalRuntime.interrupt('pagehide');
 companionAbort?.abort();
 voiceBridge.interrupt('pagehide');
 cloudAudioBridge.interrupt('pagehide');
 streamingAudioBridge.interrupt('pagehide');
 realtimePcmBridge.interrupt('pagehide');
 streamingSpeechBridge.interrupt('pagehide');
});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){
  cancelVoiceHandoff();
  voiceBridge.interrupt('page-hidden');cloudAudioBridge.interrupt('page-hidden');
  streamingAudioBridge.interrupt('page-hidden');
  realtimePcmBridge.interrupt('page-hidden');
  streamingSpeechBridge.interrupt('page-hidden');
 }
 else void refreshCompanionPrivacy(true);
});
setInterval(()=>{if(authorizedActor)void refreshCompanionPrivacy();},3000);

// All listeners and state are installed before authentication can launch any polling.
void initAuth();
