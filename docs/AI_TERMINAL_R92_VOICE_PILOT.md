# R92 · 语音与长时间运行验收准备

R92 的命令只检查前置条件：不联网、不调用模型、不打开麦克风或扬声器、不启动工作流。它不会输出设备名、凭据、URL 或模型值。显示设置已填也不代表通过真实验收。阻塞返回退出码 2；命令参数错误返回 1。

## 在待验收环境检查

    npm run voice:pilot-check -- provider
    npm run voice:pilot-check -- acoustic
    npm run voice:pilot-check -- full-turn
    npm run voice:pilot-check -- soak --hours 1

请在专门的测试环境通过既有安全配置注入相应变量，不要把密钥粘贴到聊天或命令行参数。仓库审批变量由授权人独立确认；前置检查不会设置这些变量。声学与整轮测试还需要带 alex-acoustic 标签的在线 Linux x64 self-hosted runner、隔离的麦克风和扬声器，以及 ALSA 工具。找到 ALSA 工具不代表硬件通路可用。

## 获得人工批准后，按以下顺序执行现有工作流

| 顺序 | 已有工作流 | 必须核对 |
|---|---|---|
| 1 | Voice Provider Runtime Acceptance (manual) | 使用专用测试额度；运行中已调用真实 ASR、LLM、TTS；以工作流报告和 Artifact 为准 |
| 2 | Real Acoustic I/O Acceptance (manual) | 隔离环境的麦克风确实回采扬声器；无家庭录音 |
| 3 | Full Voice Turn Physical E2E (manual) | 同一提交、同一运行覆盖真实声学与供应商链路；核对报告和 Artifact 证明 |
| 4 | Voice Runtime Soak (manual) | 建议先跑 1h，再决定是否以每段最多 4h 扩展 8h、24h、72h；同一提交的分段总时长不等于连续进程时长 |

长时间运行前，核对告警、失败和取消阈值、配额与测试费用。报告仅保留阶段、时延、计数等证据，不保留原始音频或文字内容。校验和续跑使用现有 soak/checkpoint 命令，不需要修改审批。没有上述真实结果时，R93 只能冻结软件候选并列出缺失验收，不能宣布语音、硬件或发布已通过。
