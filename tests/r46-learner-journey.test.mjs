import test from 'node:test';
import assert from 'node:assert/strict';
import {projectLearnerJourney} from '../scripts/learner-journey.mjs';
const A='profile-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B='profile-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const principal='learner:'+A;
const base=()=>({principal,sessions:[],plans:[],progress:{byCourse:{}}});
test('R46 空学习者历史不构成已完成任务，更不代表设备安全验收',()=>{
 const report=projectLearnerJourney(base());
 assert.equal(report.recentSessionId,null);
 assert.equal(report.nextCourseId,null);
 assert.equal(report.completedTextExercises,0);
 assert.equal(report.deviceControlAllowed,false);
 assert.equal(report.audioEvidenceVerified,false);
 assert.equal(report.physicalMovementVerified,false);
 assert.equal(report.readOnly,true);
});
test('R46 按真实文字证据计算剩余目标，保留近期可恢复会话 ID',()=>{
 const data={...base(),sessions:[
  {id:'older',mode:'english',updatedAt:'2026-01-01T00:00:00Z',turns:3},
  {id:'newer',mode:'english',updatedAt:'2026-03-01T00:00:00Z',turns:4}],
  plans:[{profileId:A,courseId:'english.a1.intro',status:'active',targetCompletions:3}],
  progress:{byCourse:{'english.a1.intro':2}}};
 const r=projectLearnerJourney(data);
 assert.equal(r.recentSessionId,'newer');
 assert.equal(r.nextCourseId,'english.a1.intro');
 assert.equal(r.plans[0].remaining,1);
 assert.equal(r.completedTextExercises,2);
 assert.ok(!JSON.stringify(r).includes('transcript'));
});
test('R46 已达标或暂停计划不能错误推荐继续学习',()=>{
 const data={...base(),plans:[
  {profileId:A,courseId:'english.a1.intro',status:'active',targetCompletions:2},
  {profileId:A,courseId:'story.library.choice',status:'paused',targetCompletions:3}],
  progress:{byCourse:{'english.a1.intro':3}}};
 const r=projectLearnerJourney(data);
 assert.equal(r.nextCourseId,null);
 assert.equal(r.plans[0].goalReached,true);
 assert.equal(r.plans[0].remaining,0);
});
test('R46 拒绝跨孩子计划与非独立儿童访问',()=>{
 assert.throws(()=>projectLearnerJourney({...base(),principal:'child'}),
  /INVALID_LEARNER_JOURNEY/);
 assert.throws(()=>projectLearnerJourney({...base(),plans:[
  {profileId:B,courseId:'english.a1.intro',status:'active',targetCompletions:1}]}),
  /LEARNER_JOURNEY_SCOPE_MISMATCH/);
});
test('R46 不允许凭无效进度生成正向学习结果',()=>{
 assert.throws(()=>projectLearnerJourney({...base(),plans:[
  {profileId:A,courseId:'english.a1.intro',status:'active',targetCompletions:2}],
  progress:{byCourse:{'english.a1.intro':-1}}}),/INVALID_LEARNER_JOURNEY/);
});

test('R104 未布置的课程也计入总次数，计划仍只统计自己的课程',()=>{
 const data={...base(),
  plans:[{profileId:A,courseId:'english.a1.intro',status:'active',targetCompletions:3}],
  progress:{byCourse:{'english.a1.intro':2,'science.light.shadows':1,'story.garden.lantern':1}}};
 const r=projectLearnerJourney(data);
 assert.equal(r.completedTextExercises,4);
 assert.equal(r.plans[0].completed,2);
 assert.equal(r.plans[0].remaining,1);
 assert.equal(r.nextCourseId,'english.a1.intro');
 assert.equal(projectLearnerJourney({...data,plans:[]}).completedTextExercises,4);
});

test('R104 未布置课程也必须提供有效且有界的练习计数',()=>{
 for(const value of [-1,1.5,'2',Number.MAX_SAFE_INTEGER]){
  assert.throws(()=>projectLearnerJourney({...base(),
   progress:{byCourse:{a:2,b:value}}}),/INVALID_LEARNER_JOURNEY/);
 }
});

test('R106 推荐恢复指向最新尚未完成的同一课程，不指向更晚的其他课程',()=>{
 const data={...base(),
  plans:[{profileId:A,courseId:'english.a1.cafe',status:'active',targetCompletions:2}],
  progress:{byCourse:{'english.a1.cafe':1}},
  sessions:[
   {id:'other',mode:'story',updatedAt:'2026-01-04',turns:2,unfinishedCourseId:'story.garden.lantern'},
   {id:'finished',mode:'english',updatedAt:'2026-01-03',turns:3},
   {id:'continue',mode:'english',updatedAt:'2026-01-02',turns:1,unfinishedCourseId:'english.a1.cafe'}]};
 const r=projectLearnerJourney(data);
 assert.equal(r.recentSessionId,'other');
 assert.equal(r.nextCourseId,'english.a1.cafe');
 assert.equal(r.nextCourseSessionId,'continue');
 assert.ok(!r.sessions.some(s=>Object.hasOwn(s,'unfinishedCourseId')));
 assert.equal(projectLearnerJourney({...data,sessions:data.sessions.slice(0,2)}).nextCourseSessionId,null);
 assert.equal(projectLearnerJourney({...data,progress:{byCourse:{'english.a1.cafe':2}}}).nextCourseSessionId,null);
});
