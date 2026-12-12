# Alex HTTP API（本地原型）

默认地址 `http://127.0.0.1:4317`。默认 demo 是不安全演示模式；家庭会话、私有资料与 AI Companion 必须在 `AUTH_MODE=local` 下使用家长密码/儿童 PIN。API 仅监听本机，不得直接开放互联网。

## AI 互动终端 R9：用户主动流式语音播放

以下均要求本地家庭认证、有效 Cookie、当前学习者已由家长分别授权 `voiceOutputAllowed` + `cloudAudioOutputAllowed`，以及管理员独立启用 `ALEX_SPEECH_STREAM_PROVIDER=compatible`。

- `GET /api/audio/playback/capabilities`：当前角色的流式合成可用性、PCM16/24k 与最多 3 个未确认音频片；不返回密钥。
- `POST /api/audio/playback/start`：JSON `{text}` 最多 500 字，用户主动提交选定回复后开新合成会话，返回专属 opaque ID。没有自动广播和自动机器人调度。
- `POST /api/audio/playback/next`：JSON `{id,seq}`，按顺序获取最多 4800 字节的裸 PCM16 块，`Content-Type:application/octet-stream`，附 `X-Alex-Speech-Seq` 与 `X-Alex-Speech-Samples`；204 表示流已经结束，队列仍可能有未播完块。
- `POST /api/audio/playback/ack`：JSON `{id,seq}`，浏览器 `onended` 事件后有序申报播放进度，不能重放 ACK；该申报**不是声学播放证明**。
- `POST /api/audio/playback/status`：JSON `{id}`，只读取本学习者会话的非内容状态；`POST /api/audio/playback/cancel` 显式打断并返回客户端已 ACK 的毫秒数。
- `GET /api/audio/playback/metrics`：仅本身份的开始/完成/取消/过期、样本数，不包含朗读正文或声音。家长删除孩子档案或 child/all 隐私擦除时同样清空相关指标。
- 详细上限、隐私和验收边界见 [R9](AI_COMPANION_R9_STREAMING_SPEECH.md)。此接口仅面向本机原型，真实服务商和浏览器未完成现场 QA。

## AI 互动终端 R8：真实上游实时 PCM16 转写

- `GET /api/audio/realtime/capabilities`：当前已登录角色对 WSS 实时 ASR 的权限、格式与上限；不暴露配置密钥，默认 disabled。
- `POST /api/audio/realtime/start`：JSON `{language:'zh'|'en'}`，经过验证身份 + 家长独立音频授权后创建临时上游 WSS transcription session，返回 opaque id。
- `POST /api/audio/realtime/frame`：纯二进制 `application/octet-stream`，头部 `X-Alex-Realtime-Id`、`X-Alex-Frame-Seq`。输入必须 PCM16/24k 单声道小帧，字节数为 2～9600 的偶数；绝不接受伪装成 PCM 的 R7 WebM。
- `GET /api/audio/realtime/status?id=...`：仅当前验证身份可查看自己的阶段、已接收帧数/字节数与最多 500 字的当前转写预览；跨孩子访问 403。
- `POST /api/audio/realtime/commit`：JSON `{id}`，通知上游提交最后音频缓冲并等待最终转写，输出 `requiresManualSubmit:true`，不会自动触发聊天/设备 API。
- `POST /api/audio/realtime/cancel`：仅取消当前身份会话和上游 WSS。家长撤销云端录音授权、删除学习者或 child/all 擦除会同步取消对应临时会话。
- `GET /api/audio/realtime/metrics`：只返回当前身份的非内容音频帧计数与时间，隐私擦除可清空。不得存储声音样本、发音评分或对话文字。
- 此功能是“上游实时转写”，**不是全双工语音对话**，不保证生产级 PCM 重采样或音质；必须使用可选的 `ALEX_REALTIME_PROVIDER=openai-transcription`、有效 `ALEX_REALTIME_API_KEY` 和家长明确授权，详见 [R8](AI_COMPANION_R8_REALTIME_TRANSCRIPTION.md)。

## AI 互动终端 R7：浏览器增量音频会话

