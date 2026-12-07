import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod,lstat,mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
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
async function boot(workspace,extraEnv={}){
 const child=spawn(process.execPath,[entry,'start',workspace,'0'],{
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
