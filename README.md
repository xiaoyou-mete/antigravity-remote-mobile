# Antigravity LAN Remote

[简体中文](./README.md) | [English](./README.en.md)

一款内置于 **Antigravity 桌面 App** 的纯局域网手机远控扩展插件（Plugin + Sidecar UI Extension），无需外网中转、无需安装 `agy` CLI、不改变现有桌面 App 使用习惯，随反重力客户端自动启停。

## 核心特性

- **内置随 App 启停**：基于官方 `sidecar_sdk`（`SIDECAR_UI_ENTRYPOINT_AUX_PANE`），与桌面 App 生命周期一致，零第三方 npm 依赖。
- **离线二维码扫码 + 两段式安全认证**：
  - App 右侧辅助面板内直接渲染离线生成的 SVG 二维码与 6 位备用配对码；
  - 二维码与配对链接通过 URL `#fragment` 携带 60 秒一次性随机令牌（使用一次立即作废），换取 HMAC 签名 `HttpOnly` 设备会话；
  - 自动跳过 Clash/Surge `198.18.x.x` Fake-IP TUN 虚拟网卡，优先选择真实局域网 IP（如 `en0`），默认仅放行私有局域网网段；
  - 面板实时展示在线手机并支持一键踢出或全部吊销。
- **实时直连 Language Server**：
  - 手机端使用本插件自研轻量移动端 UI（原生用户气泡 + WebSocket 逐字流式 + 命令/文件/工具/提问远程审批卡片 + Diff 预览 + 模型与额度查看 + 停止按钮）；
  - 插件内置直连 Antigravity 桌面 App 的 Language Server（Connect RPC，仅本机回环），**无需启动任何外部服务**；这部分实现移植自开源项目 [`L1M80/porta`](https://github.com/L1M80/porta)（MIT，源码见 `porta/`，许可声明见 `plugin/sidecars/remote_hub/lib/ls/LICENSE.porta`）；
  - 同时可选对接官方 `product.v1.ConversationService` 以保持与桌面端完全一致的会话过滤与标题。

## 安装与使用

1. 安装插件到全局目录 `~/.gemini/config/plugins/lan-remote/`：
   ```bash
   bash install.sh
   ```
2. 在 Antigravity 桌面 App 中进入 **Plugins（插件） → Installed（已安装）** 找到 **LAN Remote**（如列表尚未刷新可重启一次桌面 App），开启插件。
3. 在任意会话右侧辅助栏点击 **`+`** 打开 **LAN Remote** 面板，点击「测试连通」确认已发现 Language Server。
4. 手机连接同一 Wi-Fi 后扫码（或输入 6 位备用配对码）即可直连进入实时远控页面。
   - 插件会从宿主提供的 `ANTIGRAVITY_LS_ADDRESS` 或 `~/.gemini/antigravity*/daemon/` 发现 Language Server，请保持桌面 App 处于运行状态。
5. 如需本地独立预览与测试（脱离 Antigravity 运行）：
   ```bash
   npm test
   npm run dev
   ```

## 致谢

本项目参考并借鉴了开源项目 [`L1M80/porta`](https://github.com/L1M80/porta)（MIT License）的设计与实现，特此向作者 l1m80 以及该项目的所有贡献者致以诚挚的感谢。
