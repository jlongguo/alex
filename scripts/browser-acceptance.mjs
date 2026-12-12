// R54 无额外 npm 依赖的 Chromium/CDP 真实浏览器验收。
// 测试只在独立的本地临时目录启动 Alex/Chromium，绝不连接生产用户数据。
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {existsSync} from 'node:fs';
import {getLoopbackJson} from './loopback-http.mjs';
import {waitForBrowserTarget} from './browser-readiness.mjs';

const project=resolve(import.meta.dirname,'..');
const delay=ms=>new Promise(done=>setTimeout(done,ms));
const envFiles={
 STATE_FILE:'state.json',AUDIT_FILE:'audit.jsonl',MEMORY_FILE:'memory.json',
 DEVICES_FILE:'devices.json',PROFILES_FILE:'profiles.json',
 LEARNER_CREDENTIALS_FILE:'learner-credentials.json',
 ALEX_LEARNER_PRIVACY_FILE:'learner-privacy.json',
 ALEX_LEARNING_PLANS_FILE:'learning-plans.json',
 ALEX_CONVERSATION_FILE:'conversations.json',
 ALEX_SKILL_GOVERNANCE_FILE:'governance.json',
 ALEX_SKILL_TRUST_FILE:'trust.json',
 ALEX_SKILL_PACKAGES_FILE:'packages.json',
 ALEX_SKILL_TRANSACTIONS_FILE:'transactions.json',
 ALEX_SKILL_BATCH_WAL_FILE:'batch-wal.json',
 GATEWAY_FILE:'gateway.json',WORKFLOW_FILE:'workflows.json',
 PLAN_FILE:'plans.json',PROPOSAL_FILE:'proposals.json',
 ALEX_RELEASE_APPROVAL_FILE:'release-approvals.json',ALEX_SERVER_LOCK_FILE:'server.lock'
};
const timeout=async(promise,ms,label)=>Promise.race([
 promise,
 delay(ms).then(()=>{throw Error('R54_TIMEOUT_'+label);})
]);
function findChrome(){
 const preferred=[process.env.CHROME_BIN,
  '/usr/bin/google-chrome','/usr/bin/google-chrome-stable',
  '/usr/bin/chromium','/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
 for(const path of preferred){
  if(path&&existsSync(path))return path;
 }
 for(const name of ['google-chrome','google-chrome-stable','chromium','chromium-browser']){
  const cmd=spawnSync('which',[name],{encoding:'utf8',timeout:2000});
  if(cmd.status===0&&cmd.stdout.trim())return cmd.stdout.trim();
 }
 throw Error('R54_CHROMIUM_NOT_INSTALLED: 需在 CI 或本机安装 Chromium/Chrome，不能将缺失浏览器视为测试通过');
}
async function freePort(){
 const server=createServer();
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const port=server.address().port;
 await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 return port;
}
async function stopProcess(child,signal='SIGTERM'){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 const exiting=once(child,'exit');
 child.kill(signal);
 await timeout(exiting,8000,'STOP_CHILD');
}
async function startAlex(dir, mode='local'){
 const env={
  HOST:'127.0.0.1',PORT:'0',AUTH_MODE:mode,ALEX_PARENT_PASSWORD:'r54-only-test-parent-password',
  ALEX_CHILD_PIN:'778844',ALEX_CONVERSATION_PERSIST:mode==='local'?'1':'0',AGENT_PROVIDER:'rules',
  ALEX_CHAT_PROVIDER:'offline',ALEX_AUDIO_PROVIDER:'disabled',
  ALEX_REALTIME_PROVIDER:'disabled',ALEX_SPEECH_STREAM_PROVIDER:'disabled',
  ...Object.fromEntries(Object.entries(envFiles).map(([key,name])=>[key,join(dir,name)]))
 };
 const child=spawn(process.execPath,['scripts/server.mjs'],{
  cwd:project,env:{...process.env,...env},stdio:['ignore','pipe','pipe']
 });
 let stderr='',stdout='',base=null,spawnError=null;
 child.once('error',error=>{spawnError=error;});
 child.stderr.setEncoding('utf8');child.stdout.setEncoding('utf8');
 child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2400);});
 child.stdout.on('data',chunk=>{
  stdout=(stdout+chunk).slice(-4096);
  const match=stdout.match(/Home Agent OS ready → (http:\/\/127\.0\.0\.1:\d+)\r?\n/);
  if(match)base=match[1];
 });
 let lastError=null;
 for(let i=0;i<140;i++){
  if(spawnError)throw spawnError;
  if(child.exitCode!==null||child.signalCode!==null)throw Error('R54_ALEX_EXITED:'+stderr);
  try{if(base&&(await fetch(base+'/api/health',{signal:AbortSignal.timeout(1000)})).ok)return {child,base,env};}
  catch(err){lastError=err;}
  await delay(60);
 }
 await stopProcess(child);
 throw Error('R54_ALEX_NOT_READY:'+String(lastError?.message??'unknown'));
}
async function startChrome(root){
 const executable=findChrome();
 const data=join(root,'chrome-data');
 await mkdir(data);
 // R70 使用显式回环端口；先确认本次子进程已绑定，再探测 CDP，
 // 以免端口释放到 Chromium 绑定的间隙被其他进程占用后出现误通过。
 const port=await freePort();
 const args=[
  '--headless=new','--no-first-run','--no-default-browser-check',
  '--disable-background-networking','--disable-extensions','--disable-sync',
  '--disable-dev-shm-usage','--disable-gpu',
  '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port='+port,
  '--remote-allow-origins=*','--user-data-dir='+data,
  '--no-sandbox','about:blank'
 ];
 const chromeEnv={...process.env};
 // Browser acceptance 不需要桌面 session bus。不要把 GitHub runner 上可能
 // 无效或过期的 D-Bus session/starter 地址传给无界面 Chromium。
 delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
 delete chromeEnv.DBUS_STARTER_ADDRESS;
 delete chromeEnv.DBUS_STARTER_BUS_TYPE;
 const child=spawn(executable,args,{
  env:chromeEnv,stdio:['ignore','ignore','pipe']
 });
 let stderr='',announcedPort=null,spawnError=null;
 child.once('error',error=>{spawnError=error;});
 child.stderr.setEncoding('utf8');
 child.stderr.on('data',chunk=>{
  stderr=(stderr+chunk).slice(-8192);
  const match=stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\//);
  if(match)announcedPort=Number(match[1]);
 });
 try{
  const target=await waitForBrowserTarget({
   checkProcess(){
    if(spawnError)throw spawnError;
    if(child.exitCode!==null||child.signalCode!==null)throw Error('R54_CHROME_EXITED:'+stderr);
   },
   async probe(budget){
    if(announcedPort!==port)return null;
    const tabs=await getLoopbackJson('http://127.0.0.1:'+port+'/json/list',
     {timeoutMs:500,signal:AbortSignal.timeout(budget)});
    const page=Array.isArray(tabs)?tabs.find(tab=>tab.type==='page'&&tab.webSocketDebuggerUrl):null;
    if(!page)return null;
    const url=new URL(page.webSocketDebuggerUrl);
    if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||Number(url.port)!==port||!url.pathname.startsWith('/devtools/page/'))
     throw Error('R54_INVALID_DEVTOOLS_TARGET');
    return url.href;
   },
  });
  return {child,target};
 }catch(error){
  // Snapshot before cleanup so a late announcement cannot be confused with readiness.
  const diagnostics=stderr;
  if(child.pid)await stopProcess(child);
  if(error.message.startsWith('R54_CHROME_DEVTOOLS_NOT_READY:'))
   throw Error(error.message+':'+diagnostics,{cause:error});
  throw error;
 }
}
async function connectCdp(url){
 const socket=new WebSocket(url);
 const pending=new Map();
 let nextId=0;
 await timeout(new Promise((resolve,reject)=>{
  socket.addEventListener('open',resolve,{once:true});
  socket.addEventListener('error',reject,{once:true});
 }),10000,'CDP_CONNECT');
 socket.addEventListener('message',event=>{
  let frame;
  try{frame=JSON.parse(event.data);}
  catch(error){for(const wait of pending.values())wait.reject(error);pending.clear();return;}
  if(!frame.id)return;
  const wait=pending.get(frame.id);
  if(!wait)return;
  pending.delete(frame.id);
  if(frame.error)wait.reject(Error('CDP_'+frame.error.message));
  else wait.resolve(frame.result??{});
 });
 socket.addEventListener('close',()=>{
  for(const wait of pending.values())wait.reject(Error('R54_CDP_CLOSED'));
  pending.clear();
 });
 return {
  async send(method,params={}){
   const id=++nextId;
   const p=new Promise((resolve,reject)=>pending.set(id,{resolve,reject}));
   socket.send(JSON.stringify({id,method,params}));
   return timeout(p,12000,method);
  },
  close(){socket.close();}
 };
}
async function evaluate(cdp,expression){
 const response=await cdp.send('Runtime.evaluate',{
  expression,awaitPromise:true,returnByValue:true
 });
 if(response.exceptionDetails)
  throw Error('R54_BROWSER_EXPRESSION_ERROR:'+
   (response.exceptionDetails.text??'unknown'));
 return response.result?.value;
}
async function eventually(cdp,expression,label,ms=14000){
 let last=null;
 for(let i=0;i<Math.ceil(ms/100);i++){
  try{
   const answer=await evaluate(cdp,expression);
   if(answer)return answer;
  }catch(error){last=error;}
  await delay(100);
 }
 throw Error('R54_BROWSER_CONDITION_'+label+':'+String(last?.message??'not satisfied'));
}
async function click(cdp,id){
 // Async UI panels can grow between scrolling and the CDP mouse gesture.
 // Wait for a stable, hittable point before dispatching a single click.
 const bounds=await eventually(cdp,`(async()=>{
  const item=document.getElementById(${JSON.stringify(id)});
  if(!item||item.disabled)return null;
  item.scrollIntoView({block:'center',behavior:'instant'});
  function point(){
   if(!item.isConnected||item.disabled)return null;
   const box=item.getBoundingClientRect();
   if(!box.width||!box.height)return null;
   const x=Math.floor(box.x+box.width/2),y=Math.floor(box.y+box.height/2);
   const hit=document.elementFromPoint(x,y);
   if(!hit||!item.contains(hit))return null;
   return {x,y};
  }
  const first=point();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const last=point();
  return first&&last&&first.x===last.x&&first.y===last.y?last:null;
 })()`,'CLICK_TARGET_'+id,2500);
 await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',
  x:bounds.x,y:bounds.y,button:'left',clickCount:1});
 await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',
  x:bounds.x,y:bounds.y,button:'left',clickCount:1});
}
const input=(cdp,id,value)=>evaluate(cdp,`(()=>{
 const element=document.getElementById(${JSON.stringify(id)});
 element.value=${JSON.stringify(value)};
 element.dispatchEvent(new Event('input',{bubbles:true}));
 element.dispatchEvent(new Event('change',{bubbles:true}));
 return element.value;
})()`);
async function browserLogin(cdp,role,secret,code){
 await eventually(cdp,`!document.getElementById('auth-overlay').classList.contains('hidden')`,'LOGIN_OVERLAY');
 await input(cdp,'auth-role',role);
 if(code)await input(cdp,'auth-code',code);
 await input(cdp,'auth-secret',secret);
 await evaluate(cdp,`document.getElementById('auth-form').requestSubmit();true`);
 await eventually(cdp,`document.getElementById('auth-overlay').classList.contains('hidden')&&
  document.getElementById('auth-session-status').textContent.includes(${JSON.stringify(role==='parent'?'家长已验证':'独立学习者已登录')})`,'LOGIN_'+role);
}
async function parentCookie(base,secret){
 const response=await fetch(base+'/api/auth/login',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({role:'parent',secret})
 });
 assert.equal(response.status,200,'家长独立 HTTP 授权失败');
 return response.headers.get('set-cookie')?.split(';')[0];
}
async function parentAction(base,cookie,path,data){
 const response=await fetch(base+path,{
  method:'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
  body:JSON.stringify(data)
 });
 assert.equal(response.status,200,'家长操作失败：'+path);
 return response.json();
}
async function reviewedVoiceJourney(cdp,base,parent,deviceId){
 const jobs=async()=>{
  const response=await fetch(base+'/api/gateway/jobs',{headers:{Cookie:parent}});
  assert.equal(response.status,200);
  return (await response.json()).jobs;
 };
 await eventually(cdp,`Array.from(document.getElementById('reviewed-robot-target').options).some(option=>option.value===${JSON.stringify(deviceId)}&&!option.disabled)`,'R87_DEVICE_READY');
 await input(cdp,'reviewed-robot-target',deviceId);
 await input(cdp,'companion-text','去书桌');
 await click(cdp,'reviewed-robot-preview');
 await eventually(cdp,"!document.getElementById('reviewed-robot-execute').disabled",'R87_FIRST_PREVIEW');
 await eventually(cdp,"!document.getElementById('companion-microphone').disabled",'R87_BROWSER_MIC_READY');
 await click(cdp,'companion-microphone');
 await eventually(cdp,'Boolean(window.testSpeechRecognition)','R87_SYNTHETIC_ASR_STARTED');
 const deliver=(parts,end=false)=>evaluate(cdp,`(()=>{
  const recognition=window.testSpeechRecognition;
  const results=${JSON.stringify(parts)}.map(([transcript,isFinal])=>Object.assign([{transcript}],{isFinal}));
  recognition.onresult({results});
  if(${end})recognition.onend();
  return true;
 })()`);
 await deliver([['去书桌',false]]);
 assert.equal(await evaluate(cdp,"document.getElementById('companion-text').value"),'去书桌');
 assert.equal(await evaluate(cdp,"document.getElementById('reviewed-robot-execute').disabled"),true,'同文中间转写必须废弃旧确认');
 await deliver([['去书桌',true],['请稍等',false]]);
 assert.equal(await evaluate(cdp,"document.getElementById('reviewed-robot-preview').disabled"),true,'部分片段完成时整句仍不能预览');
 assert.deepEqual(await jobs(),[]);

 await deliver([['去书桌',true]],true);
 assert.equal(await evaluate(cdp,"document.getElementById('reviewed-robot-execute').disabled"),true);
 await click(cdp,'reviewed-robot-preview');
 await eventually(cdp,"document.getElementById('reviewed-robot-status').textContent.includes('模拟导航 · 移动至学习书桌')&&"+
  "!document.getElementById('reviewed-robot-execute').disabled",'R87_AGENT_SKILL_PREVIEW');
 assert.deepEqual(await jobs(),[]);
 await click(cdp,'reviewed-robot-execute');
 await eventually(cdp,"document.getElementById('reviewed-robot-status').textContent.includes('已报告模拟到达学习书桌')",'R87_DEVICE_RECEIPT');
 const confirmed=await jobs();
 assert.equal(confirmed.length,1);
 assert.equal(confirmed[0].deviceId,deviceId);
 assert.equal(confirmed[0].reviewedVoice,true);
 assert.equal(confirmed[0].status,'succeeded');
 assert.equal(confirmed[0].telemetry?.phase,'arrived');
}
async function voiceHandoffJourney(cdp){
 await eventually(cdp,`!document.getElementById('companion-read-aloud').disabled`,'R88_BROWSER_TTS_READY');
 await evaluate(cdp,`document.getElementById('companion-read-aloud').checked=true`);
 const send=async text=>{
  await input(cdp,'companion-text',text);
  await click(cdp,'companion-send');
  await eventually(cdp,`window.alexFixtureSpeaking&&!document.getElementById('companion-barge-in').disabled`,'R88_SPEAKING');
 };
 const messageCount=()=>evaluate(cdp,`document.getElementById('companion-messages').children.length`);
 await send('先试一下取消');
 const beforeCancel=await evaluate(cdp,'window.alexFixtureSpeechStarts');
 await evaluate(cdp,`(()=>{
  const original=window.fetch;
  window.fetch=(url,...options)=>{
   if(url!=='/api/learner/privacy')return original(url,...options);
   window.fetch=original;
   return new Promise(resolve=>{
    window.releaseR88Privacy=()=>resolve(original(url,...options));
   });
  };
  document.getElementById('companion-barge-in').click();
  document.getElementById('companion-stop-browser-voice').click();
  window.releaseR88Privacy();
  return true;
 })()`);
 await eventually(cdp,`!window.alexFixtureSpeaking&&document.getElementById('companion-stop-browser-voice').disabled`,'R88_PENDING_HANDOFF_CANCELLED');
 await send('你好，Alex');
 assert.equal(await evaluate(cdp,'window.alexFixtureSpeechStarts'),beforeCancel,'取消等待中的交接不得再打开语音识别');
 const firstCount=await messageCount();
 const startCount=await evaluate(cdp,'window.alexFixtureSpeechStarts');
 await click(cdp,'companion-barge-in');
 await eventually(cdp,`!window.alexFixtureSpeaking&&window.alexFixtureSpeechStarts===${startCount+1}&&
  document.getElementById('companion-runtime').dataset.state==='listening'`,'R88_BARGE_IN');
 await evaluate(cdp,`window.r88PreviousRecognition=window.testSpeechRecognition;true`);
 await click(cdp,'companion-stop-browser-voice');
 await evaluate(cdp,`window.r88PreviousRecognition.onresult({results:[Object.assign(
  [{transcript:'迟到文字'}],{isFinal:true})]});true`);
 assert.equal(await evaluate(cdp,`document.getElementById('companion-text').value`),'');
 assert.equal(await messageCount(),firstCount,'取消和迟到事件不能新增会话记录');

 await send('我们继续聊');
 const secondCount=await messageCount();
 await click(cdp,'companion-microphone');
 await eventually(cdp,`!window.alexFixtureSpeaking&&window.testSpeechRecognition!==window.r88PreviousRecognition&&
  document.getElementById('companion-runtime').dataset.state==='listening'`,'R88_SECOND_HANDOFF');
 await evaluate(cdp,`window.testSpeechRecognition.onresult({results:[Object.assign(
  [{transcript:'新的语音文字'}],{isFinal:true})]});window.testSpeechRecognition.onend();true`);
 assert.equal(await evaluate(cdp,`document.getElementById('companion-text').value`),'新的语音文字');
 assert.equal(await messageCount(),secondCount,'识别完成仍只填写草稿');
 await evaluate(cdp,`document.getElementById('companion-read-aloud').checked=false;true`);
}

