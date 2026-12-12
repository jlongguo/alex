import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {watch} from 'node:fs';
import {chmod,cp,lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
const cwd=resolve(import.meta.dirname,'..');
const entry=join(cwd,'scripts','local-workspace.mjs');
const password='only-test-alex-family-password';
const env={...process.env,ALEX_PARENT_PASSWORD:password,ALEX_CONVERSATION_PERSIST:'0'};
const invoke=(...args)=>run(process.execPath,[entry,...args],{cwd,env,timeout:5000});
const json=async(...args)=>JSON.parse((await invoke(...args)).stdout);
const absent=async file=>assert.rejects(lstat(file),{code:'ENOENT'});
async function boot(workspace,extraEnv={},portArg=['0']){
 const child=spawn(process.execPath,[entry,'start',workspace,...portArg],{
  cwd,env:{...env,...extraEnv},stdio:['ignore','pipe','pipe']});
 let output='',errors='';
 return new Promise((resolve,reject)=>{
  const ready=setTimeout(()=>{child.kill('SIGTERM');reject(Error('r91 service startup timed out '+errors));},8000);
  child.stderr.on('data',chunk=>{errors+=chunk;});
  child.stdout.on('data',chunk=>{
   output+=chunk;
   const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);
   if(match){clearTimeout(ready);resolve({child,base:match[0],logs:()=>output+errors});}
  });
  child.once('error',err=>{clearTimeout(ready);reject(err);});
  child.once('exit',code=>{clearTimeout(ready);reject(Error('r91 service exited '+code+' '+errors));});
 });
}
async function stop(booted){
 if(!booted||booted.child.exitCode!==null)return;
 const ended=once(booted.child,'exit');
 booted.child.kill('SIGTERM');
 assert.equal((await ended)[0],0);
}
async function post(base,path,data,cookie){
 const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',
  ...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(data)});
 return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
}

test('R91 local CLI initializes, authenticates, backs up, verifies and runs a restored second instance',
 {timeout:30000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r91-'));
 const root=join(temp,'live'),restored=join(temp,'recovered'),external=join(temp,'outside.json');
 let live,clone;
 try{
  assert.equal((await json('init',root)).credentialsWritten,false);
  assert.equal((await lstat(root)).mode&0o077,0);
  assert.equal((await json('check',root)).buildPresent,true);
  assert.doesNotMatch(await readFile(join(root,'alex-workspace.json'),'utf8'),new RegExp(password));
  await assert.rejects(invoke('init',root),/ALEX_LOCAL_WORKSPACE_EXISTS/);
  live=await boot(root,{AUTH_MODE:'demo',HOST:'0.0.0.0',STATE_FILE:external,ALEX_CHAT_PROVIDER:'compatible'});
  const home=await fetch(live.base+'/');
  assert.equal(home.status,200);
  assert.match(await home.text(),/id="onboarding-form"/);
  assert.equal((await fetch(live.base+'/api/profiles')).status,401);
  const login=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(login.status,200);
  const created=await post(live.base,'/api/profiles',{nickname:'R91 fixture',ageBand:'6-8',interests:[]},login.cookie);
  assert.equal(created.status,200);
  const profileId=created.data.profile.id;
  const learner=await post(live.base,'/api/learners/set-pin',{profileId,pin:'420511'},login.cookie);
  assert.equal(learner.status,200);
  const code=learner.data.learner.code;
  assert.doesNotMatch(live.logs(),new RegExp(password+'|420511'));
  await assert.rejects(invoke('backup',root,'while-started'),/ALEX_INSTANCE_ALREADY_RUNNING/);
  await stop(live);live=null;
  await absent(external);

  const snapshot=await json('backup',root,'local-test');
  assert.ok(snapshot.files>=2);
  assert.equal((await json('verify',root,'local-test')).status,'verified');
  await assert.rejects(invoke('backup',root,'local-test'),/EEXIST/);
  const before=await readFile(join(root,'state','profiles.json'),'utf8');
  assert.equal((await json('restore',root,'local-test',restored)).productionRestored,false);
  await assert.rejects(invoke('restore',root,'local-test',root),/ALEX_LOCAL_OVERLAPPING_WORKSPACE/);
  await assert.rejects(invoke('restore',root,'local-test',restored),/ALEX_LOCAL_WORKSPACE_EXISTS/);
  assert.equal(await readFile(join(root,'state','profiles.json'),'utf8'),before);

  clone=await boot(restored);
  const restoredChild=await post(clone.base,'/api/auth/login',{role:'learner',code,secret:'420511'});
  assert.equal(restoredChild.status,200);
  const restoredParent=await post(clone.base,'/api/auth/login',{role:'parent',secret:password});
  const profiles=await (await fetch(clone.base+'/api/profiles',{headers:{Cookie:restoredParent.cookie}})).json();
  assert.ok(profiles.profiles.some(p=>p.id===profileId&&p.nickname==='R91 fixture'));
  assert.ok((await readdir(join(root,'backups','local-test'))).includes('backup-manifest.json'));
 }finally{
  await stop(live);await stop(clone);
  await rm(temp,{recursive:true,force:true});
 }
});

