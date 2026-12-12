// Managed, offline-first family workspace. No credential file or live restore.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,mkdir,open,readFile,readdir,realpath} from 'node:fs/promises';
import {basename,dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DEFAULT_STATE_FILES} from './release-preflight.mjs';
import {createOfflineBackup,verifyOfflineBackup,stageOfflineRestore} from './offline-state-backup.mjs';
import {acquireWriterLease} from './single-writer-lease.mjs';
import {inspectWriterLease} from './inspect-writer-lease.mjs';

const appDir=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const markerName='alex-workspace.json';
const manifest={schemaVersion:'alex.dev/local-workspace/v1',mode:'local-offline'};
const fail=code=>{throw Error(code);};
const backupName=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
async function privateDir(path){
 const st=await lstat(path);
 if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)!==0||
  (typeof process.getuid==='function'&&st.uid!==process.getuid()))
  fail('ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE');
}
async function exists(path){
 try{await lstat(path);return true;}
 catch(error){if(error?.code==='ENOENT')return false;throw error;}
}
async function childPath(path){
 const full=resolve(path);
 if(full===dirname(full))fail('ALEX_LOCAL_INVALID_WORKSPACE');
 const parent=await realpath(dirname(full));
 return join(parent,basename(full));
}
async function createLayout(path){
 const root=await childPath(path);
 try{await mkdir(root,{mode:0o700});}
 catch(error){if(error?.code==='EEXIST')fail('ALEX_LOCAL_WORKSPACE_EXISTS');throw error;}
 await mkdir(join(root,'state'),{mode:0o700});
 await mkdir(join(root,'backups'),{mode:0o700});
 return root;
}
async function markReady(root){
 const file=await open(join(root,markerName),'wx',0o600);
 try{await file.writeFile(JSON.stringify(manifest)+'\n');await file.sync();}
 finally{await file.close();}
}
async function loadLayout(path){
 const root=await childPath(path);
 await privateDir(root);
 const marker=join(root,markerName),state=join(root,'state'),backups=join(root,'backups');
 const st=await lstat(marker);
 if(!st.isFile()||st.isSymbolicLink()||st.size>1024||(st.mode&0o077)!==0||
  (typeof process.getuid==='function'&&st.uid!==process.getuid()))
  fail('ALEX_LOCAL_INVALID_WORKSPACE');
 let value;
 try{value=JSON.parse(await readFile(marker,'utf8'));}catch{fail('ALEX_LOCAL_INVALID_WORKSPACE');}
 if(value?.schemaVersion!==manifest.schemaVersion||value.mode!==manifest.mode||
  Object.keys(value).length!==2)fail('ALEX_LOCAL_INVALID_WORKSPACE');
 await privateDir(state);await privateDir(backups);
 return {root,state,backups};
}
function makeBackupPath(layout,name){
 if(typeof name!=='string'||!backupName.test(name))fail('ALEX_LOCAL_INVALID_BACKUP_NAME');
 return join(layout.backups,name);
}
async function listBackups(layout){
 const entries=await readdir(layout.backups,{withFileTypes:true});
 const backups=[];
 let ignoredEntries=0;
 for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name,'en'))){
  if(!entry.isDirectory()||!backupName.test(entry.name)){ignoredEntries++;continue;}
  const directory=makeBackupPath(layout,entry.name);
  try{await privateDir(directory);}
  catch(error){
   if(error.code==='ENOENT'||error.message==='ALEX_LOCAL_DIRECTORY_MUST_BE_OWNED_AND_PRIVATE'){
    ignoredEntries++;continue;
   }
   throw error;
  }
  let status='manifest-present',manifestModifiedAt=null;
  try{
   const info=await lstat(join(directory,'backup-manifest.json'));
   if(info.isFile()&&!info.isSymbolicLink())manifestModifiedAt=info.mtime.toISOString();
   else status='manifest-unavailable';
  }catch(error){
   if(error.code!=='ENOENT')throw error;
   status='manifest-missing';
  }
  backups.push({name:entry.name,status,manifestModifiedAt});
 }
 // Discovery is not integrity verification and does not read family files.
 return {status:'backup-inventory',readOnly:true,integrityVerified:false,backups,ignoredEntries};
}
async function withOperation(layout,task){
 const lease=await acquireWriterLease(join(layout.root,'.alex-local-operation.lock'));
 try{return await task();}
 finally{await lease.release();}
}
function requestedConversationRetention(value=process.env.ALEX_CONVERSATION_PERSIST??'0'){
 if(value==='0')return 'process-only';
 if(value==='1')return 'workspace-conversations-and-progress';
 return 'invalid';
}
function parentPasswordStatus(value=process.env.ALEX_PARENT_PASSWORD){
 if(value===undefined||value==='')return 'missing';
 return value.length<12?'too-short':'configured';
}
function serverEnv(layout,port){
 const password=process.env.ALEX_PARENT_PASSWORD;
 if(parentPasswordStatus(password)!=='configured')fail('ALEX_LOCAL_PARENT_PASSWORD_MIN_12');
 const persistent=process.env.ALEX_CONVERSATION_PERSIST??'0';
 if(requestedConversationRetention(persistent)==='invalid')fail('ALEX_LOCAL_INVALID_PERSISTENCE_MODE');
 // Whitelist explicit settings. Do not inherit provider credentials, NODE_OPTIONS,
 // production file overrides or a browser/ROS/robot runtime from the caller.
 return {
  AUTH_MODE:'local',HOST:'127.0.0.1',PORT:String(port),ALEX_PARENT_PASSWORD:password,
  ALEX_MANAGED_LOCAL_LAUNCHER:'1',
  ALEX_CONVERSATION_PERSIST:persistent,ALEX_CHAT_PROVIDER:'offline',
  ALEX_PLAN_PROVIDER:'rules',AGENT_PROVIDER:'rules',
  ALEX_AUDIO_PROVIDER:'disabled',ALEX_REALTIME_PROVIDER:'disabled',ALEX_SPEECH_STREAM_PROVIDER:'disabled',
  ALEX_SERVER_LOCK_FILE:join(layout.state,'.alex-writer.lock'),
  ...Object.fromEntries(Object.entries(DEFAULT_STATE_FILES).map(([key,name])=>[key,join(layout.state,name)]))
 };
}
async function launch(layout,port){
 if(!await exists(join(appDir,'dist','index.js')))fail('ALEX_LOCAL_BUILD_REQUIRED_RUN_NPM_BUILD');
 const env=serverEnv(layout,port);
 return withOperation(layout,async()=>{
  // File creators in legacy stores inherit this restrictive mask.
  const oldMask=process.umask(0o077);
  let child;
  try{child=spawn(process.execPath,[join(appDir,'scripts','server.mjs')],
   {cwd:appDir,env,
    // On Unix the launcher alone receives terminal group signals. The
    // attached IPC channel, not the terminal, owns the server's lifecycle.
    detached:process.platform!=='win32',stdio:['inherit','inherit','inherit','ipc']});}
  finally{process.umask(oldMask);}
  const stop=()=>{
   // An OS signal can kill the child before it installs signal handlers.
   // Disconnect remains visible even when requested during initialization.
   if(child.connected)child.disconnect();
  };
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
   const [code]=await once(child,'exit');
   return code??1;
  }finally{
   process.off('SIGINT',stop);process.off('SIGTERM',stop);
  }
 });
}
const overlaps=(a,b)=>a===b||a.startsWith(b+sep)||b.startsWith(a+sep);
async function recoverWorkspace(backup,target){
 await privateDir(backup);
 if(overlaps(backup,target))fail('ALEX_LOCAL_OVERLAPPING_WORKSPACE');
 // Validate the source before reserving a destination. The new workspace is
 // not startable until the independent copy-and-verify step completes.
 await verifyOfflineBackup({directory:backup});
 const output=await createLayout(target);
 const staged=await stageOfflineRestore({directory:backup,targetDir:join(output,'state')});
 await markReady(output);
 return {status:'restored-to-new-workspace',workspace:output,stagingOnly:true,
  productionRestored:false,files:staged.files,snapshotId:staged.snapshotId};
}
async function main(argv){
 const [action,rootArg,second,third]=argv;
 const lengths={init:[2],check:[2],start:[2,3],backups:[2],backup:[3],'backup-to':[3],verify:[3],restore:[4],'restore-from':[3]};
 if(!Object.hasOwn(lengths,action)||!lengths[action].includes(argv.length)||argv.some(v=>!v))
  fail('Usage: local-workspace init|check|backups ROOT; start ROOT [PORT]; backup|verify ROOT NAME; backup-to ROOT NEW_BACKUP_DIR; restore ROOT NAME NEW_ROOT; restore-from BACKUP_DIR NEW_ROOT');
 if(action==='init'){
  const root=await createLayout(rootArg);
  await markReady(root);
  return {status:'initialized',workspace:root,offlineOnly:true,credentialsWritten:false};
 }
 if(action==='restore-from')return recoverWorkspace(await childPath(rootArg),await childPath(second));
 const layout=await loadLayout(rootArg);
 if(action==='check'){
  const [buildPresent,operationLock,stateWriterLock]=await Promise.all([
   exists(join(appDir,'dist','index.js')),
   inspectWriterLease(join(layout.root,'.alex-local-operation.lock')),
   inspectWriterLease(join(layout.state,'.alex-writer.lock')),
  ]);
  const conversationRetentionForNextStart=requestedConversationRetention();
  const parentPasswordForNextStart=parentPasswordStatus();
  const locks=[operationLock,stateWriterLock];
  const lockNeedsReview=locks.some(lock=>lock.status!=='absent'&&lock.processState!=='responsive');
  const launchStatus=lockNeedsReview?'lock-review-required':
   locks.some(lock=>lock.status!=='absent')?'lock-held':
   !buildPresent?'build-missing':conversationRetentionForNextStart==='invalid'?
   'invalid-retention-config':parentPasswordForNextStart!=='configured'?'parent-password-required':'ready';
  return {status:'workspace-ready',workspace:layout.root,offlineOnly:true,
   nodeVersion:process.versions.node,buildPresent,
   operationLockPresent:operationLock.status!=='absent',
   stateWriterLockPresent:stateWriterLock.status!=='absent',
   launchStatus,operationLock,stateWriterLock,conversationRetentionForNextStart,parentPasswordForNextStart,readOnly:true};
 }
 if(action==='start'){
  const requestedPort=second??'0';
  if(!/^\d{1,5}$/.test(requestedPort)||Number(requestedPort)>65535)fail('ALEX_LOCAL_INVALID_PORT');
  process.exitCode=await launch(layout,Number(requestedPort));
  return;
 }
 if(action==='backups')return listBackups(layout);
 if(action==='backup-to'){
  const destination=await childPath(second);
  if(overlaps(layout.root,destination))fail('ALEX_LOCAL_OVERLAPPING_WORKSPACE');
  await privateDir(dirname(destination));
  return withOperation(layout,()=>
   createOfflineBackup({sourceDir:layout.state,destinationDir:destination}));
 }
 const backup=makeBackupPath(layout,second);
 if(action==='verify'){
  await privateDir(backup);
  return verifyOfflineBackup({directory:backup});
 }
 if(action==='backup')return withOperation(layout,()=>
  createOfflineBackup({sourceDir:layout.state,destinationDir:backup}));
 const target=await childPath(third);
 if(overlaps(layout.root,target))fail('ALEX_LOCAL_OVERLAPPING_WORKSPACE');
 return recoverWorkspace(backup,target);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const result=await main(process.argv.slice(2));
  if(result)console.log(JSON.stringify(result,null,2));
 }catch(error){console.error(error.message);process.exitCode=1;}
}
