# R91 · 在本机安装、启动以及恢复 Alex

这条路径用于 macOS/Linux 的本地软件试用。服务固定在 IPv4 回环，不公开到局域网；不会调用云模型、语音供应商或实体设备。已有 `npm start`、自定义环境和 Docker 流程保持不变。本命令不把旧目录直接迁入托管工作区，不升级运行实例。

## 初始化并启动

在当前 Alex 源码目录使用 Node.js 20 或更高版本，并安装项目锁定的 pnpm 依赖：

```bash
pnpm install --frozen-lockfile
npm run build
npm run alex:local -- init "$HOME/alex-family"
npm run alex:local -- check "$HOME/alex-family"
```

用 Bash/zsh 在私有终端读取至少 12 个字符的家长密码，不把它写入命令行历史：

```bash
printf 'Alex 家长密码: '
IFS= read -r -s ALEX_PARENT_PASSWORD
printf '\n'
export ALEX_PARENT_PASSWORD
npm run alex:local -- start "$HOME/alex-family"
unset ALEX_PARENT_PASSWORD
```

打开终端显示的 `http://127.0.0.1:<端口>`，使用家长账号进入首次设置，为孩子建立独立登录。未指定端口时由系统分配。想固定书签，可给启动命令追加 `4317`；若提示 `ALEX_SERVER_PORT_IN_USE`，去掉端口参数后重试，无需停止占用它的其他服务。默认对话和本次文字练习完成记录只留在内存，停机后都消失、不会进入备份；儿童档案和独立登录仍保存在工作区。如果家长明确选择同时保存聊天原文和课程完成记录，启动时设 `ALEX_CONVERSATION_PERSIST=1`。切回默认模式不会自动删除先前已保存的文件。按 Ctrl+C 停止并等待进程退出。如果启动器被强制终止，本地服务会尝试按正常流程停机、保存并释放它自己的写入锁；启动器遗留的操作锁不会自动清除。

如果异常退出后提示实例已存在，再运行 `check`。除了目录检查，它会分别检查工作区操作锁
和数据写入锁。看 `launchStatus`：`lock-held` 表示锁关联的 PID 有响应（不证明它一定是原服务）；
`lock-review-required` 表示锁仍在且无法判断为活跃，应保留原目录并人工核对；有独立备份时可恢复到新目录。
首次在未设置家长密码时运行 `check`，会提示 `parent-password-required`；`parentPasswordForNextStart` 区分未设置（`missing`）、不足 12 个字符（`too-short`）和已满足长度（`configured`），不输出密码。
`ready` 表示静态启动检查通过，不保证指定端口空闲。检查不会终止进程、删除锁或修改家庭数据。密码状态和 `conversationRetentionForNextStart` 都只反映当前命令环境下的下一次启动，不代表已运行实例的配置。

## 离线备份与还原

```bash
npm run alex:local -- backup "$HOME/alex-family" first-backup
npm run alex:local -- backups "$HOME/alex-family"
npm run alex:local -- verify "$HOME/alex-family" first-backup
npm run alex:local -- restore "$HOME/alex-family" first-backup "$HOME/alex-family-recovered"
```

不记得备份名时，用 `backups` 查看。它只读目录和清单文件的修改时间，不读取备份内容。
`manifest-present` 只代表发现清单，不证明备份完整；选定后先运行 `verify`。 如果创建过程失败并提示源文件在复制期间变化，保留失败目录供核对；它没有完成清单，不能校验或恢复。确认服务已停止后，用新的备份名重试，不要手工补写清单。

备份只在工作区停止后执行，覆盖其状态目录顶层 JSON/JSONL。备份逐个复制并校验文件，不把整份家庭状态加载到内存。不包含父母启动密码、外部文件或未落盘的聊天。备份含家庭私有数据，保持本地私有权限；如果离开设备，请另行加密。恢复只复制到全新工作区，不覆盖现有部署。让系统分配端口启动恢复副本并亲自核对档案、独立登录和所需记录，再决定是否切换。若看到写入锁仍存在，先确认进程是否真正退出，不要直接删除锁。

## 在工作区外备份并在原目录丢失后恢复

关停 Alex，把备份直接写到工作区外一个仅本人可访问的父目录。下面的 `mkdir` 只需运行一次，
用新的备份目录名保存后续快照：

```bash
mkdir -m 700 "$HOME/alex-saved-backups"
npm run alex:local -- backup-to "$HOME/alex-family" "$HOME/alex-saved-backups/first"
```

新备份目录必须不存在，不能与原工作区重叠。命令使用原备份校验且不会覆盖旧备份。
保留整个目录（含 `backup-manifest.json` 和清单中的文件）。只放在同一块磁盘不能防磁盘损坏；
备份未加密，如要带离此设备，请另行加密，并在本人可访问的私有位置解密。

```bash
npm run alex:local -- restore-from "$HOME/alex-saved-backups/first" "$HOME/alex-family-recovered"
```

不需要原工作区或原机器。目标目录必须不存在，父目录须已存在。只恢复校验通过的备份，
不会改动备份；恢复后仍需按上面的步骤设置启动用家长密码、启动新目录并核对资料。
校验验证文件与清单相符，不代表备份来自可信来源；只用自己留存的备份。

### 启动时发现家庭状态无效

如果启动报出状态文件错误，Alex 不会重置该文件或打开服务。初始化失败会尝试释放本次进程自己的写入锁。先保留原目录，从可信备份恢复到新目录后重试。若仍报告 `lock-review-required`，按上面的只读检查流程确认；不要自动清除崩溃残留的锁。

在 Linux 或 macOS 的终端里，即使还没显示本机地址，也可用 Ctrl+C 正常取消启动。等待命令退出，再启动同一工作区；强制终止进程不等同于正常取消。

恢复选定备份时，请先让同步软件完成同步。若复制中备份文件改变，Alex 会停止，不会把失败目录标记为可启动；用确认有效的备份恢复到另一个新目录。

家长重置儿童 PIN 导致旧会话退出时，原学习者未发送的文字会从公共设备的浏览器输入框清除。已送达服务端的旧轮次仍遵循该家庭的保留设置，但迟到回复不会显示给下一个登录的孩子。