test('R91 CLI refuses invalid port, broad directories, and unsafe or corrupted restore input',
 {timeout:15000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r91-'));
 const root=join(temp,'private'),target=join(temp,'will-not-exist');
 try{
  await json('init',root);
  await assert.rejects(invoke('start',root,'65536'),/ALEX_LOCAL_INVALID_PORT/);
  await assert.rejects(invoke('backup',root,'../bad'),/ALEX_LOCAL_INVALID_BACKUP_NAME/);
  await chmod(join(root,'backups'),0o755);
  await assert.rejects(invoke('check',root),/ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE/);
  await chmod(join(root,'backups'),0o700);
  await mkdir(join(temp,'external'),{mode:0o700});
  await symlink(join(temp,'external'),join(root,'backups','symlink'));
  await assert.rejects(invoke('verify',root,'symlink'),/ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE/);
  await writeFile(join(root,'state','fixture.json'),'{"version":1}',{mode:0o600});
  await json('backup',root,'snapshot');
  await writeFile(join(root,'backups','snapshot','fixture.json'),'corrupted');
  await assert.rejects(invoke('restore',root,'snapshot',target),/ALEX_BACKUP_FILE_MISMATCH/);
  await absent(target);
 }finally{await rm(temp,{recursive:true,force:true});}
});

