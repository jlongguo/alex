import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CompanionConversations} from '../scripts/companion-conversations.mjs';
import {courseById,exerciseReply,resolveCourse} from '../scripts/skill-curriculum.mjs';

const owner='learner:profile-11111111-1111-4111-8111-111111111111';
const sibling='learner:profile-22222222-2222-4222-8222-222222222222';

test('R90 cafe coaching accepts polite alternatives and does not advance on unrelated text',async()=>{
 const hub=new CompanionConversations();
 const {id}=await hub.open(owner,'english',{lessonId:'english.a1.cafe'});
 const early=await hub.turn(owner,id,'tea');
 assert.equal(early.session.step,0);
 assert.match(early.assistant.text,/polite sentence/);
 for(const [i,text] of ['I’d like some water, please.','To go, please.','How much does it cost?'].entries()){
  const result=await hub.turn(owner,id,text);
  assert.equal(result.session.step,i+1);
  assert.equal(!!result.learningEvidence,i===2);
 }
 assert.equal(hub.progress(owner).byCourse['english.a1.cafe'],1);
 assert.equal(hub.progress(sibling).englishTextExercisesCompleted,0);
});

test('R90 all eight garden story routes are reachable; choice and ending change',()=>{
 const scenes=new Set(),ends=new Set();
 for(const a of ['A','B'])for(const b of ['A','B'])for(const c of ['A','B']){
  let turn=exerciseReply('story.garden.lantern',a,0,'');
  assert.equal(turn.context,a);
  turn=exerciseReply('story.garden.lantern',b,1,turn.context);
  assert.equal(turn.context,a+b);
  scenes.add(turn.text);
  const invalid=exerciseReply('story.garden.lantern','跳过',2,turn.context);
  assert.equal(invalid.step,2);
  assert.equal(invalid.context,a+b);
  turn=exerciseReply('story.garden.lantern',c,2,turn.context);
  assert.equal(turn.context,a+b+c);
  ends.add(turn.text);
  assert.equal(exerciseReply('story.garden.lantern','重新开始',3,turn.context).context,'');
 }
 assert.equal(scenes.size,4);
 assert.equal(ends.size,4);
 assert.throws(()=>exerciseReply('story.garden.lantern','A',1,'bad'),/INVALID_STORY_CONTEXT/);
});

test('R90 every new Skill stays offline even when a compatible cloud model is configured',async()=>{
 const fail=()=>assert.fail('curated course must not contact or request a cloud model');
 const hub=new CompanionConversations({provider:{reply:fail,streamReply:fail},authorizeModel:fail});
 for(const [mode,lessonId,answers] of [
  ['english','english.a1.cafe',['Can I have milk, please?','For here, please.','How much is it?']],
  ['story','story.garden.lantern',['B','A','B']],
  ['quiz','science.light.shadows',['B','A','B']]
 ]){
  const session=await hub.open(owner,mode,{lessonId});
  assert.equal(session.messages[0].text,courseById(lessonId).opening);
  const failed=await hub.turn(owner,session.id,'无效');
  assert.equal(failed.session.step,0);
  for(const [i,text] of answers.entries()){
   const chunks=[];
   const result=await hub.streamTurn(owner,session.id,text,{onDelta:part=>chunks.push(part)});
   assert.equal(result.session.step,i+1);
   assert.equal(result.source,'offline');
   assert.equal(chunks.join(''),result.assistant.text);
   assert.equal(result.learningEvidence?.lessonId,i===2?lessonId:undefined);
  }
 }
 assert.equal(Object.keys(hub.progress(owner).byCourse).length,3);
 assert.throws(()=>resolveCourse('english','science.light.shadows'),/INVALID_LESSON_SELECTION/);
});

test('R90 resumes a saved garden route and records one completion per round',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'alex-r90-'));
 const file=join(dir,'course.json');
 try{
  const hub=new CompanionConversations({persist:true,file});
  const session=await hub.open(owner,'story',{lessonId:'story.garden.lantern'});
  await hub.turn(owner,session.id,'B');
  const restored=new CompanionConversations({persist:true,file});
  await restored.load();
  const branch=await restored.turn(owner,session.id,'A');
  assert.match(branch.assistant.text,/大树/);
  const ending=await restored.turn(owner,session.id,'B');
  assert.match(ending.assistant.text,/叶子/);
  assert.equal(ending.learningEvidence.kind,'story_choice');
  await restored.turn(owner,session.id,'A');
  assert.equal(restored.progress(owner).storyBranchesCompleted,1);
  await assert.rejects(restored.turn(sibling,session.id,'A'),/UNKNOWN_CONVERSATION/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
