# Antigravity LAN Remote

English | [简体中文](./README.md)

A pure-LAN mobile remote-control extension built for the **Antigravity desktop app** (Plugin + Sidecar UI Extension). No internet relay, no `agy` CLI installation, no change to your existing desktop workflow, and it starts and stops automatically with the Antigravity desktop client.

## Key Features

- **Built-in, lifecycle-bound**: powered by the official `sidecar_sdk` (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`), so it follows the desktop app's lifecycle with zero third-party npm dependencies.
- **Offline QR pairing + two-stage secure authentication**:
  - Renders an offline-generated SVG QR code and a 6-character fallback pairing code directly in the app's right-side aux pane;
  - The QR code and pairing link carry a one-time random token (valid for 60 seconds, invalidated immediately after use) in the URL `#fragment`, which is exchanged for an HMAC-signed `HttpOnly` device session;
  - Automatically skips Clash/Surge `198.18.x.x` Fake-IP TUN virtual adapters, preferring real LAN IPs (such as `en0`), and only allows private LAN subnets by default;
  - The pane shows online phones in real time and supports kicking a single device or revoking all of them.
- **Real-time direct connection to the Language Server**:
  - The phone uses this plugin's own lightweight mobile UI (native user bubbles + character-by-character WebSocket streaming + approval cards for commands, files, tools, and questions + diff preview + model and quota display + stop button);
  - The plugin includes a built-in direct connection to the Antigravity desktop app's Language Server (Connect RPC, loopback only), so **no external service needs to be started**; this part is ported from the open-source project [`L1M80/porta`](https://github.com/L1M80/porta) (MIT, source in `porta/`, license in `plugin/sidecars/remote_hub/lib/ls/LICENSE.porta`);
  - Optionally integrates with the official `product.v1.ConversationService` to keep conversation filtering and titles identical to the desktop app.

## Installation and Usage

1. Install the plugin into the global directory `~/.gemini/config/plugins/lan-remote/`:
   ```bash
   bash install.sh
   ```
2. In the Antigravity desktop app, go to **Plugins → Installed**, find **LAN Remote** (restart the desktop app once if the list has not refreshed), and enable the plugin.
3. In any session's right-side aux pane, click **`+`** to open the **LAN Remote** pane, then click "Test Connectivity" to confirm the Language Server has been discovered.
4. Connect your phone to the same Wi-Fi and scan the QR code (or enter the 6-character fallback pairing code) to open the real-time remote control page directly.
   - The plugin discovers the Language Server from the host-provided `ANTIGRAVITY_LS_ADDRESS` or `~/.gemini/antigravity*/daemon/`; keep the desktop app running.
5. For local standalone preview and testing (without Antigravity):
   ```bash
   npm test
   npm run dev
   ```

## Acknowledgements

This project references and builds upon the open-source project [`L1M80/porta`](https://github.com/L1M80/porta) (MIT License). We sincerely thank its author l1m80 and all contributors to the project.