test('R95 packaged local CLI keeps completed offline lessons and an unfinished story isolated after restore',
 {timeout:30000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r95-'));
 const root=join(temp,'live'),restored=join(temp,'recovered');
 const persistence={ALEX_CONVERSATION_PERSIST:'1'};
 let live,clone;
 const progress=(base,cookie)=>fetch(base+'/api/companion/progress?scope=self',{headers:{Cookie:cookie}});
 const journey=async(base,cookie)=>{
  const response=await fetch(base+'/api/learning/journey',{headers:{Cookie:cookie}});
  assert.equal(response.status,200);
  return (await response.json()).report;
 };
 const turn=(base,cookie,id,text)=>post(base,'/api/companion/turn',{id,text},cookie);
 const login=(base,code,pin)=>post(base,'/api/auth/login',{role:'learner',code,secret:pin});
 try{
  await json('init',root);
  live=await boot(root,persistence);
  const parent=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(parent.status,200);
  async function makeLearner(nickname,pin){
   const profile=await post(live.base,'/api/profiles',{nickname,ageBand:'6-8',interests:[]},parent.cookie);
   assert.equal(profile.status,200);
   const credential=await post(live.base,'/api/learners/set-pin',{profileId:profile.data.profile.id,pin},parent.cookie);
   assert.equal(credential.status,200);
   const code=credential.data.learner.code;
   const session=await login(live.base,code,pin);
   assert.equal(session.status,200);
   return {code,pin,cookie:session.cookie};
  }
  const child=await makeLearner('Course fixture A','420522');
  const sibling=await makeLearner('Course fixture B','420533');
  const catalog=[
   ['learning.english','english.a1.cafe',['I’d like some tea, please.','For here, please.','How much is it?']],
   ['quiz.science','science.light.shadows',['B','A','B']],
   ['story.interactive','story.garden.lantern',['B','A','B']],
  ];
  let story;
  for(const [skill,lessonId,answers] of catalog){
   const open=await post(live.base,'/api/skills/invoke',{id:skill,lessonId},child.cookie);
   assert.equal(open.status,200);
   const id=open.data.session.id;
   const rejected=await turn(live.base,child.cookie,id,'无效');
   assert.equal(rejected.status,200);
   assert.equal(rejected.data.session.step,0);
   assert.equal(rejected.data.learningEvidence,null);
   const unfinished=skill==='story.interactive';
   if(unfinished)story=id;
   const count=unfinished?1:answers.length;
   for(let i=0;i<count;i++){
    const result=await turn(live.base,child.cookie,id,answers[i]);
    assert.equal(result.status,200);
    assert.equal(result.data.source,'offline');
    assert.equal(result.data.session.step,i+1);
    assert.equal(result.data.learningEvidence?.lessonId,i===2?lessonId:undefined);
   }
  }
  assert.ok(story);
  await stop(live);live=null;
  await json('backup',root,'course-review');
  assert.equal((await json('verify',root,'course-review')).status,'verified');
  await json('restore',root,'course-review',restored);
  clone=await boot(restored,persistence);
  const a=await login(clone.base,child.code,child.pin);
  const b=await login(clone.base,sibling.code,sibling.pin);
  assert.equal(a.status,200);
  assert.equal(b.status,200);
  const before=await progress(clone.base,a.cookie);
  assert.equal(before.status,200);
  assert.deepEqual((await before.json()).progress.byCourse,{'english.a1.cafe':1,'science.light.shadows':1});
  const childJourney=await journey(clone.base,a.cookie);
  assert.deepEqual(childJourney.plans,[]);
  assert.equal(childJourney.completedTextExercises,2,'自主完成的两门课程在恢复后也应计入总进度');
  const readDenied=await fetch(clone.base+'/api/companion/session?id='+encodeURIComponent(story),
   {headers:{Cookie:b.cookie}});
  assert.equal(readDenied.status,400);
  const denied=await turn(clone.base,b.cookie,story,'A');
  assert.equal(denied.status,400);
  const resumed=await turn(clone.base,a.cookie,story,'A');
  assert.equal(resumed.status,200);
  assert.equal(resumed.data.session.step,2);
  assert.match(resumed.data.assistant.text,/大树/);
  const ending=await turn(clone.base,a.cookie,story,'B');
  assert.equal(ending.status,200);
  assert.equal(ending.data.source,'offline');
  assert.equal(ending.data.learningEvidence.lessonId,'story.garden.lantern');
  const after=await progress(clone.base,a.cookie);
  assert.equal(after.status,200);
  assert.deepEqual((await after.json()).progress.byCourse,{
   'english.a1.cafe':1,'science.light.shadows':1,'story.garden.lantern':1,
  });
  const isolated=await progress(clone.base,b.cookie);
  assert.equal(isolated.status,200);
  assert.deepEqual((await isolated.json()).progress.byCourse,{});
  assert.equal((await journey(clone.base,a.cookie)).completedTextExercises,3);
  assert.equal((await journey(clone.base,b.cookie)).completedTextExercises,0);
 }finally{
  await stop(live);await stop(clone);
  await rm(temp,{recursive:true,force:true});
 }
});


test('R96 local CLI recovers from an occupied port and starts with a system-selected port',
 {timeout:20000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r96-'));
 const root=join(temp,'family');
 const blocker=createServer((_req,res)=>res.end('unrelated local service'));
 let live;
 try{
  const listening=once(blocker,'listening');
  blocker.listen(0,'127.0.0.1');
  await listening;
  const port=blocker.address().port;
  await json('init',root);
  await assert.rejects(invoke('start',root,String(port)),error=>{
   assert.equal(error.code,1);
   assert.match(error.stderr,/ALEX_SERVER_PORT_IN_USE/);
   assert.doesNotMatch(error.stdout,/Home Agent OS ready/);
   return true;
  });
  let checked=await json('check',root);
  assert.equal(checked.operationLockPresent,false);
  assert.equal(checked.stateWriterLockPresent,false);
  assert.equal(await (await fetch('http://127.0.0.1:'+port)).text(),'unrelated local service');
  live=await boot(root,{},[]);
  assert.notEqual(Number(new URL(live.base).port),port);
  const login=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(login.status,200);
  await stop(live);live=null;
  checked=await json('check',root);
  assert.equal(checked.operationLockPresent,false);
  assert.equal(checked.stateWriterLockPresent,false);
 }finally{
  await stop(live);
  if(blocker.listening)await new Promise(resolve=>blocker.close(resolve));
  await rm(temp,{recursive:true,force:true});
 }
});

