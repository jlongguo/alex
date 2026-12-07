// R92: read-only preparation. No provider request, child process, or audio I/O.
import {constants} from 'node:fs';
import {access,stat} from 'node:fs/promises';
import {delimiter,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const MODES=Object.freeze({
 provider:{approval:'ALEX_VOICE_ACCEPTANCE_APPROVED',
  workflow:'voice-provider-acceptance.yml',provider:true},
 acoustic:{approval:'ALEX_ACOUSTIC_RUNNER_APPROVED',
  workflow:'acoustic-io-acceptance.yml',acoustic:true},
 'full-turn':{approval:'ALEX_FULL_VOICE_TURN_RUNNER_APPROVED',
  workflow:'full-voice-turn-acceptance.yml',provider:true,acoustic:true},
 soak:{approval:'ALEX_VOICE_SOAK_RUNNER_APPROVED',
  workflow:'voice-runtime-soak.yml',provider:true,acoustic:true}
});
const PROVIDER_KEYS=[
 'ALEX_VOICE_PROVIDER_BASE_URL','ALEX_VOICE_PROVIDER_API_KEY',
 'ALEX_VOICE_ASR_MODEL','ALEX_VOICE_TTS_MODEL',
 'ALEX_CHAT_PROVIDER_BASE_URL','ALEX_CHAT_PROVIDER_API_KEY','ALEX_CHAT_MODEL'
];
const ALSA_DEVICE_KEYS=['ALEX_ACOUSTIC_CAPTURE_DEVICE','ALEX_ACOUSTIC_PLAYBACK_DEVICE'];
const nonblank=value=>typeof value==='string'&&!!value.trim();
const deviceSet=value=>nonblank(value)&&value.length<=160&&!/[\x00-\x1f\x7f]/.test(value);
function providerUrlReady(value){
 if(!nonblank(value))return false;
 try{
  const url=new URL(value);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash;
 }catch{return false;}
}
export async function findAlsaExecutable(command,{path=process.env.PATH??''}={}){
 if(!['aplay','arecord'].includes(command))return false;
 // Never open an input/output device or execute anything. No CWD lookup.
 for(const folder of String(path).split(delimiter).filter(isAbsolute).slice(0,64)){
  const name=join(folder,command);
  try{
   const info=await stat(name);
   if(info.isFile()){await access(name,constants.X_OK);return true;}
  }catch{}
 }
 return false;
}
export async function inspectVoicePilot({
 mode,segmentHours,env=process.env,platform=process.platform,arch=process.arch,
 executable=findAlsaExecutable
}={}){
 if(!Object.hasOwn(MODES,mode))throw Error('ALEX_VOICE_PILOT_INVALID_MODE');
 if((mode==='soak'&&!['1','2','4'].includes(segmentHours??'1'))||
  (mode!=='soak'&&segmentHours!==undefined))throw Error('ALEX_VOICE_PILOT_INVALID_SEGMENT_HOURS');
 const selected=MODES[mode],checks=[],manual=[];
 const add=(id,ok)=>checks.push({id,status:ok?'present':'blocked'});
 add(selected.approval,env[selected.approval]==='true');
 manual.push('VERIFY_REF_AND_WORKFLOW_DISPATCH_APPROVAL');
 if(selected.provider){
  for(const key of PROVIDER_KEYS)add(key,
   key.endsWith('_BASE_URL')?providerUrlReady(env[key]):nonblank(env[key]));
  manual.push('CONFIRM_TEST_PROVIDER_BUDGET_AND_CREDENTIAL_VALIDITY');
 }
 if(selected.acoustic){
  add('LINUX_X64',platform==='linux'&&arch==='x64');
  for(const key of ALSA_DEVICE_KEYS)add(key,deviceSet(env[key]));
  for(const tool of ['arecord','aplay']){
   let found=false;
   try{found=await executable(tool,{path:env.PATH??''})===true;}catch{}
   add('ALSA_'+tool.toUpperCase(),found);
  }
  manual.push('CONFIRM_ONLINE_LINUX_X64_ALEX_ACOUSTIC_RUNNER',
   'CONFIRM_ISOLATED_MIC_AND_SPEAKER_PHYSICAL_PATH');
 }
 if(mode==='soak')manual.push('VERIFY_SAME_COMMIT_FULL_VOICE_TURN_FIRST',
  'REVIEW_TEST_DATA_AND_SEGMENT_QUOTA_BEFORE_DISPATCH');
 return {schemaVersion:'alex.dev/voice-pilot-preflight/v1',mode,workflow:selected.workflow,
  status:checks.some(x=>x.status==='blocked')?'blocked':'settings-present-manual-checks-required',
  ...(mode==='soak'?{segmentHours:Number(segmentHours??'1')}:{}),
  checks,manualChecks:manual,readOnly:true,networkCalled:false,audioOpened:false,
  rawAudioStored:false,transcriptStored:false,credentialsStored:false,
  realProviderVerified:false,realAcousticIoVerified:false,soakVerified:false,releaseApproved:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const [mode,...flags]=process.argv.slice(2);
  if(![0,2].includes(flags.length)||(flags.length===2&&flags[0]!=='--hours'))
   throw Error('Usage: voice-pilot-preflight provider|acoustic|full-turn|soak [--hours 1|2|4]');
  const result=await inspectVoicePilot({mode,segmentHours:flags[1]});
  console.log(JSON.stringify(result,null,2));
  if(result.status==='blocked')process.exitCode=2;
 }catch(error){console.error(error.message);process.exitCode=1;}
}
