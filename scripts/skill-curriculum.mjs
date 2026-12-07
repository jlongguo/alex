// Versioned, trusted built-in Skill content. No arbitrary JS/HTML/code uploads.
// Text-only scripted lessons are evidence of following an exercise, NOT
// pronunciation, child proficiency, mastery or accredited course completion.
const COURSES=Object.freeze([
  {
    id:'english.a1.intro',version:'1.0.0',mode:'english',
    skillId:'learning.english',level:'A1',title:'基础英语：介绍、喜好与能力',
    description:'五步文字句型练习：介绍、喜好、能力、感受。',
    objectives:['Use an English full sentence for preferences','Use I can and I am patterns'],
    targetStep:5,kind:'english_a1_text',
    opening:'Hello! I am Alex. Let us practice easy English. What nickname should I call you?'
  },
  {
    id:'english.a1.greetings',version:'1.0.0',mode:'english',
    skillId:'learning.english',level:'A1',title:'基础英语：打招呼',
    description:'三步文字练习：问好、表达感受和礼貌致谢。',
    objectives:['Greet politely in English','Respond to How are you? with a sentence'],
    targetStep:3,kind:'english_a1_text',
    opening:'Hello! Let us practice greetings. First, type: Hello, Alex!'
  },
  {
    id:'english.a1.daily',version:'1.0.0',mode:'english',
    skillId:'learning.english',level:'A1',title:'基础英语：我的一天',
    description:'四步文字句型：起床、吃早餐、去学校和睡觉。',
    objectives:['Use simple present tense for daily routines'],
    targetStep:4,kind:'english_a1_text',
    opening:'Let us talk about your day. Type: I wake up early.'
  },
  {
    id:'science.everyday.discovery',version:'1.0.0',mode:'quiz',
    skillId:'quiz.science',level:'beginner',title:'科学小问答：生活中的发现',
    description:'三题可解释的基础科学与生活安全文本选择题。',
    objectives:['Recognize everyday science facts','Practice safe choices with an adult'],
    targetStep:3,kind:'science_quiz_text',
    opening:'科学小问答！第 1 题：植物生长最需要哪一种光？A：阳光  B：月光。请选择 A 或 B。'
  },
  {
    id:'story.library.choice',version:'1.0.0',mode:'story',
    skillId:'story.interactive',level:'all',title:'互动故事：发光的图书馆',
    description:'三次可控剧情选择的文本互动故事。',
    objectives:['Follow a story and make choices'],
    targetStep:3,kind:'story_choice',
    opening:'你来到一座会发光的图书馆。A：打开星星地图。B：跟着会说话的小猫。请选择 A 或 B。'
  },
  {
    id:'english.a1.cafe',version:'1.0.0',mode:'english',skillId:'learning.english',
    level:'A1',title:'基础英语：在咖啡店',
    description:'练习点饮品、说在这里用餐、问价格。每次只练一句。',
    objectives:['Order a drink politely','Ask the price'],
    targetStep:3,kind:'english_a1_text',localOnly:true,
    opening:'You are in a cafe. What would you like? Try: Can I have a cup of tea, please?'
  },
  {
    id:'story.garden.lantern',version:'1.0.0',mode:'story',skillId:'story.interactive',
    level:'all',title:'互动故事：花园里的纸灯',
    description:'选择帮小刺猬找到回家的路，体验不同场景与结局。',
    objectives:['Compare choices and their consequences','Practice asking for help'],
    targetStep:3,kind:'story_choice',localOnly:true,
    opening:'傍晚，小刺猬在花园里迷路了。A：到木门旁找纸灯。B：去喷泉边向青蛙问路。请选择 A 或 B。'
  },
  {
    id:'science.light.shadows',version:'1.0.0',mode:'quiz',skillId:'quiz.science',
    level:'beginner',title:'科学小问答：影子从哪来',
    description:'通过三道有解释的题认识光源、遮挡和影子方向。',
    objectives:['Identify a light source','Explain how blocking light forms a shadow'],
    targetStep:3,kind:'science_quiz_text',localOnly:true,
    opening:'第 1 题：哪一个会自己发光？A：白纸。B：开着的台灯。请选择 A 或 B。'
  }
]);

