import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {waitForBrowserTarget} from '../scripts/browser-readiness.mjs';
import {getLoopbackJson} from '../scripts/loopback-http.mjs';

const clock=()=>{
 let value=0;
 return {now:()=>value,pause:async ms=>{value+=ms;}};
};

test('R97 honors a ready browser at 14 seconds, beyond the old 180 × 70 ms cap',async()=>{
 const time=clock();
 const result=await waitForBrowserTarget({...time,checkProcess(){},
  async probe(){return time.now()>=14000?'page':null;}});
 assert.equal(result,'page');
 assert.equal(time.now(),14000);
});

test('R97 waits one bounded budget for no target, with the last probe budget clipped',async()=>{
 const time=clock();
 let lastBudget;
 await assert.rejects(waitForBrowserTarget({...time,checkProcess(){},
  async probe(budget){lastBudget=budget;throw Error('endpoint unavailable');}}),
 /R54_CHROME_DEVTOOLS_NOT_READY:endpoint unavailable/);
 assert.equal(time.now(),25000);
 assert.equal(lastBudget,25000 % 70);
});

test('R97 does not accept late responses or a browser that died during the probe',async()=>{
 const time=clock();
 await assert.rejects(waitForBrowserTarget({...time,checkProcess(){},async probe(){
  await time.pause(25000);return 'too late';
 }}),/R54_CHROME_DEVTOOLS_NOT_READY/);
 let exited=false;
 await assert.rejects(waitForBrowserTarget({...clock(),checkProcess(){
  if(exited)throw Error('R54_CHROME_EXITED');
 },async probe(){exited=true;return 'stale page';}}),/R54_CHROME_EXITED/);
});

test('R97 real loopback HTTP probe can be cancelled before its socket inactivity timeout',async()=>{
 const controller=new AbortController();
 const server=createServer(()=>controller.abort());
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 try{
  await assert.rejects(getLoopbackJson('http://127.0.0.1:'+server.address().port+'/json/list',
   {timeoutMs:500,signal:controller.signal}),{code:'ABORT_ERR'});
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});
