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
npm run alex:local -- start "$HOME/alex-family" 4317
unset ALEX_PARENT_PASSWORD
```

打开 `http://127.0.0.1:4317`，使用家长账号进入首次设置，为孩子建立独立登录。默认不持久化聊天；明确决定要保存时，可在启动时设 `ALEX_CONVERSATION_PERSIST=1`。按 Ctrl+C 停止并等待进程退出。

## 离线备份与还原

```bash
npm run alex:local -- backup "$HOME/alex-family" first-backup
npm run alex:local -- verify "$HOME/alex-family" first-backup
npm run alex:local -- restore "$HOME/alex-family" first-backup "$HOME/alex-family-recovered"
```

备份只在工作区停止后执行，覆盖其状态目录顶层 JSON/JSONL，不包含父母启动密码、外部文件或未落盘的聊天。备份含家庭私有数据，保持本地私有权限；如果离开设备，请另行加密。恢复只复制到全新工作区，不覆盖现有部署。用另一个端口启动恢复副本并亲自核对档案、独立登录和所需记录，再决定是否切换。若看到写入锁仍存在，先确认进程是否真正退出，不要直接删除锁。