export const DEFAULT_LESSON=Object.freeze({
  english:'english.a1.intro',story:'story.library.choice',
  quiz:'science.everyday.discovery'
});
const norm=s=>s.replace(/\s+/g,' ').trim();
const QUESTIONS=Object.freeze({
  'science.everyday.discovery':[
    {pattern:/^(a|选a|左|左边)$/i,
      retry:'不太对。植物生长需要阳光。请选择 A：阳光。',
      next:'答对了！植物可以利用阳光制造养分。第 2 题：冰遇到温暖会怎样？A：融化成水  B：长出叶子。请选择 A 或 B。'},
    {pattern:/^(a|选a|左|左边)$/i,
      retry:'冰受热通常会融化。请选择 A：融化成水。',
      next:'答对了！冰融化后会变成液态水。第 3 题：过马路前应该怎么做？A：和成年人一起观察交通  B：闭眼跑过去。请选择 A 或 B。'},
    {pattern:/^(a|选a|左|左边)$/i,
      retry:'过马路要先确保安全。请选择 A：和成年人一起观察交通。',
      next:'很好！你完成了三道基础科学与安全文字选择题。输入“重新开始”再练习一次。'}
  ],
  'english.a1.greetings':[
    {pattern:/^hello[,! ]*(alex)?[.!]?$/i,
      retry:'Please say a greeting: Hello, Alex!',
      next:'Well done! How are you? Reply: I am fine.'},
    {pattern:/^i\s+(?:am|'m)\s+(?:fine|good|happy|okay|ok|tired)[.!?]?$/i,
      retry:'Try a full sentence: I am fine.',
      next:'Good sentence! Now be polite. Type: Thank you.'},
    {pattern:/^thank\s+you[.!]?$/i,
      retry:'Please type: Thank you.',
      next:'Great! You finished the three text-only greetings steps. Type restart to do them again.'}
  ],
  'english.a1.daily':[
    {pattern:/^i\s+wake\s+up\s+(?:early|late)[.!]?$/i,
      retry:'Try: I wake up early.',
      next:'Good! Next: I eat breakfast.'},
    {pattern:/^i\s+eat\s+breakfast[.!]?$/i,
      retry:'Try: I eat breakfast.',
      next:'Nice. Now say: I go to school.'},
    {pattern:/^i\s+go\s+to\s+school[.!]?$/i,
      retry:'Try: I go to school.',
      next:'Last question: What do you do at night? Say: I go to bed.'},
    {pattern:/^i\s+go\s+to\s+bed[.!]?$/i,
      retry:'Try: I go to bed.',
      next:'Well done! You completed four scripted text routine steps. Type restart to practice again.'}
  ],
  'english.a1.cafe':[
    {pattern:/^(?:can i have|i would like|i'd like) (?:a cup of (?:tea|coffee)|(?:some )?(?:water|milk|tea|coffee)),? please[.!?]?$/i,
      retry:'Use one polite sentence: Can I have a cup of tea, please?',
      next:'Nice! Here or to go? Try: For here, please.'},
    {pattern:/^(?:for here|to go),? please[.!?]?$/i,
      retry:'Choose one: For here, please. Or: To go, please.',
      next:'Good. How do you ask the price? Try: How much is it?'},
    {pattern:/^how much (?:is it|does it cost)[.!?]?$/i,
      retry:'Try: How much is it?',
      next:'You practised ordering, answering “Here or to go?”, and asking the price. Type restart to practise again.'}
  ],
  'science.light.shadows':[
    {pattern:/^(b|选b|右|右边)$/i,
      retry:'想想哪一个不用别的光照也能亮。白纸主要反射光，请选 B：开着的台灯。',
      next:'答对了！开着的台灯是光源。第 2 题：书本挡在台灯和墙之间会怎样？A：墙上可能出现影子。B：书本会自己发光。请选择 A 或 B。'},
    {pattern:/^(a|选a|左|左边)$/i,
      retry:'书本遮住了照向墙的一部分光，墙上可能出现影子。请选择 A。',
      next:'答对了！影子出现在光被遮挡的地方。第 3 题：灯在小球左边，影子通常在小球的哪边？A：左边。B：右边。请选择 A 或 B。'},
    {pattern:/^(b|选b|右|右边)$/i,
      retry:'影子通常在背向光的一侧。灯在左边，就选 B：右边。',
      next:'答对了！你练习了辨认光源、理解遮挡和判断影子方向。输入“重新开始”可再练一次。'}
  ]
});

export function courseById(id){
  return COURSES.find(c=>c.id===id)??null;
}
export function coursesForMode(mode){
  return COURSES.filter(c=>c.mode===mode).map(c=>({
    ...c,objectives:[...c.objectives]
  }));
}
export function courseCatalog(){
  return COURSES.map(c=>({...c,objectives:[...c.objectives]}));
}
export function resolveCourse(mode,lessonId){
  if(mode==='chat'){
    if(lessonId!==undefined&&lessonId!==null)throw new Error('CHAT_HAS_NO_LESSON');
    return null;
  }
  const id=lessonId??DEFAULT_LESSON[mode];
  const course=courseById(id);
  if(!course||course.mode!==mode)throw new Error('INVALID_LESSON_SELECTION');
  return course;
}
const GARDEN_SCENES=Object.freeze({
  A:'木门挂着一盏温暖的纸灯。A：把灯挂高一点，让朋友看见。B：提着灯沿石子路找线索。',
  B:'青蛙指着喷泉旁的两条路。A：请青蛙领路。B：沿花盆边找熟悉的标记。',
  AA:'萤火虫看到了纸灯。A：请它指给大家看回家的路。B：先和小刺猬一起等朋友来。',
  AB:'石子路旁有一串小脚印。A：和刺猬一起辨认脚印。B：停下来听远处是谁在叫。',
  BA:'青蛙把你带到一棵大树旁。A：敲敲树洞的门。B：礼貌地喊一声“有人在吗？”',
  BB:'你们找到了刻着叶子的花盆。A：顺着标记走。B：请花园管理员指路。'
});
const RESTART=/^(restart|again|重新开始|再来一次)$/i;
export function hasScriptedExercise(lessonId){
  return Object.hasOwn(QUESTIONS,lessonId)||lessonId==='story.garden.lantern';
}
function gardenReply(text,step,context){
  if(typeof context!=='string'||context.length!==step||!/^[AB]*$/.test(context))
    throw new Error('INVALID_STORY_CONTEXT');
  const choice=/^(a|选a|左|左边)$/i.test(text)?'A':/^(b|选b|右|右边)$/i.test(text)?'B':null;
  if(!choice)return {step,context,text:'请选择 A 或 B；也可以输入“左”或“右”。'};
  const trail=context+choice;
  if(step<2)return {step:step+1,context:trail,text:GARDEN_SCENES[trail]+' 请选择 A 或 B。'};
  const route=trail[0]==='A'?'借着纸灯的光':'在喷泉边朋友的帮助下';
  const ending=choice==='A'?'小刺猬邀请你明天再来听故事。':'小刺猬送你一片漂亮的叶子作纪念。';
  return {step:3,context:trail,text:route+'，小刺猬找到了家。'+ending+' 输入“重新开始”再走一条路。'};
}

export function exerciseReply(lessonId,input,step,context=''){
  const course=courseById(lessonId);
  if(!course||!hasScriptedExercise(lessonId))throw new Error('INVALID_SCRIPTED_LESSON');
  if(!Number.isInteger(step)||step<0||step>course.targetStep)throw new Error('INVALID_LESSON_STEP');
  const text=norm(input).replace(/’/g,"'");
  if(step===course.targetStep){
    if(RESTART.test(text))
      return {step:0,context:'',text:course.opening};
    return {step,context,text:course.mode==='english'?'The lesson is complete. Type restart to practice again.':'本轮已经完成。输入“重新开始”可以再练一次。'};
  }
  if(lessonId==='story.garden.lantern')return gardenReply(text,step,context);
  const question=QUESTIONS[lessonId][step];
  return question.pattern.test(text)
    ?{step:step+1,context:'',text:question.next}
    :{step,context:'',text:question.retry};
}