test('R98 local CLI discovers backup names without reading or certifying their contents',
 {timeout:15000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r98-'));
 const root=join(temp,'family'),backups=join(root,'backups');
 try{
  await json('init',root);
  assert.deepEqual((await json('backups',root)).backups,[]);
  await writeFile(join(root,'state','fixture.json'),'{"fixture":"never-echo-this"}',{mode:0o600});
  const snapshot=await json('backup',root,'ready');
  await mkdir(join(backups,'unfinished'),{mode:0o700});
  await mkdir(join(backups,'unavailable'),{mode:0o700});
  await mkdir(join(backups,'unavailable','backup-manifest.json'),{mode:0o700});
  await mkdir(join(backups,'not-private'),{mode:0o755});
  await chmod(join(backups,'not-private'),0o755);
  await symlink(join(backups,'ready'),join(backups,'alias'));
  await writeFile(join(backups,'scratch.txt'),'unrelated');
  const before=await readdir(backups);
  const listed=await invoke('backups',root);
  const result=JSON.parse(listed.stdout);
  assert.equal(result.readOnly,true);
  assert.equal(result.integrityVerified,false);
  assert.equal(result.ignoredEntries,3);
  assert.deepEqual(result.backups.map(({name,status})=>[name,status]),[
   ['ready','manifest-present'],['unavailable','manifest-unavailable'],['unfinished','manifest-missing'],
  ]);
  assert.ok(Number.isFinite(Date.parse(result.backups[0].manifestModifiedAt)));
  assert.equal(result.backups[1].manifestModifiedAt,null);
  assert.equal(result.backups[2].manifestModifiedAt,null);
  assert.doesNotMatch(listed.stdout,/never-echo-this|fixture\.json|snapshotId|sha256/);
  assert.deepEqual(await readdir(backups),before);
  assert.equal((await json('verify',root,'ready')).snapshotId,snapshot.snapshotId);
  await writeFile(join(backups,'ready','fixture.json'),'changed');
  assert.equal((await json('backups',root)).backups[0].status,'manifest-present');
  await assert.rejects(invoke('verify',root,'ready'),/ALEX_BACKUP_FILE_MISMATCH/);
 }finally{
  await rm(temp,{recursive:true,force:true});
 }
});

