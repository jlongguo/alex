# R82：隔离 Provider 故障实测与音频子进程回收

## 本轮范围

R81 协调器只有注入式 adapter。R82 让 ASR、LLM、PCM TTS 现有业务 adapter 经由真正的本机 HTTP/TCP 请求遭遇 503、连接等待超时和奇数长度 PCM，然后验证三个 adapter 恢复正常。固定 loopback 地址和固定测试凭据，不接触云端服务；只证明隔离传输与业务契约。

真实 Full Voice Turn 的 ALSA 进程在 spawn 时即订阅 close/error，支持快速退出、启动失败、超时回收及双进程 finally 清理。录音窗口按实际 PCM 长度计算，避免固定五秒截断长回复。仅终止本次启动的子进程，不修改系统网络、驱动或设备状态。

## 验证与限制

执行 `node --test tests/r82-voice-fault-adapters.test.mjs`。普通 CI 使用本机测试 HTTP 服务和 Node 子进程，不调用真实 Provider 或声卡。测试结果不能冒充实际供应商故障、设备热插拔、真实房间 AEC、连续 Soak 或 Release Permit。

R81 协调器的超时 AbortSignal 需要 adapter 合作；无法保证任意第三方 adapter 在取消后不会继续运行。实际硬件故障演练仍需专用物理 runner、明确授权和真实恢复观察。输出回采的能量判定不证明整句语音语义一致。
