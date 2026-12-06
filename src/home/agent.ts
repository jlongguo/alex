import type { Destination } from '../contracts.js';
// Deterministic NLU for a reproducible MVP; NOT a language model.
export type Intent = {type:'navigate';destination:Destination}|{type:'skill';id:string}|{type:'stop'}|{type:'unknown'};
const reviewedDestinations = new Map<string,Destination>([
  ['去书桌','study_desk'],['去学习书桌','study_desk'],['请去书桌','study_desk'],['go to the desk','study_desk'],['go to the study desk','study_desk'],
  ['去客厅','sofa'],['去沙发','sofa'],['去客厅沙发','sofa'],['go to the sofa','sofa'],
  ['去故事角','story_corner'],['go to the story corner','story_corner'],
  ['回充电基站','dock'],['返回充电基站','dock'],['去充电','dock'],['return to dock','dock'],['go to the dock','dock']
]);
const reviewedStops = new Set(['停止','急停','立即停止','紧急停止','stop','emergency stop']);

// 设备预览只用完整指令匹配，日常对话的子串规则不能作为动作确认依据。
export function proposeReviewedIntent(text:unknown): Exclude<Intent,{type:'skill'}> {
  if(typeof text!=='string'||text.length>500||/[\x00-\x1f\x7f]/.test(text))
    throw new Error('INVALID_REVIEWED_ACTION_TEXT');
  const normalized=text.trim().toLowerCase().replace(/[。.!！]$/u,'').trim().replace(/ +/g,' ');
  if(reviewedStops.has(normalized))return {type:'stop'};
  const destination=reviewedDestinations.get(normalized);
  return destination?{type:'navigate',destination}:{type:'unknown'};
}

export function parseIntent(input:string):Intent {
  const s=input.trim().toLowerCase();
  if(!s)return {type:'unknown'};
  if(/急停|立即停止|紧急停止|emergency stop/.test(s))return {type:'stop'};
  if(/充电|回家|dock|charge/.test(s))return {type:'navigate',destination:'dock'};
  if(/书桌|学习区|study.?desk|desk/.test(s))return {type:'navigate',destination:'study_desk'};
  if(/客厅|沙发|sofa|living room/.test(s))return {type:'navigate',destination:'sofa'};
  if(/故事角|书架|story corner|bookshelf/.test(s))return {type:'navigate',destination:'story_corner'};
  if(/英语|英文|english|read aloud/.test(s))return {type:'skill',id:'learning.english'};
  if(/故事|story|童话/.test(s))return {type:'skill',id:'story.interactive'};
  if(/家庭状态|home status/.test(s))return {type:'skill',id:'home.status'};
  return {type:'unknown'};
}
