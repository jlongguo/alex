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