- `POST /api/audio/turn/start`：JSON `{mime,language}`，创建临时的、按服务端已验证身份绑定的音频会话，返回 opaque id、64KiB 分片、1.5MB 总量及过期边界。
- `POST /api/audio/turn/chunk`：原始 audio/* 分片，头部 `X-Alex-Turn-Id` / `X-Alex-Chunk-Seq`；连续序号、MIME、真实字节数、身份归属校验，返回 `nextSeq,totalBytes`。
- `POST /api/audio/turn/finish`：JSON `{id}`，清理媒体缓存，将完成的短片段转给当前的**批量 ASR Provider**；返回 `requiresManualSubmit:true` 的文字预览及非内容时延指标。
- `POST /api/audio/turn/cancel`、`GET /api/audio/turn/status?id=...` 和 `GET /api/audio/turn/metrics`：本身份控制和读取本人的临时会话元数据；没有全局音频内容检索 API。家长 child/all 隐私擦除还清除相应音频元数据和频率记录。
- 当前端点由家长对该独立学习者设置的 `voiceInputAllowed`、`cloudAudioInputAllowed` 双重授权保护；会话在未完成时只保存在内存中，录制期 10s idle / 20s TTL，最终转写额外限时 35s，全球最多 8 个会话，同一身份最多 1 个。
- 这**不是上游实时语音**，服务端时长只代表调用壁钟时间，不能替代媒体解码验证。详见 [R7](AI_COMPANION_R7_INCREMENTAL_AUDIO.md)。

## AI 互动终端 R6：短音频与云端 Provider

- `GET /api/audio/capabilities`：认证后返回实际可用的 ASR/TTS、MIME 和大小上限（不含服务端密钥）。
- `POST /api/audio/transcribe`：原始 audio/webm / ogg / mp4 / wav / mpeg，请求头 `X-Alex-Audio-Duration-Ms` 为 300～15000 的浏览器声明，`X-Alex-Language` 为 en/zh；仅在对应独立儿童获 voiceInputAllowed + cloudAudioInputAllowed 双重授权（或已验证家长）且配置 Provider 时转发。响应 `{ok:true,text,source:'cloud-asr',validated:false,requiresManualSubmit:true}`，文字不得自动发往 Agent。
- `POST /api/audio/speak`：JSON `{text,language}`，只允许经同级授权的显式云端语音操作；返回 `audio/mpeg` 二进制（≤2 MB），no-store。
- `POST /api/audio/cancel`：仅取消当前会话身份的正在进行音频操作。
- 实际 Provider 兼容选项见 [R6 文档](AI_COMPANION_R6_AUDIO.md)。录音时长仅是客户端自报，**目前未做可信音频解码时长验证**。云端供应商实际隐私、音质和价格仍需单独验收。

## AI 互动终端 R5：逐人 AI / 浏览器语音隐私策略

- `GET /api/learner/privacy`：需要本地已验证会话，默认返回当前用户允许的 `voiceInputAllowed`、`voiceOutputAllowed`、`cloudTextAllowed`、`preferredLanguage`、`learningPace` 和 `topics`。独立儿童只能读自己的有效配置。
- `GET /api/learner/privacy?profileId=profile-UUID`：仅家长查看具体孩子的配置；跨孩子 403。
- `POST /api/learner/privacy`：仅家长，JSON `{profileId,preferences:{voiceInputAllowed,voiceOutputAllowed,cloudTextAllowed,preferredLanguage,learningPace,topics}}`，支持字段局部更新但不可写任意提示词。云模型授权撤销时对该孩子正在生成的请求尝试中断。
- 已配置云模型时，所有模式每回合都按验证的学习者判断是否允许向第三方上传对话；未授权的儿童仍可使用确定性的本地英语、故事、科学 Skill，但不能使用无离线实现的自由聊天。
- 浏览器识别文本只是输入框预览，未经用户二次点击“发送”不调用聊天 API；语音录制不会由 Alex 后端保存。
- 家长隐私导出新增 `learnerPrivacy`；scope=child/all 的清理、删除学习者档案都会清除/重置相应授权。远端模型的已接收数据不在本地删除范围。
- 完整约束和人工验收见 [R5](AI_COMPANION_R5_VOICE_PRIVACY.md)。

## AI 互动终端 R4：课程、计划及独立学习成果

- GET /api/learning/catalog：经本地验证的用户可查看已安装、允许执行的固定文本课程 ID、版本和描述。
- POST /api/companion/open：新增可选 lessonId（仅对应 english/story/quiz 等互动模式），打开指定的课程会话；自由 chat 不能携带 lessonId。
- POST /api/skills/invoke：仍经过 SkillRegistry / PolicyEngine 检查，可为互动课程携带匹配的 lessonId。
- GET /api/learning/plans 和 GET /api/learning/overview：家长可查看所有课程计划、按 profileId 筛选，独立学习者只能看自己的计划和已完成/目标次数。
- GET /api/learning/journey：`completedTextExercises` 汇总这个学习者仍保留的文字完成记录，包括未布置的课程。每个计划的进度仍只看对应课程；这不是分数、口语能力或全部历史次数。 有 `nextCourseSessionId` 时，它指向此学习者同一推荐课程的未完成会话；没有可续做会话时为 `null`，不创建或返回对话原文。
- POST /api/learning/assign、/api/learning/change、/api/learning/delete：家长分配、暂停/恢复、删除课程目标；不会自动执行任何设备动作。
- GET /api/companion/progress?scope=self：新增 byCourse、scienceTextQuizzesCompleted、retentionLimit；仅统计系统确认完成的离线文本练习，不是模型生成成绩。
- GET /api/privacy/export 包含 learningPlans、learningEvidence；POST /api/privacy/erase 在 child/all 范围清理相关课程计划及文字完成证据。明确删除聊天或学习者也清理对应记录；自动会话轮换除外。
- 完整保留、升级及功能限制见 [R4](AI_COMPANION_R4_CURRICULUM.md)。

## AI 互动终端 R3：独立学习者与虚拟呈现回执

- POST /api/auth/login 支持 role=learner、code（家长提供的 12 位十六进制登录代码）和 secret（该学习者专属 PIN）；成功的服务器会话返回 child 角色及 learnerId。
- GET /api/profiles 按身份裁剪：家长查看所有档案，独立学习者只能查看自身，旧共享儿童身份不再能列出所有孩子。
- 家长接口 POST /api/learners/set-pin、POST /api/learners/revoke、GET /api/learners/access。后两者分别管理撤销和查看公开登录代码（不返回 PIN/哈希）。
- GET /api/companion/progress?scope=self 读取当前独立学习者文字学习完成情况；家长可以 scope=child 汇总所有孩子或 scope=learner:profile-UUID 查看指定孩子。
- POST /api/gateway/presentation 使用已配对设备 Bearer Token 接收 v3 虚拟终端表情/字幕的严格回执；不是物理扬声器或真实 ASR/TTS。
- 更多规范：[R3](AI_COMPANION_R3_IDENTITY_TERMINAL.md)。

## AI 互动终端 R2：流式、学习记录（2026-11-04）

- `POST /api/companion/stream`，JSON 请求 `{"id":"<UUID>","text":"I like apples."}`，返回 `text/event-stream`。流依次出现 `ready`、多个 `delta`、成功时唯一权威 `committed`；失败时出现 `error`。**仅接收到 delta 不代表提交成功**。
- `GET /api/companion/progress`：当前经验证会话的文字练习完成摘要。家长用 `?scope=child` 查看儿童摘要，儿童无权读取家长记录。
- 浏览器中止后未提交的流式文本不会进入对话记录。学习完成记录只源于离线句型/剧情步骤，不能作为发音或真实课堂考核证明。

完整协议与限制见 [AI Companion R2](AI_COMPANION_R2_STREAM.md)。

## AI 互动终端（2026-11-04）

`GET /api/companion/sessions`、`GET /api/companion/session?id=<UUID>` 和 `POST /api/companion/open|turn|delete` 均要求经过验证的本地会话，并按家长/儿童身份隔离；`POST /api/companion/erase` 只允许家长。

创建会话：`POST /api/companion/open` `{"mode":"english"}`，模式还支持 `story` 和 `chat`。交互：`POST /api/companion/turn` `{"id":"<session UUID>","text":"I like apples."}`。

`ALEX_CHAT_PROVIDER=offline` 时英语/故事有实际多轮离线训练，`chat` 明确拒绝伪造自由模型对话；`ALEX_CHAT_PROVIDER=compatible` 加上可信 HTTPS 模型服务配置后启用文本模型回复。对话不能自动执行设备命令，也不代表真实语音模型。

数据默认只保留内存；仅 `ALEX_CONVERSATION_PERSIST=1` 时将明文对话保存到本地文件。家长可用 `GET /api/privacy/export` 导出当前本地会话；`POST /api/privacy/erase` 会清除对应的会话和手动记忆，但不删除第三方模型已收到的数据。更多说明：[AI Companion MVP](AI_COMPANION_MVP.md)。

## 原有模拟接口（兼容）

## 只读

| 方法 | 路径 | 描述 |
|---|---|---|
| GET | `/api/health` | 运行模式与能力真实性声明 |
| GET | `/api/state` | 全量状态：机器人、地图、任务、Skill、事件 |
| GET | `/api/devices` | 已注册设备与能力 |
| GET | `/api/skills` | 已注册技能 |
| GET | `/api/events` | Server-Sent Events，类型 `home-event` |

## 命令

所有 POST 请求 `Content-Type: application/json`，最大 8 KiB；成功返回 `{ok:true,...}`，策略拒绝返回 HTTP 409 和 `{ok:false,message}`，请求参数无效返回 HTTP 400。

| 方法 | 路径 | JSON Body |
|---|---|---|
| POST | `/api/command` | `{"actor":"parent","text":"去书桌"}` |
| POST | `/api/tasks` | `{"actor":"parent","capability":"navigation.goto","params":{"destination":"study_desk"}}` |
| POST | `/api/tasks/cancel` | `{"actor":"parent","taskId":"task-1"}` |
| POST | `/api/safety/stop` | `{"actor":"child"}` |
| POST | `/api/safety/reset` | `{"actor":"parent"}` |
| POST | `/api/environment` | `{"actor":"parent","obstaclePresent":true}` |
| POST | `/api/skills/invoke` | `{"actor":"child","id":"story.interactive"}` |

### destinations

- `dock`
- `study_desk`
- `sofa`
- `story_corner`

### roles

- `parent`
- `child`

注意：`actor` 只是模拟器中的测试角色，不是可用于实体控制的真实身份验证。HTTP 应急停止不是物理急停。
