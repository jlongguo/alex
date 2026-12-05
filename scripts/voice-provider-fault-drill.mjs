// R82：通过本机 TCP 实际注入 Provider 响应故障；不发送外部请求、不读生产凭据。
// 仅用于隔离测试，不能作为真实云端或硬件验收证据。
import {createServer} from 'node:http';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {CompatibleAudioProvider} from './audio-provider.mjs';
import {CompatibleCompanionProvider} from './companion-provider.mjs';
import {StreamingPcmSpeechProvider} from './streaming-speech-provider.mjs';
import {runVoiceFaultDrill} from './voice-fault-drill-coordinator.mjs';

const BASE='https://r82-isolated.invalid/v1';
const KEY='local-fixture-only';
const fail=code=>{throw Error(code);};
const SPECS=Object.freeze({
 'provider-503':{stage:'chat',fault:'503',code:'CHAT_PROVIDER_HTTP_503'},
 'provider-timeout':{stage:'chat',fault:'timeout',code:'CHAT_PROVIDER_UNAVAILABLE'},
 'asr-503':{stage:'asr',fault:'503',code:'AUDIO_PROVIDER_HTTP_503'},
 'tts-503':{stage:'tts',fault:'503',code:'SPEECH_PROVIDER_HTTP_503'},
 'tts-malformed-pcm':{stage:'tts',fault:'malformed',code:'SPEECH_PROVIDER_INVALID_PCM'}
});
const ROUTES=Object.freeze({
 '/v1/chat/completions':'chat','/v1/audio/transcriptions':'asr','/v1/audio/speech':'tts'
});
const text='Isolated fixture.';
function reply(res,type,body){res.writeHead(200,{'Content-Type':type});res.end(body);}
async function openFixture(){
 let mode=null,closed=false;
 const stats={requests:0,faultRequests:0,healthyRequests:0};
 const sockets=new Set();
 const server=createServer((req,res)=>{
  const stage=Object.hasOwn(ROUTES,req.url)?ROUTES[req.url]:null;
  if(req.method!=='POST'||!stage||req.headers.authorization!=='Bearer '+KEY){
   res.writeHead(400);res.end();return;
  }
  req.resume(); // 真实 HTTP 请求体被消费但不保存。
  stats.requests++;
  if(mode?.stage===stage){
   stats.faultRequests++;
   if(mode.fault==='timeout')return; // 由真实 Provider deadline 取消 TCP 请求。
   if(mode.fault==='503'){res.writeHead(503);res.end();return;}
   if(mode.fault==='malformed'){reply(res,'audio/pcm',Buffer.from([1,2,3]));return;}
  }
  stats.healthyRequests++;
  if(stage==='asr')reply(res,'application/json',JSON.stringify({text}));
  else if(stage==='chat')reply(res,'text/event-stream',
   'data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:null}]})+'\n\n'+
   'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  else reply(res,'audio/pcm',Buffer.alloc(4800));
 });
 server.on('connection',socket=>{
  sockets.add(socket);socket.once('close',()=>sockets.delete(socket));
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const port=server.address().port;
 return {
  stats,setMode(value){mode=value;},
  // 固定映射到本次创建的 loopback server，禁止代理任意 URL。
  fetchFn:async(url,options)=>{
   const target=new URL(url);
   if(target.origin!=='https://r82-isolated.invalid'||!Object.hasOwn(ROUTES,target.pathname)||
    target.search||target.hash||target.username||target.password)fail('R82_FIXTURE_TARGET_FORBIDDEN');
   return fetch('http://127.0.0.1:'+port+target.pathname,{...options,redirect:'error'});
  },
  async close(){
   if(closed)return;closed=true;
   const done=new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
   for(const socket of sockets)socket.destroy();
   await done;
  }
 };
}
export function listIsolatedProviderFaults(){return Object.keys(SPECS);}
export async function runIsolatedProviderFaultDrill(scenarioId){
 if(!Object.hasOwn(SPECS,scenarioId))fail('R82_FIXTURE_SCENARIO_INVALID');
 const spec=SPECS[scenarioId];
 let fixture=null,providers=null;
 const call=async(stage,signal)=>{
  if(stage==='asr'){
   const result=await providers.asr.transcribe({audio:Buffer.alloc(256),mime:'audio/wav',language:'en',signal});
   return result.text===text;
  }
  if(stage==='chat'){
   const result=await providers.chat.streamReply({mode:'chat',actor:'child',
    messages:[{role:'user',text:'Fixture prompt.'}],context:null,signal});
   return result===text;
  }
  const source=await providers.tts.open({text,signal});
  try{
   let bytes=0;while(true){const item=await source.read();if(item.done)break;bytes+=item.pcm.length;}
   return bytes===4800;
  }finally{await source.close();}
 };
 const adapter={
  async prepare(){
   fixture=await openFixture();
   const config={baseUrl:BASE,apiKey:KEY,fetchFn:fixture.fetchFn};
   providers={
    asr:new CompatibleAudioProvider({...config,transcriptionModel:'fixture-asr',speechModel:'fixture-tts'}),
    chat:new CompatibleCompanionProvider({...config,model:'fixture-chat',timeoutMs:1000}),
    tts:new StreamingPcmSpeechProvider({...config,model:'fixture-tts',timeoutMs:2000})
   };
  },
  async inject(){fixture.setMode(spec);},
  async observeFault({signal}){
   try{await call(spec.stage,signal);}
   catch(error){return {code:error.message};}
   fail('R82_EXPECTED_PROVIDER_FAULT_NOT_OBSERVED');
  },
  async recover(){fixture.setMode(null);},
  async verifyHealthyTurn({signal}){
   // 恢复后验证三个真实业务 adapter，而非仅验证故障端点重新返回 200。
   for(const stage of ['asr','chat','tts'])if(!await call(stage,signal))return false;
   return true;
  },
  async cleanup(){await fixture?.close();}
 };
 const result=await runVoiceFaultDrill({scenarioId,adapter,
  env:{ALEX_VOICE_FAULT_DRILL_TEST_MODE:'1'},now:()=>performance.now()});
 if(fixture.stats.faultRequests!==1||fixture.stats.healthyRequests!==3)
  fail('R82_FIXTURE_REQUEST_COUNTS_INVALID');
 return {...result,mode:'isolated-loopback-http',transport:{...fixture.stats},
  externalProviderVerified:false,physicalHardwareVerified:false,releaseApproved:false};
}
