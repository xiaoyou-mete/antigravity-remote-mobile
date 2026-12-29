# Antigravity LAN Remote 安装与体验说明

这是一款运行在 **Antigravity 桌面 App** 内的局域网手机远控插件，通过手机浏览器直接扫码连接本机（零外网中转），支持实时流式输出、原生消息气泡以及命令 / 文件 / 工具 / 提问远程审批。

---

## 一、环境要求

- 已安装并登录 **Antigravity 桌面 App**
- 电脑已安装 **Node.js ≥ 18**（终端输入 `node -v` 可检查）
- 电脑与手机连接在**同一个 Wi-Fi / 局域网**下

---

## 二、安装插件

先解压收到的 `lan-remote-0.1.0.zip`，然后按你的系统操作：

### macOS / Linux

打开终端，进入解压后的目录，运行：

```bash
bash install.sh
```

脚本会把插件复制到 `~/.gemini/config/plugins/lan-remote/`。

### Windows

将解压目录中的 **`plugin` 文件夹里面的内容**（应包含 `plugin.json`、`assets/`、`sidecars/`）复制到：

```text
%USERPROFILE%\.gemini\config\plugins\lan-remote\
```

> 可以在资源管理器地址栏直接粘贴上面的路径回车打开；如果 `lan-remote` 目录不存在，新建一个即可。

---

## 三、启用插件并扫码连接

1. 打开 **Antigravity 桌面 App**，进入 **Plugins → Installed**，找到 **LAN Remote** 并开启开关。
   - 如果列表里还没看到 **LAN Remote**，完全退出并重启一次桌面 App 后再查看。
2. 打开任意会话，点击右侧辅助栏的 **`+`**，选择 **LAN Remote** 打开管理面板。
3. **切换运行模式（重要）**：
   - 在面板的「运行模式」中，把默认的「内置官方只读」切换为 **「实时直连（推荐）」**。
   - 点击 **「测试连通」**，确认状态显示已发现本机 Language Server（请保持桌面 App 处于运行状态）。
4. 手机连接同一个 Wi-Fi，用系统相机或浏览器扫描面板上的二维码即可打开远控页面；如不方便扫码，也可在手机浏览器打开面板显示的地址并输入 6 位备用配对码。

---

## 四、常见问题

### 1. 手机扫码后打不开 / 加载超时
- 确认手机和电脑在同一个 Wi-Fi 下（不要一个连访客 Wi-Fi 或开启 AP 隔离）。
- 首次启动时如果 macOS / Windows 弹出防火墙提示，请**允许 `node` 接受入站连接**（默认端口为 `8787`）。
- 如果电脑开了 Clash / Surge 等代理的 TUN 模式，插件会自动跳过 `198.18.x.x` 虚拟网卡；若仍选错地址，可在面板「网络设置」中手动选择真实局域网 IP（如 `192.168.x.x`）。
- 如果 `8787` 端口被占用，可在面板「网络设置 → 监听端口」修改为其他 `1024-65535` 之间的端口。

### 2. 面板提示未发现 Language Server
- 确认 Antigravity 桌面 App 正在运行，并且插件是从桌面 App 内打开的。
- 重启一次桌面 App 后再点 **「测试连通」**。

### 3. 只能看不能发消息 / 没有审批卡片
- 检查面板顶部的「运行模式」是否已切换为 **「实时直连（推荐）」**。默认的「内置官方只读」模式不包含实时流式和审批功能。

### 4. 如何卸载
- 在 Antigravity 桌面 App 的 **Plugins → Installed → LAN Remote** 中关闭/卸载，或直接删除：
  - macOS / Linux：`~/.gemini/config/plugins/lan-remote/`
  - Windows：`%USERPROFILE%\.gemini\config\plugins\lan-remote\`

---

## 五、安全与许可说明

- 插件默认仅放行私有局域网网段，二维码为 120 秒一次性有效令牌，配对后可在桌面面板查看在线设备并随时一键踢出或全部吊销。请**不要**将监听端口直接映射暴露到公网。
- 「实时直连」模块（`lib/ls/`）移植自开源项目 [L1M80/porta](https://github.com/L1M80/porta)（MIT 协议，许可声明见 `plugin/sidecars/remote_hub/lib/ls/LICENSE.porta`），其依赖 Antigravity Language Server 的未公开内部接口；如你的桌面 App 版本与开发者不同导致异常，欢迎截图反馈。