async function acceptance(){
 const root=await mkdtemp(join(tmpdir(),'alex-r54-browser-'));
 let server=null,demo=null,chrome=null,cdp=null,otherTab=null,virtualDevice=null,primaryError=null;
 const stages=[];
 try{
  await mkdir(join(root,'alex-state'));
  server=await startAlex(join(root,'alex-state'));
  chrome=await startChrome(root);
  cdp=await connectCdp(chrome.target);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  // Synthetic browser audio callbacks; UI, web server, leases and device are real.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument',{source:`
   window.alexFixtureSpeechStarts=0;
   window.alexFixtureSpeaking=false;
   window.SpeechRecognition=class {
    start(){window.testSpeechRecognition=this;window.alexFixtureSpeechStarts++;}
    abort(){} stop(){this.onend?.();}
   };
   Object.defineProperty(window,'speechSynthesis',{value:{
    speak(){window.alexFixtureSpeaking=true;},cancel(){window.alexFixtureSpeaking=false;}
   }});
   window.SpeechSynthesisUtterance=class {constructor(text){this.text=text;}};
  `});
  await mkdir(join(root,'demo-state'));
  demo=await startAlex(join(root,'demo-state'),'demo');
  await cdp.send('Page.navigate',{url:demo.base+'/#overview'});
  await eventually(cdp,`document.getElementById('auth-session-status')?.textContent.includes('演示模式')&&
   document.getElementById('robot')?.children.length>0`,'R123_DEMO_MAP_AND_MODE');
  assert.equal(await evaluate(cdp,`(()=>{
   const entry=document.getElementById('companion-demo-entry');
   return Boolean(entry&&entry.getClientRects().length)&&
    document.getElementById('companion-provider').textContent.includes('演示模式')&&
    document.getElementById('companion-new').disabled&&document.getElementById('companion-send').disabled;
  })()`),true,'R123 demo terminal must explain how to unlock local mode beside its disabled controls');
  await click(cdp,'companion-demo-entry');
  await eventually(cdp,`!document.getElementById('auth-demo-guide').classList.contains('hidden')&&
   document.getElementById('auth-form').classList.contains('hidden')&&
   document.getElementById('auth-demo-guide').textContent.includes('互动终端')`,'R123_DEMO_SHOWS_SETUP_NOT_PASSWORD_FORM');
  await click(cdp,'auth-demo-close');
  assert.equal(await evaluate(cdp,`document.activeElement.id`),'companion-demo-entry');
  stages.push('demo-map-and-inline-offline-terminal-setup-stay-distinct');
  await cdp.send('Page.navigate',{url:server.base});
  await browserLogin(cdp,'parent',server.env.ALEX_PARENT_PASSWORD);
  stages.push('parent-browser-login');
  assert.equal(await evaluate(cdp,`document.getElementById('companion-demo-entry').classList.contains('hidden')&&
   !document.getElementById('companion-new').disabled`),true,
   'R123 verified local sessions must not keep demo setup controls');

  const parent=await parentCookie(server.base,server.env.ALEX_PARENT_PASSWORD);
  const pairing=await parentAction(server.base,parent,'/api/devices/pair/start',{});
  const device=await parentAction(server.base,null,'/api/devices/pair/complete',{code:pairing.code,name:'R87 网格设备'});
  virtualDevice=spawn(process.execPath,['scripts/virtual-device.mjs'],{cwd:project,stdio:'ignore',
   env:{...process.env,...server.env,ALEX_BASE_URL:server.base,ALEX_DEVICE_ID:device.deviceId,
    ALEX_DEVICE_TOKEN:device.token,ALEX_NAV_BACKEND:'grid',ALEX_SIM_STEP_MS:'25',ALEX_SIM_OBSTACLE:'0'}});
  let spawnError=null,declared=false;
  virtualDevice.once('error',error=>{spawnError=error;});
  for(let i=0;i<100;i++){
   if(spawnError)throw spawnError;
   if(virtualDevice.exitCode!==null||virtualDevice.signalCode!==null)throw Error('R87_DEVICE_EXITED');
   const response=await fetch(server.base+'/api/devices',{headers:{Cookie:parent}});
   assert.equal(response.status,200);
   if((await response.json()).devices.some(item=>item.id===device.deviceId&&item.protocolVersion===4)){
    declared=true;break;
   }
   await delay(50);
  }
  assert.ok(declared,'R87 设备须完成协议声明');
  await parentAction(server.base,parent,'/api/devices/capabilities/approve',{deviceId:device.deviceId,capabilities:['sim.navigation.goto']});
  await reviewedVoiceJourney(cdp,server.base,parent,device.deviceId);
  stages.push('synthetic-browser-transcript-to-virtual-device-receipt');
  await voiceHandoffJourney(cdp);
  stages.push('two-browser-voice-handoffs-with-cancellation');
  await eventually(cdp,`!document.getElementById('family-first-run-entry').classList.contains('hidden')`,'R89_FIRST_RUN_LINK');
  await evaluate(cdp,`window.confirm=()=>true;location.hash='#family';true`);
  await eventually(cdp,`!document.getElementById('onboarding-form').classList.contains('hidden')`,'R89_CREATE_FIRST_PROFILE');
  await input(cdp,'onboarding-name','R54模拟小朋友');
  await input(cdp,'onboarding-age','6-8');
  await input(cdp,'onboarding-pin','647219');
  await evaluate(cdp,`document.getElementById('onboarding-form').requestSubmit();true`);
  const result=await eventually(cdp,`(()=>{
    const t=document.getElementById('onboarding-result').textContent;
    return t.includes('初始化成功')?t:false;
  })()`,'FAMILY_ONBOARDING',16000);
  const match=result.match(/([a-f0-9]{12})/);
  assert.ok(match,'家长首次设置未返回孩子登录代码');
  const learnerCode=match[1];
  const second=await parentAction(server.base,parent,'/api/profiles',{
   nickname:'R54第二孩子',ageBand:'9-12',interests:[]
  });
  const partialId=second.profile.id;
  await click(cdp,'onboarding-refresh');
  const resume=(step)=>evaluate(cdp,`(()=>{
    const btn=Array.from(document.querySelectorAll('#onboarding-resume button')).find(
      x=>x.dataset.onboardingProfile===${JSON.stringify(partialId)}&&x.dataset.onboardingStep===${JSON.stringify(step)});
    if(!btn)return false;
    btn.click();
    return true;
  })()`);
  const waitResume=async step=>{
   await eventually(cdp,`Array.from(document.querySelectorAll('#onboarding-resume button')).some(
    x=>x.dataset.onboardingProfile===${JSON.stringify(partialId)}&&x.dataset.onboardingStep===${JSON.stringify(step)})`,'R89_RESUME_'+step);
   assert.equal(await resume(step),true);
  };
  await waitResume('pin');
  assert.equal(await evaluate(cdp,`!document.getElementById('family-first-run-entry').classList.contains('hidden')`),true);
  assert.match(await evaluate(cdp,`document.getElementById('onboarding-status').textContent`),/还有 1 个孩子/);
  assert.equal(await evaluate(cdp,"document.activeElement.id"),'learner-pin');
  assert.equal(await evaluate(cdp,"document.getElementById('learner-profile').value"),partialId);
  assert.equal(await evaluate(cdp,"document.getElementById('onboarding-form').classList.contains('hidden')"),true);
  await input(cdp,'learner-pin','647220');
  // Hold a real but unrelated refresh after the PIN save. The visible guided
  // link must still select the right child before that background refresh ends.
  await evaluate(cdp,`(()=>{
   const original=window.fetch;
   let pinSaved=false;
   window.fetch=async (...args)=>{
    const path=args[0];
    if(pinSaved&&path==='/api/skills/governance'){
     window.fetch=original;
     await new Promise(resolve=>{window.releaseOnboardingRefresh=resolve;});
    }
    const response=await original(...args);
    if(path==='/api/learners/set-pin'&&response.ok)pinSaved=true;
    return response;
   };
   document.getElementById('learner-pin-form').requestSubmit();
   return true;
  })()`);
  await eventually(cdp,`typeof window.releaseOnboardingRefresh==='function'`,'R110_ONBOARDING_REFRESH_HELD');
  await waitResume('privacy');
  assert.equal(await evaluate(cdp,"document.getElementById('learner-privacy-profile').value"),partialId,
   'R110 guided privacy link must select the unfinished child during refresh');
  await evaluate(cdp,`window.releaseOnboardingRefresh();delete window.releaseOnboardingRefresh;true`);
  await eventually(cdp,`document.getElementById('notice').textContent.includes('学习者专属登录代码')`,'R110_PIN_SAVE_FINISHED');
  await eventually(cdp,`document.getElementById('learner-privacy-status').textContent.includes('当前孩子授权已加载')`,'R89_PRIVACY_READY');
  assert.equal(await evaluate(cdp,`document.querySelectorAll('#learner-privacy-form input:checked').length`),0);
  await evaluate(cdp,`document.getElementById('learner-privacy-form').requestSubmit();true`);
  await eventually(cdp,`!Array.from(document.querySelectorAll('#onboarding-resume button')).some(
    x=>x.dataset.onboardingProfile===${JSON.stringify(partialId)})`,'R89_PARTIAL_PROFILE_COMPLETED');
  await eventually(cdp,`document.getElementById('family-first-run-entry').classList.contains('hidden')`,'R99_ALL_PROFILES_READY');
  const recovery=await fetch(server.base+'/api/learners/access',{headers:{Cookie:parent}});
  assert.equal(recovery.status,200);
  const secondCode=(await recovery.json()).learners.find(row=>row.profileId===partialId)?.code;
  assert.match(secondCode,/^[a-f0-9]{12}$/);
  stages.push('family-onboarding-ui','family-onboarding-resumes-existing-profile','guided-privacy-during-pending-refresh','multi-child-onboarding-entry');

  await eventually(cdp,`document.getElementById('onboarding-terminal-link').getClientRects().length>0`,'R124_ONBOARDING_RETURN_VISIBLE');
  await click(cdp,'onboarding-terminal-link');
  await eventually(cdp,`document.body.dataset.currentPage==='overview'`,'R124_RETURN_TO_OVERVIEW');
  assert.equal(await evaluate(cdp,'location.hash'),'#companion-section',
   'R124 the onboarding return link must land on the interaction terminal, not the overview top');
  const atTerminal=`(()=>{
   const heading=document.getElementById('companion-heading');
   const bounds=heading.getBoundingClientRect();
   return scrollY>0&&bounds.top>=0&&bounds.top<innerHeight&&document.activeElement===heading;
  })()`;
  await eventually(cdp,atTerminal,'R124_TERMINAL_SCROLLED_AND_FOCUSED');
  await evaluate(cdp,`history.back();true`);
  await eventually(cdp,`document.body.dataset.currentPage==='family'`,'R124_BROWSER_BACK_TO_FAMILY');
  await evaluate(cdp,`history.forward();true`);
  await eventually(cdp,atTerminal,'R124_BROWSER_FORWARD_TO_TERMINAL');
  await evaluate(cdp,`window.r124BeforeReload=true;true`);
  await cdp.send('Page.reload');
  await eventually(cdp,`window.r124BeforeReload!==true&&
   document.getElementById('auth-session-status')?.textContent==='家长已验证'`,'R124_NEW_DOCUMENT_AUTHENTICATED');
  await eventually(cdp,atTerminal,'R124_BOOKMARK_OPENS_VISIBLE_TERMINAL');
  stages.push('onboarding-return-and-bookmark-open-interaction-terminal');

  await click(cdp,'logout');
  await browserLogin(cdp,'learner','647219',learnerCode);
  assert.equal(await evaluate(cdp,`document.getElementById('onboarding-result').textContent`),'');
  assert.equal(await evaluate(cdp,`document.getElementById('family-first-run-entry').classList.contains('hidden')`),true);
  stages.push('learner-browser-login');
  await evaluate(cdp,`location.hash='#overview';true`);
  await eventually(cdp,`document.getElementById('companion-privacy').textContent.includes(
   '对话原文和已完成的文字练习记录保存在本机工作区')`,'R109_PERSISTENCE_SCOPE_VISIBLE');
  await eventually(cdp,`!document.getElementById('companion-new').disabled`,'COMPANION_READY');
  await click(cdp,'companion-new');
  await eventually(cdp,`document.getElementById('companion-messages').children.length>0`,'CONVERSATION_OPEN');
  await input(cdp,'companion-text','Hello Alex, I am studying');
  await evaluate(cdp,`document.getElementById('companion-form').requestSubmit();true`);
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('Hello Alex, I am studying')&&
   !document.getElementById('companion-send').disabled`,'CONVERSATION_TURN',16000);
  await click(cdp,'learner-journey-refresh');
  await eventually(cdp,`!document.getElementById('learner-journey-resume').disabled`,'RESUME_AVAILABLE');
  stages.push('lesson-turn-and-resume');
  await cdp.send('Page.reload',{ignoreCache:true});
  await eventually(cdp,`document.getElementById('auth-session-status').textContent.includes('独立学习者已登录')`,'RELOAD_LOGIN');
  await eventually(cdp,`!document.getElementById('learner-journey-resume').disabled`,'RELOAD_RESUME');
  await click(cdp,'learner-journey-resume');
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('Hello Alex, I am studying')`,'RESTORED_MESSAGES');
  stages.push('reload-and-resume-ui');
  await click(cdp,'logout');
  await browserLogin(cdp,'learner','647220',secondCode);
  await eventually(cdp,`document.getElementById('learner-journey-status').textContent.includes('已有 0 个可恢复会话')`,
   'SECOND_CHILD_EMPTY_JOURNEY');
  assert.equal(await evaluate(cdp,`document.getElementById('learner-journey-resume').disabled`),true);
  assert.equal(await evaluate(cdp,`document.getElementById('companion-messages').children.length`),0);
  stages.push('two-child-browser-isolation');
  await click(cdp,'logout');
  await browserLogin(cdp,'learner','647219',learnerCode);
  await eventually(cdp,`!document.getElementById('learner-journey-resume').disabled`,'RETURN_TO_FIRST_CHILD');
  // Recreate a late progress-panel resize after the target has been measured.
  // The acceptance still uses a trusted Chromium pointer gesture (no DOM click).
  await evaluate(cdp,`(()=>{
   const progress=document.getElementById('companion-course-progress');
   const button=document.getElementById('learner-journey-resume');
   const originals=[document.documentElement.style.overflowAnchor,progress.style.minHeight];
   const measure=button.getBoundingClientRect;
   window.alexLayoutShiftFixture={shifted:false,receivedTrustedClick:false,restore(){
    document.documentElement.style.overflowAnchor=originals[0];
    progress.style.minHeight=originals[1];
   }};
   button.addEventListener('click',event=>{
    window.alexLayoutShiftFixture.receivedTrustedClick=event.isTrusted;
   },{once:true});
   button.getBoundingClientRect=function(){
    const box=measure.call(this);
    delete button.getBoundingClientRect;
    queueMicrotask(()=>{
     document.documentElement.style.overflowAnchor='none';
     progress.style.minHeight=(progress.offsetHeight+280)+'px';
     window.alexLayoutShiftFixture.shifted=true;
    });
    return box;
   };
   return true;
  })()`);
  await click(cdp,'learner-journey-resume');
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('Hello Alex, I am studying')`,
   'FIRST_CHILD_RESTORED_AFTER_SWITCH');
  assert.equal(await evaluate(cdp,`(()=>{
   const fixture=window.alexLayoutShiftFixture;
   fixture.restore();
   return fixture.shifted&&fixture.receivedTrustedClick;
  })()`),true,'R102 恢复按钮必须在布局移动后收到真实点击');
  stages.push('resume-after-progress-layout-shift');
  stages.push('switch-back-and-resume-ui');

  for(const [mode,lessonId,opening] of [
   ['english','english.a1.cafe','You are in a cafe'],
   ['story','story.garden.lantern','小刺猬在花园里迷路了'],
   ['quiz','science.light.shadows','哪一个会自己发光']
  ]){
   await input(cdp,'companion-mode',mode);
   await eventually(cdp,`Array.from(document.getElementById('companion-lesson').options).some(x=>
    x.value===${JSON.stringify(lessonId)}&&x.textContent.includes('离线'))`,'R90_LOCAL_COURSE');
   await input(cdp,'companion-lesson',lessonId);
   await click(cdp,'companion-new');
   await eventually(cdp,`document.getElementById('companion-messages').textContent.includes(${JSON.stringify(opening)})&&
    document.activeElement.id==='companion-text'`,'R90_COURSE_OPENING');
  }
  for(const [answer,next] of [['B','书本挡在台灯'],['A','灯在小球左边'],['B','理解遮挡和判断影子方向']]){
   await input(cdp,'companion-text',answer);
   await evaluate(cdp,`document.getElementById('companion-form').requestSubmit();true`);
   await eventually(cdp,`document.getElementById('companion-messages').textContent.includes(${JSON.stringify(next)})&&
    !document.getElementById('companion-send').disabled`,'R90_SHADOWS_TURN');
  }
  // This learner has no assignments. Finishing the science skill must update
  // the visible journey without clicking refresh or counting another learner.
  await eventually(cdp,`document.getElementById('learner-journey-status').textContent.includes(
   '文字练习记录 1 次。')`,'R104_UNASSIGNED_COURSE_JOURNEY_UPDATED');
  stages.push('unassigned-course-visible-in-learner-journey');
  stages.push('local-skills-chooser-and-science-completion');

  const profiles=await (await fetch(server.base+'/api/profiles',{headers:{Cookie:parent}})).json();
  assert.equal(profiles.profiles.length,2);
  const firstProfile=profiles.profiles.find(profile=>profile.nickname==='R54模拟小朋友');
  assert.ok(firstProfile,'首次表单创建的孩子档案不存在');
  await parentAction(server.base,parent,'/api/learning/assign',{
   profileId:firstProfile.id,courseId:'english.a1.cafe',targetCompletions:1
  });
  const courseButton=`document.getElementById('learner-journey-start-course')`;
  await click(cdp,'learner-journey-refresh');
  await eventually(cdp,`!${courseButton}.disabled&&${courseButton}.textContent.includes('咖啡店')`,
   'R105_RECOMMENDATION_AVAILABLE');
  await click(cdp,'learner-journey-start-course');
  await eventually(cdp,`document.getElementById('companion-lesson').value==='english.a1.cafe'&&
   document.getElementById('companion-messages').textContent.includes('You are in a cafe')&&
   document.activeElement.id==='companion-text'`,'R105_RECOMMENDATION_OPENS_EXACT_OFFLINE_LESSON');
  const readJourney=`fetch('/api/learning/journey',{cache:'no-store'}).then(r=>r.json()).then(x=>x.report)`;
  const preResume=await evaluate(cdp,readJourney);
  assert.ok(preResume.nextCourseSessionId);
  await input(cdp,'companion-text','I’d like some tea, please.');
  await evaluate(cdp,`document.getElementById('companion-form').requestSubmit();true`);
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('I’d like some tea, please.')&&
   !document.getElementById('companion-send').disabled`,'R106_CAFE_PROGRESS_SAVED');
  await click(cdp,'logout');
  await browserLogin(cdp,'learner','647220',secondCode);
  await eventually(cdp,`document.getElementById('learner-journey-status').textContent.includes('已有 0 个可恢复会话')`,
   'R105_SIBLING_JOURNEY_READY');
  assert.equal(await evaluate(cdp,`${courseButton}.disabled&&${courseButton}.classList.contains('hidden')&&
    !${courseButton}.textContent.includes('咖啡店')`),true);
  await click(cdp,'logout');
  await browserLogin(cdp,'learner','647219',learnerCode);
  await eventually(cdp,`!${courseButton}.disabled&&${courseButton}.textContent.includes('咖啡店')`,
   'R105_RECOMMENDATION_RESTORED_FOR_OWNER');
  assert.match(await evaluate(cdp,`${courseButton}.textContent`),/^继续/);
  await click(cdp,'learner-journey-start-course');
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('I’d like some tea, please.')&&
    document.activeElement.id==='companion-text'`,'R106_RECOMMENDED_COURSE_RESUMED_NOT_RECREATED');
  const afterResume=await evaluate(cdp,readJourney);
  assert.equal(afterResume.nextCourseSessionId,preResume.nextCourseSessionId);
  assert.equal(afterResume.sessions.length,preResume.sessions.length);
  stages.push('recommended-course-restores-the-same-unfinished-session');

  const scienceSession=afterResume.sessions.find(s=>s.mode==='quiz')?.id;
  assert.ok(scienceSession,'R122 science and cafe sessions are both available');
  await input(cdp,'companion-history',scienceSession);
  await eventually(cdp,`companionSessionId===${JSON.stringify(scienceSession)}&&
   document.getElementById('companion-mode').value==='quiz'`,'R122_SCIENCE_HISTORY_VISIBLE');
  // Delay a genuine session read after the server has authorized it, so
  // the older response can arrive after the user's next history choice.
  await evaluate(cdp,`(()=>{
   const fetchNow=window.fetch;
   const delayedPath='/api/companion/session?id='+encodeURIComponent(${JSON.stringify(preResume.nextCourseSessionId)});
   window.fetch=async (path,options)=>{
    if(path!==delayedPath)return fetchNow(path,options);
    window.fetch=fetchNow;
    const response=await fetchNow(path,options);
    if(!response.ok)throw Error('R122_HISTORY_FIXTURE_FAILED');
    const previous=await response.text();
    await new Promise(resolve=>{window.releaseEarlierHistoryChoice=resolve;});
    return new Response(previous,{status:response.status,headers:response.headers});
   };
   return true;
  })()`);
  await input(cdp,'companion-history',preResume.nextCourseSessionId);
  await eventually(cdp,`typeof window.releaseEarlierHistoryChoice==='function'`,'R122_EARLIER_HISTORY_HELD');
  // Clear first so the second click must actually restore and render science.
  await input(cdp,'companion-history','');
  await input(cdp,'companion-history',scienceSession);
  await eventually(cdp,`companionSessionId===${JSON.stringify(scienceSession)}&&
   document.getElementById('companion-messages').children.length>0`,'R122_LAST_HISTORY_READY');
  await evaluate(cdp,`new Promise(resolve=>{
   window.releaseEarlierHistoryChoice();delete window.releaseEarlierHistoryChoice;
   requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)));
  })`);
  assert.equal(await evaluate(cdp,`companionSessionId===${JSON.stringify(scienceSession)}&&
   document.getElementById('companion-history').value===${JSON.stringify(scienceSession)}&&
   document.getElementById('companion-mode').value==='quiz'`),true,
   'R122 latest history selection must match the active conversation');
  stages.push('slower-history-selection-cannot-overwrite-latest-conversation');
  await input(cdp,'companion-history',preResume.nextCourseSessionId);
  await eventually(cdp,`companionSessionId===${JSON.stringify(preResume.nextCourseSessionId)}&&
   document.getElementById('companion-messages').textContent.includes('I’d like some tea, please.')`,
   'R122_CAFE_HISTORY_RESELECTED');

  // Complete the assigned lesson; deletion must immediately remove its evidence
  // and restore a start action, without reopening the deleted conversation.
  // Capture the actual pre-completion report, then deliver it after the newer
  // post-completion report has already updated the same learner's screen.
  await evaluate(cdp,`(()=>{
   const fetchNow=window.fetch;
   window.fetch=async(path,options)=>{
    if(path!=='/api/learning/journey')return fetchNow(path,options);
    window.fetch=fetchNow;
    const response=await fetchNow(path,options);
    if(!response.ok)throw Error('R121_PRECOMPLETION_JOURNEY_FIXTURE_FAILED');
    const previous=await response.text();
    await new Promise(resolve=>{window.releasePrecompletionJourney=resolve;});
    return new Response(previous,{status:response.status,headers:response.headers});
   };
   window.precompletionJourneyComplete=refreshLearnerJourney();
   return true;
  })()`);
  await eventually(cdp,`typeof window.releasePrecompletionJourney==='function'`,'R121_PRECOMPLETION_JOURNEY_HELD');
  for(const answer of ['For here, please.','How much is it?']){
   await input(cdp,'companion-text',answer);
   await evaluate(cdp,`document.getElementById('companion-form').requestSubmit();true`);
   await eventually(cdp,`document.getElementById('companion-messages').textContent.includes(${JSON.stringify(answer)})&&
    !document.getElementById('companion-send').disabled`,'R107_CAFE_ANSWER_COMMITTED');
  }
  await eventually(cdp,`${courseButton}.classList.contains('hidden')&&
   document.getElementById('learner-journey-status').textContent.includes('文字练习记录 2 次。')`,
   'R107_COMPLETED_GOAL_VISIBLE');
  await evaluate(cdp,`(async()=>{window.releasePrecompletionJourney();await window.precompletionJourneyComplete;
   delete window.releasePrecompletionJourney;delete window.precompletionJourneyComplete;return true;})()`);
  assert.equal(await evaluate(cdp,`${courseButton}.disabled&&${courseButton}.classList.contains('hidden')&&
   document.getElementById('learner-journey-status').textContent.includes('文字练习记录 2 次。')`),true,
   'R121 earlier journey must not undo completed learning progress');
  stages.push('stale-learning-journey-cannot-undo-completed-progress');
  await evaluate(cdp,`window.confirm=()=>true;true`);
  await click(cdp,'companion-delete');
  await eventually(cdp,`!${courseButton}.disabled&&${courseButton}.textContent.startsWith('开始：')&&
   document.getElementById('learner-journey-status').textContent.includes('文字练习记录 1 次。')&&
   document.getElementById('companion-messages').children.length===0&&
   document.getElementById('companion-notice').textContent==='当前对话已删除。'`,'R107_DELETE_REFRESHES_COUNT_AND_COURSE');
  const afterDelete=await evaluate(cdp,readJourney);
  assert.equal(afterDelete.nextCourseSessionId,null);
  assert.ok(!afterDelete.sessions.some(x=>x.id===preResume.nextCourseSessionId));
  await click(cdp,'learner-journey-start-course');
  await eventually(cdp,`document.getElementById('companion-messages').textContent.includes('You are in a cafe')&&
   document.activeElement.id==='companion-text'`,'R107_FRESH_START_AFTER_DELETE');
  const newJourney=await evaluate(cdp,readJourney);
  assert.ok(newJourney.nextCourseSessionId&&newJourney.nextCourseSessionId!==preResume.nextCourseSessionId);
  assert.equal(newJourney.completedTextExercises,1);
  await click(cdp,'companion-delete');
  await eventually(cdp,`!${courseButton}.disabled&&${courseButton}.textContent.startsWith('开始：')&&
   document.getElementById('learner-journey-status').textContent.includes('文字练习记录 1 次。')&&
   document.getElementById('companion-notice').textContent==='当前对话已删除。'`,
   'R107_DELETED_UNFINISHED_COURSE_IS_NOT_RESUMABLE');
  const afterUnfinished=await evaluate(cdp,readJourney);
  assert.equal(afterUnfinished.nextCourseSessionId,null);
  assert.ok(!afterUnfinished.sessions.some(x=>x.id===newJourney.nextCourseSessionId));
  stages.push('deleted-course-is-removed-from-progress-and-can-restart');


  stages.push('assigned-offline-lesson-launch-and-sibling-isolation');
  // Hold the real local response after the old learner's turn has finished
  // on the server. Simulate a delayed delivery after the browser changes owner.
  await evaluate(cdp,`(()=>{
   const fetchNow=window.fetch;
   window.fetch=async (path,options)=>{
    if(path!=='/api/companion/stream')return fetchNow(path,options);
    window.fetch=fetchNow;
    const response=await fetchNow(path,{...options,signal:undefined});
    const body=await response.text();
    if(!response.ok)throw Error('R118_FIXTURE_TURN_FAILED');
    await new Promise(resolve=>{window.releaseRevokedTextReply=resolve;});
    return new Response(body,{status:response.status,headers:response.headers});
   };
   return true;
  })()`);
  await input(cdp,'companion-text','Old learner pending text response fixture');
  await evaluate(cdp,`document.getElementById('companion-form').requestSubmit();true`);
  await eventually(cdp,`typeof window.releaseRevokedTextReply==='function'`,'R118_HELD_OLD_TEXT_REPLY');
  await input(cdp,'companion-text','Synthetic unfinished draft for the first learner');
  await parentAction(server.base,parent,'/api/learners/set-pin',{
   profileId:firstProfile.id,pin:'738291'
  });
  // 旧浏览器 Cookie 已被服务端废止；定时刷新必须清除原儿童对话界面。
  await eventually(cdp,`document.getElementById('auth-session-status').textContent.includes('未登录')&&
   document.getElementById('companion-messages').children.length===0`,'REVOKED_BROWSER_CLEARED',16000);
  assert.equal(await evaluate(cdp,`document.getElementById('learner-journey-resume').disabled`),true);
  assert.equal(await evaluate(cdp,`${courseButton}.disabled&&${courseButton}.classList.contains('hidden')`),true);
  assert.equal(await evaluate(cdp,"document.getElementById('companion-text').value"),'',
   'R118 revoked session must not keep an unsent text draft');
  await browserLogin(cdp,'learner','647220',secondCode);
  assert.equal(await evaluate(cdp,"document.getElementById('companion-text').value"),'',
   'R118 sibling must start with an empty text composer');
  await input(cdp,'companion-text','New learner draft remains intact');
  await evaluate(cdp,`window.releaseRevokedTextReply();delete window.releaseRevokedTextReply;true`);
  // Wait for two real browser animation frames, allowing the queued response
  // and stream reader to settle before checking the active learner's UI.
  await evaluate(cdp,`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))`);
  assert.equal(await evaluate(cdp,"document.getElementById('companion-text').value"),'New learner draft remains intact');
  assert.equal(await evaluate(cdp,`document.getElementById('companion-messages').children.length===0&&
   !document.getElementById('companion-send').disabled&&document.getElementById('companion-cancel').disabled`),true);
  stages.push('pin-revocation-browser-clears-ui','revoked-draft-and-delayed-text-reply-stay-private');

  // A real history response that completed before the child opened a new
  // lesson can arrive late. It must not erase the newer lesson or selection.
  await evaluate(cdp,`(()=>{
   const fetchNow=window.fetch;
   window.fetch=async (path,options)=>{
    if(path!=='/api/companion/sessions')return fetchNow(path,options);
    window.fetch=fetchNow;
    const response=await fetchNow(path,options);
    if(!response.ok)throw Error('R120_HISTORY_FIXTURE_FAILED');
    const previous=await response.text();
    await new Promise(resolve=>{window.releasePreviousHistory=resolve;});
    return new Response(previous,{status:response.status,headers:response.headers});
   };
   window.previousHistoryComplete=refreshCompanionInfo();
   return true;
  })()`);
  await eventually(cdp,`typeof window.releasePreviousHistory==='function'`,'R120_PREVIOUS_HISTORY_HELD');
  await input(cdp,'companion-mode','english');
  await eventually(cdp,`Array.from(document.getElementById('companion-lesson').options)
   .some(option=>option.value==='english.a1.cafe')`,'R120_ENGLISH_OPTIONS');
  await input(cdp,'companion-lesson','english.a1.cafe');
  await click(cdp,'companion-new');
  const currentLesson=await eventually(cdp,`!companionBusy&&
   document.getElementById('companion-messages').textContent.includes('You are in a cafe')&&
   document.getElementById('companion-history').value`,'R120_NEW_LESSON_VISIBLE');
  await evaluate(cdp,`(async()=>{window.releasePreviousHistory();await window.previousHistoryComplete;
   delete window.releasePreviousHistory;delete window.previousHistoryComplete;return true;})()`);
  assert.equal(await evaluate(cdp,`document.getElementById('companion-history').value`),currentLesson,
   'R120 earlier history must not erase the newer selection');
  assert.equal(await evaluate(cdp,`document.getElementById('companion-messages').textContent.includes('You are in a cafe')`),true);
  stages.push('stale-history-response-keeps-new-lesson-open');
  // Two actual tabs share Chrome's cookie jar. Stall the old tab's ordinary
  // state poll, so switching users cannot depend on observing a brief 401
  // between logout and the next successful login.
  const {targetId}=await cdp.send('Target.createTarget',{url:server.base,background:true});
  assert.match(targetId,/^[a-z0-9]+$/i);
  const otherTarget=new URL(chrome.target);
  otherTarget.pathname='/devtools/page/'+targetId;
  otherTab=await connectCdp(otherTarget.href);
  await otherTab.send('Runtime.enable');
  await eventually(otherTab,`document.getElementById('auth-session-status')?.textContent==='独立学习者已登录'`,
   'R119_SECOND_TAB_SHARES_SESSION');
  await evaluate(cdp,`(()=>{
   const fetchNow=window.fetch;
   window.fetch=(path,options)=>path==='/api/state'?new Promise(()=>{}):fetchNow(path,options);
   return true;
  })()`);
  // Real user clicks occur in the foreground. Chrome may suspend animation
  // frames in a background tab, but the click helper needs two to hit its target.
  await otherTab.send('Page.bringToFront');
  await eventually(otherTab,`document.visibilityState==='visible'`,'R119_SWITCH_TAB_FOREGROUND');
  await click(otherTab,'logout');
  await browserLogin(otherTab,'learner','738291',learnerCode);
  await eventually(cdp,`document.getElementById('auth-session-status')?.textContent==='独立学习者已登录'&&
   document.getElementById('companion-text').value===''&&!document.getElementById('companion-send').disabled`,
   'R119_OTHER_TAB_DISCARDS_PREVIOUS_DRAFT');
  const sessionAfterTabSwitch=await evaluate(cdp,`fetch('/api/auth/session').then(response=>response.json())`);
  assert.equal(sessionAfterTabSwitch.learnerId,firstProfile.id);
  await input(cdp,'companion-text','Synthetic draft in the now-current learner tab');
  await click(otherTab,'logout');
  await eventually(cdp,`!document.getElementById('auth-overlay')?.classList.contains('hidden')&&
   document.getElementById('companion-text').value===''&&document.getElementById('companion-send').disabled`,
   'R119_LOGOUT_CLEARS_BOTH_TABS');
  stages.push('shared-browser-tabs-switch-learner-and-logout-together');

  return {status:'passed',stages,browser:'chromium-cdp',
   testsBrowserRendered:true,cloudAudioTested:false,rosRuntimeTested:false,
   syntheticSpeechRecognition:true,syntheticSpeechSynthesis:true,virtualDeviceActionsTested:true,realFamilyDataUsed:false};
 }catch(error){
  primaryError=error;
  throw error;
 }finally{
  const cleanupErrors=[];
  otherTab?.close();
  cdp?.close();
  for(const child of [chrome?.child,virtualDevice,server?.child,demo?.child]){
   try{await stopProcess(child);}
   catch(error){cleanupErrors.push(error);}
  }
  // Chromium 的孙进程可能在主进程退出后短暂持有 Profile 文件。
  // 限定于本次 mkdtemp 创建的目录，延迟重试而不是扩大清理范围。
  let removed=false;
  for(let attempt=0;attempt<15;attempt++){
   try{await rm(root,{recursive:true,force:true});removed=true;break;}
   catch(error){
    if(!['ENOTEMPTY','EBUSY','EPERM'].includes(error?.code)||
     attempt===14){cleanupErrors.push(error);break;}
    await delay(150);
   }
  }
  if(!removed&&!cleanupErrors.length)
   cleanupErrors.push(Error('R54_TEMP_DIRECTORY_NOT_REMOVED'));
  if(cleanupErrors.length){
   // 不允许清理异常覆盖最先发生的浏览器错误。
   if(primaryError)throw new AggregateError([primaryError,...cleanupErrors],
    'R54_PRIMARY_AND_CLEANUP_FAILURE');
   throw new AggregateError(cleanupErrors,'R54_CLEANUP_FAILURE');
  }
 }
}
try{
 const report=await acceptance();
 console.log(JSON.stringify(report,null,2));
}catch(error){
 // 不输出 DOM 文本、登录代码、私密 Cookie 或测试 PIN。
 const causes=error instanceof AggregateError?error.errors:[error];
 console.error('R54 浏览器验收失败：'+causes.map(c=>c.message).join('; '));
 process.exitCode=1;
}
