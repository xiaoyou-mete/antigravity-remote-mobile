# Antigravity LAN Remote

一款内置于 **Antigravity 桌面 App** 的纯局域网手机远控扩展插件（Plugin + Sidecar UI Extension），无需外网中转、无需安装 `agy` CLI、不改变现有桌面 App 使用习惯，随反重力客户端自动启停。

## 核心特性

- **内置随 App 启停**：基于官方 `sidecar_sdk`（`SIDECAR_UI_ENTRYPOINT_AUX_PANE`），与桌面 App 生命周期一致，零第三方 npm 依赖。
- **离线二维码扫码 + 两段式安全认证**：
  - App 右侧辅助面板内直接渲染离线生成的 SVG 二维码与 6 位备用配对码；
  - 二维码通过 URL `#fragment` 携带 120 秒一次性随机令牌（扫一次立即作废），换取 HMAC 签名 `HttpOnly` 设备会话；
  - 自动跳过 Clash/Surge `198.18.x.x` Fake-IP TUN 虚拟网卡，优先选择真实局域网 IP（如 `en0`），默认仅放行私有局域网网段；
  - 面板实时展示在线手机并支持一键踢出或全部吊销。
- **毫秒级局域网 WebSocket + 断点续传**：
  - 手机锁屏、切后台、切回浏览器时自动重连并按 `stepIndex` 增量补齐漏掉的消息，彻底告别 `Lost connection to the remote instance`。
- **100% 对接桌面 App 同源数据（纯官方公开通道）**：
  - 通过官方 `product.v1.ConversationService` 读写桌面全部会话列表、新建任务、置顶/星标/归档/重命名；
  - 通过只读增量 tail 监听 `<appData>/brain/<id>/.system_generated/logs/transcript.jsonl`（与官方内置 Swarm 插件一致），支持折叠思考过程、分组工具调用、按需读取 `transcript_full.jsonl` 完整输出及查看 Markdown/图片产物；
  - 当桌面端打开本插件面板时，通过官方 `window.sidecar.agent.sendMessage` / `window.sidecar.ui.toggleConversation` 实现手机端直接向当前桌面会话续发消息与切换桌面会话。
- **两种运行模式（面板内一键切换）**：
  1. **实时直连（推荐）**：手机端使用本插件**自建轻量移动端 UI**（原生用户气泡 + WebSocket 逐字流式 + 命令/文件/工具/提问远程审批卡片 + Diff 预览 + 模型/规划模式切换 + 停止按钮）。插件内置直连 Antigravity 桌面 App 的 Language Server（Connect RPC，仅本机回环），**无需启动任何外部服务**；这部分实现移植自开源项目 [`L1M80/porta`](https://github.com/L1M80/porta)（MIT，源码见 `porta/`，许可声明见 `plugin/sidecars/remote_hub/lib/ls/LICENSE.porta`）；
  2. **内置官方只读**：仅使用官方 `ConversationService` 与只读 `transcript.jsonl` 同步。

## 安装与使用

1. 安装插件到全局目录 `~/.gemini/config/plugins/lan-remote/`：
   ```bash
   bash install.sh
   ```
2. 在 Antigravity 桌面 App 中进入 **Plugins（插件） → Installed（已安装）** 找到 **LAN Remote**（如列表尚未刷新可重启一次桌面 App），开启插件。
3. 在任意会话右侧辅助栏点击 **`+`** 打开 **LAN Remote** 面板，手机连接同一 Wi-Fi 后扫码即可直连。
4. **实时直连模式（推荐）**：无需额外步骤。在 **LAN Remote** 面板切换到 **实时直连**，点击「测试连通」确认已发现 Language Server；手机扫码认证后即可进入自研实时远控页面（原生气泡、逐字流式、完整权限审批）。
   - 插件会从宿主提供的 `ANTIGRAVITY_LS_ADDRESS` 或 `~/.gemini/antigravity*/daemon/` 发现 Language Server，请保持桌面 App 处于运行状态。
5. 如需本地独立预览与测试（脱离 Antigravity 运行）：
   ```bash
   npm test
   npm run dev
   ```
