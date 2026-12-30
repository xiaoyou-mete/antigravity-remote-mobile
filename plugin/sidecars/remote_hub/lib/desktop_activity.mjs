/**
 * Lightweight OS desktop activity & screen-lock detector (zero npm dependencies).
 *
 * Used strictly on Level 3 (when no mobile client is active in foreground) to
 * optionally suppress external Webhook notifications while the user is actively
 * sitting in front of their desktop computer.
 *
 * Fails open (`supported: false`) whenever OS telemetry is unavailable so
 * notifications are never silently dropped.
 */
import { execFile } from 'node:child_process';

const CMD_TIMEOUT_MS = 2500;

function defaultRunCmd(command, args, timeout = CMD_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf-8', timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout || '');
    });
  });
}

export function parseMacHidIdleSeconds(output) {
  if (typeof output !== 'string' || !output) return null;
  let minSec = null;
  const re = /"HIDIdleTime"\s*=\s*(\d+)/g;
  let match;
  while ((match = re.exec(output)) !== null) {
    const ns = Number(match[1]);
    if (!Number.isFinite(ns) || ns < 0) continue;
    const sec = ns / 1e9;
    if (minSec === null || sec < minSec) minSec = sec;
  }
  return minSec;
}

export function parseMacConsoleLockState(output) {
  if (typeof output !== 'string' || !output) return null;
  const lockedMatch = /"CGSSessionScreenIsLocked"\s*=\s*(Yes|No|true|false|1|0)/i.exec(output);
  if (lockedMatch) {
    const val = lockedMatch[1].toLowerCase();
    return val === 'yes' || val === 'true' || val === '1';
  }
  // macOS omits CGSSessionScreenIsLocked inside IOConsoleUsers when the session is unlocked
  if (/"IOConsoleUsers"\s*=/.test(output)) {
    return false;
  }
  return null;
}

export function parseMacDisplayPowerState(output) {
  if (typeof output !== 'string' || !output) return null;
  const m = /"(?:DevicePowerState|CurrentPowerState)"\s*=\s*(\d+)/.exec(output);
  if (!m) return null;
  const state = Number(m[1]);
  if (!Number.isFinite(state)) return null;
  return state < 4;
}

export async function getDesktopActivity({ platform = process.platform, runCmd = defaultRunCmd } = {}) {
  if (platform === 'darwin') {
    const [hidRes, rootRes, dispRes] = await Promise.allSettled([
      runCmd('/usr/sbin/ioreg', ['-c', 'IOHIDSystem']),
      runCmd('/usr/sbin/ioreg', ['-n', 'Root', '-d1']),
      runCmd('/usr/sbin/ioreg', ['-n', 'IODisplayWrangler', '-r', '-d', '1']),
    ]);

    const idleSeconds = hidRes.status === 'fulfilled' ? parseMacHidIdleSeconds(hidRes.value) : null;
    const screenLocked = rootRes.status === 'fulfilled' ? parseMacConsoleLockState(rootRes.value) : null;
    const displayAsleep = dispRes.status === 'fulfilled' ? parseMacDisplayPowerState(dispRes.value) : null;
    const supported = idleSeconds !== null || screenLocked !== null || displayAsleep !== null;

    return { supported, idleSeconds, screenLocked, displayAsleep };
  }

  if (platform === 'win32') {
    try {
      const psScript = [
        'Add-Type @"',
        'using System; using System.Runtime.InteropServices;',
        'public static class IdleCheck {',
        '  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }',
        '  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);',
        '  public static uint GetIdleMs() { LASTINPUTINFO l = new LASTINPUTINFO(); l.cbSize = (uint)Marshal.SizeOf(l); return GetLastInputInfo(ref l) ? ((uint)Environment.TickCount - l.dwTime) : 0; }',
        '}',
        '"@',
        '[IdleCheck]::GetIdleMs()',
      ].join('\n');
      const out = await runCmd('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript]);
      const ms = Number(String(out || '').trim());
      if (Number.isFinite(ms) && ms >= 0) {
        return { supported: true, idleSeconds: ms / 1000, screenLocked: null, displayAsleep: null };
      }
    } catch {
      // Fall through to unsupported
    }
  }

  return { supported: false, idleSeconds: null, screenLocked: null, displayAsleep: null };
}

/**
 * Evaluates whether a Level 3 (mobile-offline) Webhook should be muted because
 * the user is actively using the desktop computer.
 */
export function shouldMuteForDesktop(activity, { desktopMuteMode = 'active', desktopIdleSeconds = 60 } = {}) {
  if (desktopMuteMode === 'off') return { muted: false };
  if (!activity || !activity.supported) return { muted: false };

  const isLockedOrAsleep = activity.screenLocked === true || activity.displayAsleep === true;
  if (isLockedOrAsleep) {
    return { muted: false };
  }

  if (desktopMuteMode === 'unlocked') {
    if (activity.screenLocked === false || activity.displayAsleep === false) {
      return {
        muted: true,
        reason: 'canceled_desktop_unlocked',
        idleSeconds: typeof activity.idleSeconds === 'number' ? Math.round(activity.idleSeconds) : null,
      };
    }
    return { muted: false };
  }

  // desktopMuteMode === 'active'
  const threshold = Math.max(5, Number(desktopIdleSeconds) || 60);
  if (typeof activity.idleSeconds === 'number' && activity.idleSeconds < threshold) {
    return {
      muted: true,
      reason: 'canceled_desktop_active',
      idleSeconds: Math.round(activity.idleSeconds),
    };
  }
  return { muted: false };
}