test('R103 writes a private independent backup and recovers it without the original workspace',
 {timeout:30000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r103-'));
 const root=join(temp,'original'),archived=join(temp,'saved backup'),target=join(temp,'new-family');
 const rejected=join(temp,'must-not-create'),bad=join(temp,'corrupt-backup');
 let live,clone;
 try{
  await json('init',root);
  live=await boot(root);
  const parent=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(parent.status,200);
  const profile=await post(live.base,'/api/profiles',
   {nickname:'Recovery fixture',ageBand:'6-8',interests:[]},parent.cookie);
  assert.equal(profile.status,200);
  const profileId=profile.data.profile.id;
  const pin='402611';
  const learner=await post(live.base,'/api/learners/set-pin',{profileId,pin},parent.cookie);
  assert.equal(learner.status,200);
  await assert.rejects(invoke('backup-to',root,archived),/ALEX_INSTANCE_ALREADY_RUNNING/);
  await absent(archived);
  await stop(live);live=null;

  const shared=join(temp,'shared');
  await mkdir(shared,{mode:0o755});
  await chmod(shared,0o755);
  await assert.rejects(invoke('backup-to',root,join(shared,'copy')),
   /ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE/);
  await absent(join(shared,'copy'));
  const internal=join(root,'backups','not-independent');
  await assert.rejects(invoke('backup-to',root,internal),/ALEX_LOCAL_OVERLAPPING_WORKSPACE/);
  await absent(internal);
  await symlink(join(root,'backups'),join(temp,'internal-alias'));
  await assert.rejects(invoke('backup-to',root,join(temp,'internal-alias','not-independent')),
   /ALEX_LOCAL_OVERLAPPING_WORKSPACE/);
  await absent(internal);

  const snapshot=await json('backup-to',root,archived);
  assert.equal(snapshot.verified.status,'verified');
  assert.equal((await lstat(archived)).mode&0o777,0o700);
  for(const name of await readdir(archived))
   assert.equal((await lstat(join(archived,name))).mode&0o777,0o600);
  const manifestBefore=await readFile(join(archived,'backup-manifest.json'));
  await assert.rejects(invoke('backup-to',root,archived),/EEXIST/);
  assert.deepEqual(await readFile(join(archived,'backup-manifest.json')),manifestBefore);
  assert.deepEqual(await readdir(join(root,'backups')),[]);
  await rename(root,join(temp,'disconnected'));
  await absent(root);
  const originalNames=(await readdir(archived)).sort();
  const originalBytes=await Promise.all(originalNames.map(name=>readFile(join(archived,name))));

  await cp(archived,bad,{recursive:true});
  const profilePath=join(bad,'profiles.json');
  const corrupted=await readFile(profilePath);
  corrupted[0]^=1;
  await writeFile(profilePath,corrupted);
  await assert.rejects(invoke('restore-from',bad,rejected),/ALEX_BACKUP_FILE_MISMATCH/);
  await absent(rejected);
  await chmod(bad,0o755);
  await assert.rejects(invoke('restore-from',bad,rejected),/ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE/);
  await absent(rejected);
  await symlink(archived,join(temp,'linked-backup'));
  await assert.rejects(invoke('restore-from',join(temp,'linked-backup'),rejected),
   /ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE/);
  await absent(rejected);
  await assert.rejects(invoke('restore-from',archived,join(archived,'nested')),
   /ALEX_LOCAL_OVERLAPPING_WORKSPACE/);

  const recovered=await json('restore-from',archived,target);
  assert.equal(recovered.snapshotId,snapshot.snapshotId);
  assert.equal(recovered.productionRestored,false);
  assert.equal((await json('check',target)).status,'workspace-ready');
  await assert.rejects(invoke('restore-from',archived,target),/ALEX_LOCAL_WORKSPACE_EXISTS/);
  assert.deepEqual((await readdir(archived)).sort(),originalNames);
  assert.deepEqual(await Promise.all(originalNames.map(name=>readFile(join(archived,name)))),originalBytes);

  clone=await boot(target);
  const child=await post(clone.base,'/api/auth/login',{role:'learner',code:learner.data.learner.code,secret:pin});
  assert.equal(child.status,200);
  const owner=await post(clone.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(owner.status,200);
  const profiles=await fetch(clone.base+'/api/profiles',{headers:{Cookie:owner.cookie}});
  assert.equal(profiles.status,200);
  assert.ok((await profiles.json()).profiles.some(p=>p.id===profileId&&p.nickname==='Recovery fixture'));
 }finally{
  await stop(live);await stop(clone);
  await rm(temp,{recursive:true,force:true});
 }
});

test('R108 local check distinguishes live process and leftover writer lock after a crash',
 {timeout:25000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r108-'));
 const root=join(temp,'fixture');
 let live;
 try{
  await json('init',root);
  assert.equal((await json('check',root)).launchStatus,'ready');
  live=await boot(root);
  const during=await json('check',root);
  assert.equal(during.launchStatus,'lock-held');
  assert.equal(during.operationLock.processState,'responsive');
  assert.equal(during.stateWriterLock.processState,'responsive');
  assert.equal(during.operationLock.pid,live.child.pid);
  const writer=join(root,'state','.alex-writer.lock');
  const before=await readFile(writer,'utf8');
  const owned=JSON.parse(before);
  assert.equal(owned.pid,during.stateWriterLock.pid);
  // Only stop the real server child created by this disposable fixture.
  const {stdout}=await run('ps',['-o','ppid=','-p',String(owned.pid)]);
  assert.equal(Number(stdout.trim()),live.child.pid);
  const stopped=once(live.child,'exit');
  process.kill(owned.pid,'SIGKILL');
  assert.equal((await stopped)[0],1);
  live=null;
  const later=await json('check',root);
  assert.equal(later.launchStatus,'lock-review-required');
  assert.equal(later.operationLockPresent,false);
  assert.equal(later.stateWriterLockPresent,true);
  assert.equal(later.stateWriterLock.processState,'not-found');
  assert.equal(later.readOnly,true);
  assert.doesNotMatch(JSON.stringify(later),new RegExp(owned.nonce));
  await assert.rejects(invoke('start',root),/ALEX_INSTANCE_ALREADY_RUNNING/);
  assert.equal(await readFile(writer,'utf8'),before);
  const link=join(root,'.alex-local-operation.lock');
  await symlink(join(temp,'missing'),link);
  const unsafe=await json('check',root);
  assert.equal(unsafe.operationLock.status,'invalid');
  assert.equal(unsafe.launchStatus,'lock-review-required');
  assert.equal((await lstat(link)).isSymbolicLink(),true);
 }finally{
  await stop(live);
  await rm(temp,{recursive:true,force:true});
 }
});

test('R109 default local mode backs up profiles without conversation text or learning evidence',
 {timeout:30000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r109-'));
 const root=join(temp,'family'),backup=join(temp,'backup'),recovered=join(temp,'recovered');
 let live,clone;
 try{
  await json('init',root);
  assert.equal((await json('check',root)).conversationRetentionForNextStart,'process-only');
  const next=JSON.parse((await run(process.execPath,[entry,'check',root],{
   cwd,env:{...env,ALEX_CONVERSATION_PERSIST:'1'},timeout:5000})).stdout);
  assert.equal(next.conversationRetentionForNextStart,'workspace-conversations-and-progress');
  live=await boot(root);
  const parent=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  const profile=await post(live.base,'/api/profiles',{
   nickname:'Memory-only fixture',ageBand:'6-8',interests:[]},parent.cookie);
  const pin='406109';
  const cred=await post(live.base,'/api/learners/set-pin',{profileId:profile.data.profile.id,pin},parent.cookie);
  assert.equal(cred.status,200);
  const login=base=>post(base,'/api/auth/login',{role:'learner',code:cred.data.learner.code,secret:pin});
  const a=await login(live.base);
  assert.equal(a.status,200);
  const lesson=await post(live.base,'/api/skills/invoke',
   {id:'quiz.science',lessonId:'science.light.shadows'},a.cookie);
  for(const text of ['B','A','B']){
   const turn=await post(live.base,'/api/companion/turn',{id:lesson.data.session.id,text},a.cookie);
   assert.equal(turn.status,200);
  }
  const journey=async(base,cookie)=>{
   const res=await fetch(base+'/api/learning/journey',{headers:{Cookie:cookie}});
   assert.equal(res.status,200);
   return (await res.json()).report;
  };
  assert.equal((await journey(live.base,a.cookie)).completedTextExercises,1);
  await stop(live);live=null;
  await absent(join(root,'state','conversations.json'));
  const snapshot=await json('backup-to',root,backup);
  assert.equal(snapshot.verified.status,'verified');
  const names=await readdir(backup);
  assert.ok(names.includes('profiles.json')&&names.includes('learner-credentials.json'));
  assert.ok(!names.includes('conversations.json'));
  await json('restore-from',backup,recovered);
  clone=await boot(recovered);
  const resumed=await login(clone.base);
  assert.equal(resumed.status,200);
  const after=await journey(clone.base,resumed.cookie);
  assert.equal(after.completedTextExercises,0);
  assert.deepEqual(after.sessions,[]);
 }finally{
  await stop(live);await stop(clone);
  await rm(temp,{recursive:true,force:true});
 }
});

test('R110 local launch preflight agrees with start without exposing parent passwords',
 {timeout:25000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r110-'));
 const root=join(temp,'family');
 const short='short-test';
 let live;
 try{
  await json('init',root);
  const runEnv=(extra,...args)=>run(process.execPath,[entry,...args],{
   cwd,env:{...env,...extra},timeout:5000});
  for(const [value,expected] of [[undefined,'missing'],['','missing'],[short,'too-short']]){
   const extra={ALEX_PARENT_PASSWORD:value};
   const {stdout,stderr}=await runEnv(extra,'check',root);
   const result=JSON.parse(stdout);
   assert.equal(result.launchStatus,'parent-password-required');
   assert.equal(result.parentPasswordForNextStart,expected);
   assert.equal(result.readOnly,true);
   assert.equal(stderr,'');
   assert.equal(stdout.includes(short),false);
   await assert.rejects(runEnv(extra,'start',root),error=>{
    assert.match(error.stderr,/ALEX_LOCAL_PARENT_PASSWORD_MIN_12/);
    assert.equal(error.stderr.includes(short),false);
    return true;
   });
   await absent(join(root,'.alex-local-operation.lock'));
   assert.deepEqual(await readdir(join(root,'state')),[]);
  }
  const boundary='family-test!';
  assert.equal(boundary.length,12);
  const valid=await runEnv({ALEX_PARENT_PASSWORD:boundary},'check',root);
  assert.equal(JSON.parse(valid.stdout).launchStatus,'ready');
  assert.equal(JSON.parse(valid.stdout).parentPasswordForNextStart,'configured');
  assert.equal(valid.stdout.includes(boundary),false);
  live=await boot(root,{ALEX_PARENT_PASSWORD:boundary});
  const login=await post(live.base,'/api/auth/login',{role:'parent',secret:boundary});
  assert.equal(login.status,200);
  const held=await runEnv({ALEX_PARENT_PASSWORD:undefined},'check',root);
  assert.equal(JSON.parse(held.stdout).launchStatus,'lock-held');
  assert.equal(JSON.parse(held.stdout).parentPasswordForNextStart,'missing');
  assert.equal(live.logs().includes(boundary),false);
 }finally{
  await stop(live);
  await rm(temp,{recursive:true,force:true});
 }
});

test('R113 abrupt launcher exit stops its real offline server and releases only the server lease',
 {timeout:20000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r113-launcher-'));
 const root=join(temp,'family'),writer=join(root,'state','.alex-writer.lock');
 let live,serverPid,writerRecord;
 try{
  await json('init',root);
  live=await boot(root);
  assert.equal((await fetch(live.base+'/api/health')).status,200);
  const parent=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  const profile=await post(live.base,'/api/profiles',
   {nickname:'Crash test family',ageBand:'6-8',interests:[]},parent.cookie);
  assert.equal(profile.status,200);
  writerRecord=await readFile(writer,'utf8');
  serverPid=JSON.parse(writerRecord).pid;
  // Obtain and verify the exact fixture child before interrupting its parent.
  const {stdout}=await run('ps',['-o','ppid=','-p',String(serverPid)]);
  assert.equal(Number(stdout.trim()),live.child.pid);
  const op=join(root,'.alex-local-operation.lock'),existing=await readFile(op,'utf8');
  const exited=once(live.child,'exit');
  live.child.kill('SIGKILL');
  assert.deepEqual(await exited,[null,'SIGKILL']);
  const deadline=Date.now()+4000;
  while(Date.now()<deadline){
   try{await lstat(writer);}catch(e){if(e.code==='ENOENT')break;throw e;}
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  await absent(writer);
  await assert.rejects(fetch(live.base+'/api/health',{signal:AbortSignal.timeout(1000)}));
  assert.equal(await readFile(op,'utf8'),existing);
  const check=await json('check',root);
  assert.equal(check.launchStatus,'lock-review-required');
  assert.equal(check.stateWriterLockPresent,false);
  assert.ok((await readFile(join(root,'state','profiles.json'),'utf8')).includes(profile.data.profile.id));
 }finally{
  // Baseline failure cleanup: signal only the orphan whose fixture lease is
  // still present unchanged. Never signal a process simply discovered by name.
  if(serverPid&&await readFile(writer,'utf8').catch(()=>null)===writerRecord){
   try{process.kill(serverPid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
  }else if(live?.child.exitCode===null&&live?.child.signalCode===null){
   await stop(live);
  }
  const stopDeadline=Date.now()+2500;
  while(Date.now()<stopDeadline&&await lstat(writer).then(()=>true,()=>false))
   await new Promise(resolve=>setTimeout(resolve,30));
  await rm(temp,{recursive:true,force:true});
 }
});

test('R114 a rejected startup leaves family data untouched and permits retry after repair',
 {timeout:20000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r114-startup-'));
 const root=join(temp,'family');
 const profilePath=join(root,'state','profiles.json');
 let live;
 try{
  await json('init',root);
  live=await boot(root);
  const parent=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  const created=await post(live.base,'/api/profiles',
    {nickname:'Retry test family',ageBand:'6-8',interests:[]},parent.cookie);
  assert.equal(created.status,200);
  await stop(live);
  live=undefined;
  const saved=await readFile(profilePath,'utf8');
  const invalid=JSON.stringify({...JSON.parse(saved),version:2});
  await writeFile(profilePath,invalid);
  await assert.rejects(invoke('start',root),error=>{
   assert.equal(error.code,1);
   assert.match(error.stderr,/Error: INVALID_PROFILE_FILE/);
   assert.doesNotMatch(error.stdout,/Home Agent OS ready/);
   return true;
  });
  assert.equal(await readFile(profilePath,'utf8'),invalid);
  const preflight=await json('check',root);
  assert.equal(preflight.operationLockPresent,false);
  assert.equal(preflight.stateWriterLockPresent,false);
  // Simulate restoring the known-good fixture, not automatic data repair.
  await writeFile(profilePath,saved);
  live=await boot(root);
  const reLogin=await post(live.base,'/api/auth/login',{role:'parent',secret:password});
  assert.equal(reLogin.status,200);
  const response=await fetch(live.base+'/api/profiles',{headers:{Cookie:reLogin.cookie}});
  assert.equal(response.status,200);
  assert.ok((await response.json()).profiles.some(profile=>profile.id===created.data.profile.id));
 }finally{
  await stop(live);
  await rm(temp,{recursive:true,force:true});
 }
});


test('R115 cancel during managed startup releases leases and allows an immediate restart',
 {timeout:20000},async()=>{
 const temp=await mkdtemp(join(tmpdir(),'alex-r115-early-stop-'));
 const root=join(temp,'family'),state=join(root,'state');
 let live;
 try{
  await json('init',root);
  for(const signal of ['SIGINT','SIGTERM']){
   const controller=new AbortController();
   const watcher=watch(state,{signal:controller.signal});
   let deadline,child;
   try{
    const acquired=new Promise((resolve,reject)=>{
     deadline=setTimeout(()=>reject(Error('no startup writer marker')),4000);
     watcher.on('error',reject);
     watcher.on('change',(_,name)=>{
      if(name==='.alex-writer.lock'){clearTimeout(deadline);resolve();}
     });
    });
    // Separate only this synthetic launch from the test runner before
    // signaling the group, as a terminal Ctrl+C would.
    child=spawn(process.execPath,[entry,'start',root],{
     cwd,env,detached:true,stdio:['ignore','pipe','pipe']});
    child.stdout.resume();
    child.stderr.resume();
    const exited=once(child,'exit');
    await Promise.race([acquired,exited.then(()=>{throw Error('launcher exited before cancellation');})]);
    if(signal==='SIGINT')process.kill(-child.pid,signal);
    else child.kill(signal);
    assert.deepEqual(await exited,[0,null]);
    await absent(join(state,'.alex-writer.lock'));
    await absent(join(root,'.alex-local-operation.lock'));
   }finally{
    clearTimeout(deadline);
    controller.abort();
    if(child&&child.exitCode===null&&child.signalCode===null){
     const closed=once(child,'exit');
     child.kill('SIGKILL');
     await closed;
    }
   }
  }
  live=await boot(root);
  assert.equal((await post(live.base,'/api/auth/login',{role:'parent',secret:password})).status,200);
 }finally{
  await stop(live);
  await rm(temp,{recursive:true,force:true});
 }
});
