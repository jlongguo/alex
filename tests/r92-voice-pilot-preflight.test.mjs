import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {findAlsaExecutable,inspectVoicePilot} from '../scripts/voice-pilot-preflight.mjs';

const values={
 ALEX_VOICE_PROVIDER_BASE_URL:'https://private-voice-provider.example/v1',
 ALEX_VOICE_PROVIDER_API_KEY:'never-read-back-voice-token',
 ALEX_VOICE_ASR_MODEL:'private-asr-model',
 ALEX_VOICE_TTS_MODEL:'private-tts-model',
 ALEX_CHAT_PROVIDER_BASE_URL:'https://private-chat-provider.example/v1',
 ALEX_CHAT_PROVIDER_API_KEY:'never-read-back-chat-token',
 ALEX_CHAT_MODEL:'private-chat-model',
 ALEX_ACOUSTIC_CAPTURE_DEVICE:'private-microphone',
 ALEX_ACOUSTIC_PLAYBACK_DEVICE:'private-speaker'
};
const blocked=r=>r.checks.filter(x=>x.status==='blocked').map(x=>x.id);

test('R92 lists only missing prerequisites and does not run ALSA checks for provider-only prep',async()=>{
 const r=await inspectVoicePilot({mode:'provider',env:{},executable:()=>assert.fail('must not probe ALSA')});
 assert.equal(r.status,'blocked');
 assert.equal(blocked(r).length,8);
 assert.ok(blocked(r).includes('ALEX_VOICE_ACCEPTANCE_APPROVED'));
 assert.equal(r.realProviderVerified,false);
 assert.equal(r.networkCalled,false);
 assert.equal(r.audioOpened,false);
});

test('R92 a complete full-turn setup still requires manual checks and redacts values',async()=>{
 const env={...values,ALEX_FULL_VOICE_TURN_RUNNER_APPROVED:'true'};
 const r=await inspectVoicePilot({mode:'full-turn',env,platform:'linux',arch:'x64',executable:async()=>true});
 assert.equal(r.status,'settings-present-manual-checks-required');
 assert.ok(r.manualChecks.includes('CONFIRM_ISOLATED_MIC_AND_SPEAKER_PHYSICAL_PATH'));
 assert.equal(r.realAcousticIoVerified,false);
 assert.equal(r.releaseApproved,false);
 assert.equal(r.credentialsStored,false);
 for(const value of Object.values(values))assert.equal(JSON.stringify(r).includes(value),false);
});

test('R92 rejects unsafe provider configuration and fails closed when the ALSA check fails',async()=>{
 const env={...values,ALEX_VOICE_SOAK_RUNNER_APPROVED:'true',
  ALEX_VOICE_PROVIDER_BASE_URL:'https://user:secret@example.test/v1',
  ALEX_ACOUSTIC_CAPTURE_DEVICE:'\u0000'};
 const r=await inspectVoicePilot({mode:'soak',segmentHours:'2',env,platform:'darwin',arch:'arm64',
  executable:async command=>{if(command==='arecord')throw Error('unexpected path');return true;}});
 assert.equal(r.segmentHours,2);
 assert.equal(r.soakVerified,false);
 assert.deepEqual(blocked(r),['ALEX_VOICE_PROVIDER_BASE_URL','LINUX_X64',
  'ALEX_ACOUSTIC_CAPTURE_DEVICE','ALSA_ARECORD']);
 await assert.rejects(inspectVoicePilot({mode:'soak',segmentHours:'8'}),/INVALID_SEGMENT_HOURS/);
 await assert.rejects(inspectVoicePilot({mode:'acoustic',segmentHours:'1'}),/INVALID_SEGMENT_HOURS/);
});

test('R92 ALSA discovery does not execute a located tool or accept relative search paths',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r92-'));
 try{
  await writeFile(join(dir,'aplay'),'#!/bin/sh\nexit 99\n',{mode:0o700});
  assert.equal(await findAlsaExecutable('aplay',{path:dir}),true);
  assert.equal(await findAlsaExecutable('aplay',{path:'.'}),false);
  assert.equal(await findAlsaExecutable('sh',{path:dir}),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('R92 public CLI reports a valid blocked JSON document with exit 2',async()=>{
 const entry=resolve(import.meta.dirname,'../scripts/voice-pilot-preflight.mjs');
 const run=promisify(execFile);
 await assert.rejects(run(process.execPath,[entry,'provider'],{env:{}}),error=>{
  assert.equal(error.code,2);
  assert.equal(error.stderr,'');
  const r=JSON.parse(error.stdout);
  assert.equal(r.status,'blocked');
  assert.equal(r.rawAudioStored,false);
  return true;
 });
});
