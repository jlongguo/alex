import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const script=resolve(import.meta.dirname,'../scripts/offline-state-backup.mjs');
const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:10000});

test('R43 CLI 创建、校验和仅空目录恢复演练全链路执行',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alex-r43-cli-'));
 try{
  const source=join(root,'source'),backup=join(root,'backup'),staging=join(root,'staging');
  await mkdir(source);await mkdir(staging);
  await writeFile(join(source,'state.json'),'{"schemaVersion":1}');
  const create=run('create',source,backup);
  assert.equal(create.status,0,create.stderr);
  const report=JSON.parse(create.stdout);
  assert.equal(report.fullApplicationBackup,false);
  const verify=run('verify',backup);
  assert.equal(verify.status,0,verify.stderr);
  assert.equal(JSON.parse(verify.stdout).files,1);
  const plan=run('restore-plan',backup,staging);
  assert.equal(plan.status,0,plan.stderr);
  assert.equal(JSON.parse(plan.stdout).restored,false);
  const stage=run('restore-stage',backup,staging);
  assert.equal(stage.status,0,stage.stderr);
  assert.equal(JSON.parse(stage.stdout).productionRestored,false);
  assert.equal(await readFile(join(staging,'state.json'),'utf8'),'{"schemaVersion":1}');
  const retry=run('restore-stage',backup,staging);
  assert.notEqual(retry.status,0);
  assert.match(retry.stderr,/ALEX_RESTORE_TARGET_NOT_EMPTY/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('R43 CLI 无效参数失败退出且不抛出未处理堆栈',()=>{
 const r=run('unknown');
 assert.notEqual(r.status,0);
 assert.match(r.stderr,/ALEX_BACKUP_USAGE/);
 assert.equal(r.stdout,'');
});

test('R111 failed copy never verifies or restores as a completed backup',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alex-r111-snapshot-'));
 try{
  const source=join(root,'source'),backup=join(root,'backup'),staging=join(root,'staging');
  const state=join(source,'state.json'),hook=join(root,'inject-source-change.mjs');
  const before='{"fixture":"source-at-start"}',after='{"fixture":"source-was-modified"}';
  await mkdir(source);await mkdir(staging);
  await writeFile(state,before);
  // In a separate CLI process, modify only the synthetic file just before the
  // second read. This deterministically simulates an external writer mid-copy.
  await writeFile(hook,`
    import {createRequire,syncBuiltinESMExports} from 'node:module';
    const fs=createRequire(import.meta.url)('node:fs/promises');
    const read=fs.readFile;
    let reads=0;
    fs.readFile=async (path,...args)=>{
     if(path===${JSON.stringify(state)}&&++reads===2)
      await fs.writeFile(path,${JSON.stringify(after)});
     return read(path,...args);
    };
    syncBuiltinESMExports();
  `);
  const create=spawnSync(process.execPath,['--import',hook,script,'create',source,backup],
   {encoding:'utf8',timeout:10000});
  assert.equal(create.status,1,create.stderr);
  assert.match(create.stderr,/ALEX_BACKUP_SOURCE_CHANGED/);
  assert.equal(await readFile(state,'utf8'),after);
  assert.equal(await readFile(join(backup,'state.json'),'utf8'),before);
  for(const args of [['verify',backup],['restore-stage',backup,staging]]){
   const rejected=run(...args);
   assert.equal(rejected.status,1,`${args[0]} accepted a failed snapshot`);
   assert.match(rejected.stderr,/ALEX_BACKUP_INCOMPLETE/);
  }
  await assert.rejects(readFile(join(backup,'backup-manifest.json')),{code:'ENOENT'});
  await assert.rejects(readFile(join(staging,'state.json')),{code:'ENOENT'});
  const retry=join(root,'clean-retry');
  assert.equal(run('create',source,retry).status,0);
  assert.equal(run('restore-stage',retry,staging).status,0);
  assert.equal(await readFile(join(staging,'state.json'),'utf8'),after);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('R112 copies one state file at a time without exposing the manifest early',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alex-r112-copy-'));
 try{
  const source=join(root,'source'),backup=join(root,'backup'),staging=join(root,'staging');
  const first=join(source,'a.json'),second=join(source,'b.json'),hook=join(root,'inspect-copy.mjs');
  const one='{"fixture":"alpha"}',two='{"fixture":"beta"}';
  await mkdir(source);await mkdir(staging);
  await writeFile(first,one);await writeFile(second,two);
  // In this disposable process, inspect the copy at the first read of file B.
  // This catches retaining all input buffers and copying them only at the end.
  await writeFile(hook,`
    import {createRequire,syncBuiltinESMExports} from 'node:module';
    import assert from 'node:assert/strict';
    const fs=createRequire(import.meta.url)('node:fs/promises');
    const read=fs.readFile;
    let checked=false;
    fs.readFile=async (path,...args)=>{
     if(!checked&&path===${JSON.stringify(second)}){
      checked=true;
      assert.equal(await read(${JSON.stringify(join(backup,'a.json'))},'utf8'),${JSON.stringify(one)});
      await assert.rejects(read(${JSON.stringify(join(backup,'backup-manifest.json'))}),{code:'ENOENT'});
     }
     return read(path,...args);
    };
    syncBuiltinESMExports();
  `);
  const create=spawnSync(process.execPath,['--import',hook,script,'create',source,backup],
   {encoding:'utf8',timeout:10000});
  assert.equal(create.status,0,create.stderr);
  assert.equal(JSON.parse(create.stdout).files,2);
  assert.equal(run('restore-stage',backup,staging).status,0);
  assert.equal(await readFile(join(staging,'a.json'),'utf8'),one);
  assert.equal(await readFile(join(staging,'b.json'),'utf8'),two);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('R116 managed restore never switches to a replacement backup after verification',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alex-r116-restore-'));
 const local=resolve(import.meta.dirname,'../scripts/local-workspace.mjs');
 const cli=(...args)=>spawnSync(process.execPath,args,{encoding:'utf8',timeout:10000});
 const backup=join(root,'picked'),alternate=join(root,'alternate'),original=join(root,'original');
 const target=join(root,'restore'),retry=join(root,'retry'),hook=join(root,'simulate-sync.mjs');
 const one='{"fixture":"first"}',two='{"fixture":"other"}';
 try{
  for(const [name,dir,body] of [['src1',backup,one],['src2',alternate,two]]){
   const source=join(root,name);
   await mkdir(source);
   await writeFile(join(source,'state.json'),body);
   const res=run('create',source,dir);
   assert.equal(res.status,0,res.stderr);
  }
  const verified=JSON.parse(run('verify',backup).stdout);
  // Simulate a sync client replacing the selected folder as the destination
  // is reserved. Both copies are individually valid and have equal file sizes.
  await writeFile(hook,`
    import {createRequire,syncBuiltinESMExports} from 'node:module';
    const fs=createRequire(import.meta.url)('node:fs/promises'),mkdir=fs.mkdir;
    fs.mkdir=async (path,...args)=>{
     if(path===${JSON.stringify(target)}){
      await fs.rename(${JSON.stringify(backup)},${JSON.stringify(original)});
      await fs.rename(${JSON.stringify(alternate)},${JSON.stringify(backup)});
     }
     return mkdir(path,...args);
    };
    syncBuiltinESMExports();
  `);
  const result=cli('--import',hook,local,'restore-from',backup,target);
  assert.equal(result.status,1,result.stdout);
  assert.match(result.stderr,/ALEX_BACKUP_FILE_MISMATCH/);
  await assert.rejects(readFile(join(target,'alex-workspace.json')),{code:'ENOENT'});
  await assert.rejects(readFile(join(target,'state','state.json')),{code:'ENOENT'});
  assert.equal(JSON.parse(run('verify',original).stdout).snapshotId,verified.snapshotId);
  assert.equal(run('verify',backup).status,0);
  const good=cli(local,'restore-from',original,retry);
  assert.equal(good.status,0,good.stderr);
  assert.equal(JSON.parse(good.stdout).snapshotId,verified.snapshotId);
  assert.equal(await readFile(join(retry,'state','state.json'),'utf8'),one);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('R117 recovery audit cannot certify a different backup swapped during verification',async()=>{
 const root=await mkdtemp(join(tmpdir(),'alex-r117-audit-'));
 const audit=resolve(import.meta.dirname,'../scripts/recovery-stage-audit.mjs');
 const cli=(...args)=>spawnSync(process.execPath,args,{encoding:'utf8',timeout:10000});
 const picked=join(root,'picked'),alternate=join(root,'alternate'),stage=join(root,'stage');
 const hook=join(root,'simulate-sync.mjs');
 try{
  for(const [dir,fixture] of [[picked,'first'],[alternate,'other']]){
   const source=dir+'-source';
   await mkdir(source);
   await writeFile(join(source,'state.json'),JSON.stringify({fixture}));
   const result=run('create',source,dir);
   assert.equal(result.status,0,result.stderr);
  }
  await mkdir(stage);
  assert.equal(run('restore-stage',alternate,stage).status,0);
  const expected=JSON.parse(run('verify',alternate).stdout);
  const before=cli(audit,picked,stage);
  assert.match(before.stderr,/RECOVERY_AUDIT_DIGEST_MISMATCH/);
  await writeFile(hook,`
    import {createRequire,syncBuiltinESMExports} from 'node:module';
    const fs=createRequire(import.meta.url)('node:fs/promises'),lstat=fs.lstat;
    fs.lstat=async(path,...args)=>{
     if(path===${JSON.stringify(stage)}){
      await fs.rename(${JSON.stringify(picked)},${JSON.stringify(picked+'-saved')});
      await fs.rename(${JSON.stringify(alternate)},${JSON.stringify(picked)});
     }
     return lstat(path,...args);
    };
    syncBuiltinESMExports();
  `);
  const result=cli('--import',hook,audit,picked,stage);
  assert.equal(result.status,1,result.stdout);
  assert.match(result.stderr,/RECOVERY_AUDIT_DIGEST_MISMATCH/);
  assert.equal(result.stdout,'');
  // Explicitly verifying against the different, now-selected backup is valid.
  const good=cli(audit,picked,stage);
  assert.equal(good.status,0,good.stderr);
  const proof=JSON.parse(good.stdout);
  assert.equal(proof.snapshotId,expected.snapshotId);
  assert.equal(proof.manifestSha256,expected.manifestSha256);
  assert.match(proof.manifestSha256,/^[0-9a-f]{64}$/);
 }finally{await rm(root,{recursive:true,force:true});}
});
