import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('R83 浏览器确认、急停及状态朗读使用独立入口，聊天与 ASR 不自动执行动作',async()=>{
 const [html,app]=await Promise.all([
  readFile(new URL('../public/index.html',import.meta.url),'utf8'),
  readFile(new URL('../public/app.js',import.meta.url),'utf8')
 ]);
 for(const id of ['preview','execute','stop','cancel','speak'])
  assert.match(html,new RegExp('id="reviewed-robot-'+id+'"[^>]*disabled'));
 const from=app.indexOf("$('reviewed-robot-preview').addEventListener");
 const to=app.indexOf('// A separate opt-in turn',from);
 assert.ok(from>0&&to>from);
 const action=app.slice(from,to),chat=app.slice(to);
 assert.match(action,/api\('\/api\/voice-action\/preview'/);
 assert.match(action,/api\('\/api\/voice-action\/execute'/);
 assert.match(action,/api\('\/api\/safety\/stop'/);
 assert.match(action,/pending\.text!==\$\('companion-text'\)\.value\.trim\(\)/);
 assert.match(action,/const epoch=\+\+reviewedUiEpoch/);
 assert.match(action,/refreshCompanionPrivacy\(true\)/);
 assert.doesNotMatch(chat,/\/api\/voice-action\/execute/);
 assert.doesNotMatch(app.slice(0,from),/\/api\/voice-action\/execute/);
});
