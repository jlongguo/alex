# R93 · Alex 离线软件 MVP 候选

用于本机软件评审，不是试点发布许可。正式发布候选仍走 R72 的检查矩阵和独立审批。

## 冻结、核对和试装

从已核对的 Draft HEAD 打包（将 SHA 替换为完整提交，不用分支名）：

    npm --silent run software:mvp -- "$SHA" /tmp/alex-mvp.tar
    git get-tar-commit-id < /tmp/alex-mvp.tar
    shasum -a 256 /tmp/alex-mvp.tar

请在受控的 Git 克隆中运行。目标文件必须不存在，且父目录已存在。打包只用 Git 提交内的跟踪内容，不包含工作区未提交的修改、未跟踪环境文件或家庭状态。命令输出提交、tar 大小和 SHA-256 供核对，不签名，不宣称 CI 通过。核对后在新目录解包并试装：

    review=$(mktemp -d)
    tar -xf /tmp/alex-mvp.tar -C "$review"
    cd "$review/alex"
    pnpm install --frozen-lockfile
    npm run build
    npm run alex:local -- init "$review/family"
    npm run alex:local -- check "$review/family"

## 软件评审清单

- 核对对应 Draft PR 和关联的 Verify 本次尝试：test、browser、sim-static、evidence-summary 均需通过。PR 的 CI 可能构建 GitHub 生成的合并提交，源码包固定的是 Draft HEAD，另用解包源码走干净构建。
- 按 [R91 本机指南](AI_TERMINAL_R91_LOCAL_WORKSPACE.md) 启动全新的家庭工作区。家长建档或补齐设置，孩子用独立 PIN 登录，在终端打开英语、故事、科学课程。 家长若为孩子布置课程，孩子可从「我的学习旅程」直接打开当前推荐，不必手动找课程。
- 只用测试账号：停机、备份、核对备份、恢复至新目录并再次登录。不要导入真实家庭数据。
- 浏览器里的识别与朗读回调是合成测试；静态仿真不等于 Gazebo 运行或实体设备验收。
- 真实供应商语音、声学、同轮完整语音和长时间运行走 [R92 验收指南](AI_TERMINAL_R92_VOICE_PILOT.md)。没有同提交真实证据时保持未验收，不部署、不签发许可。

## R94 · 自动化干净目录验收

用已复核的本地 Git checkout（`HEAD` 必须是要验收的完整提交）生成上文的归档，
记下冻结时输出的 **archiveSha256**，然后：

```bash
npm --silent run software:mvp-accept -- "$SHA" /tmp/alex-mvp.tar "$ARCHIVE_SHA256"
```

命令核对完整提交、归档摘要及 Git 生成的原始内容，只解包到独立临时目录。
用 Corepack 按项目固定版本安装锁定依赖（跳过依赖安装钩子），重新编译，
再运行包内 R91 本地工作区用例：用合成账号登录、备份、核对、恢复到新目录再登录，
同时验证拒绝损坏备份和路径错误。依赖获取可能需要访问公开 npm registry；
可用无认证 HTTP(S) 代理，不传入 registry token，运行期不继承代理或真实家庭配置。
只对可信、已审查的源码和锁文件运行，这不是执行不可信代码的沙箱。

成功时输出包含提交、摘要及实际通过检查的 JSON；任何阶段失败都退出非零且不生成成功报告。
不记录家庭数据，不覆盖工作区；不证明真实语音、声学、长跑、实体设备或发布许可。

### R95 · 冻结包离线课程验收

同一命令还会在临时测试家庭中完成英语与科学练习，保存未做完的故事，
备份后启动恢复副本，核对两门课的进度，再顺着原来选的故事分支完成第三门课。
第二个测试孩子不能读取或继续第一个孩子的故事，也不会继承课程进度。
该用例显式开启测试工作区的会话持久化，不改变产品默认设置。
验证走本机 HTTP 和真实离线课程处理逻辑，不代表浏览器、语音或真人体验验收。

R96 另测首次启动：固定端口被占用时明确报错、不影响原服务，也不留下运行锁。
省略端口后使用系统分配的回环地址，测试家长能立即登录。

### R100 · 已编译的离线试用包

在构建机器的已核对 checkout，给上述验收命令加上
`--runtime-tar /tmp/alex-offline.tar`。路径必须不存在。验收会从归档源码干净构建，
再单独解开运行包并实测家庭工作区、离线课程、启动与恢复。成功才写包并报告摘要。
目标机器需要 Node.js 22 或更高版本，但不需要 Git、pnpm、安装项目依赖或编译。

核对运行包摘要后，进入解包得到的 `alex-offline`，按照包内 `LOCAL_WORKSPACE.md`
初始化空的私有工作区并启动。此包不含家庭数据、依赖目录或发布许可。
