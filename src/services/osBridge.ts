import { useEffect, useState } from 'react';

/**
 * 新艺通 OS — Web 端（SWA）接入桥服务 (v3.1)
 *
 * 运行环境：新艺通 OS 大屏环境 (Ubuntu 24.04 Live Kiosk)
 * 本地桥服务：http://127.0.0.1:8765
 * 接口规范：
 * - GET /api/ping: 存活探测
 * - GET /api/status: 状态与配置查询
 * - POST /api/launcher: 返回启动台
 * - POST /api/desktop: 退出到原生桌面
 * - POST /api/launch: 记录开始演出事件
 *
 * 注意事项：
 * - 普通浏览器访问时连接必定失败，所有调用必须做好失败静默，不影响页面正常运行
 * - 页面首帧根据 URL 参数 os=true 作为即时依据，随后通过 /api/ping 存活探测确认
 */

export interface OsBridgeConfig {
  app_name?: string;
  server_url?: string;
  swa_url?: string;
  autostart_swa?: string;
  bubble?: string;
  os?: string;
  launcher_version?: string;
  device_mode?: string;
  return_api?: string;
  exit_api?: string;
}

export interface OsBridgeStatusResponse {
  ok: boolean;
  network?: { online?: boolean };
  server?: { ok?: boolean; status?: number };
  config?: OsBridgeConfig;
  uptime?: number;
}

const BRIDGE_ORIGIN = 'http://127.0.0.1:8765';

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

export function isInitialOsFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('os') === 'true' || params.get('os') === '1';
  } catch {
    return false;
  }
}

let inOsState = isInitialOsFromUrl();
let osConfigState: OsBridgeConfig | null = null;
const listeners = new Set<(inOs: boolean, config: OsBridgeConfig | null) => void>();

function notifyListeners() {
  listeners.forEach((fn) => {
    try {
      fn(inOsState, osConfigState);
    } catch {
      // Ignore listener error
    }
  });
}

export function subscribeOsState(
  listener: (inOs: boolean, config: OsBridgeConfig | null) => void
): () => void {
  listeners.add(listener);
  listener(inOsState, osConfigState);
  return () => {
    listeners.delete(listener);
  };
}

let detectionPromise: Promise<boolean> | null = null;

export async function detectOsEnvironment(force = false): Promise<boolean> {
  if (detectionPromise && !force) return detectionPromise;

  detectionPromise = (async () => {
    try {
      const pingResp = await fetch(`${BRIDGE_ORIGIN}/api/ping`, {
        signal: timeoutSignal(1500),
      });
      const pingData = (await pingResp.json()) as { ok?: boolean };
      if (pingData && pingData.ok) {
        inOsState = true;
        try {
          const statusResp = await fetch(`${BRIDGE_ORIGIN}/api/status`, {
            signal: timeoutSignal(1500),
          });
          const statusData = (await statusResp.json()) as OsBridgeStatusResponse;
          if (statusData && statusData.config) {
            osConfigState = statusData.config;
          }
        } catch {
          // Status fetch failure is non-fatal
        }
        notifyListeners();
        return true;
      }
    } catch {
      // Ping failed -> not running inside OS with bridge
    }

    inOsState = false;
    osConfigState = null;
    notifyListeners();
    return false;
  })();

  return detectionPromise;
}

export async function callBridge<T = { ok?: boolean }>(
  path: string,
  method: 'GET' | 'POST' = 'POST',
  body?: unknown
): Promise<T | null> {
  try {
    const url = `${BRIDGE_ORIGIN}${path.startsWith('/') ? path : `/${path}`}`;
    const resp = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: timeoutSignal(3000),
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch (err) {
    // Fail silently according to specification §5
    console.warn('[OS Bridge] Call skipped or unreachable:', path, err);
    return null;
  }
}

/**
 * 返回启动台（POST /api/launcher 或 config.return_api）
 */
export async function returnToLauncher(): Promise<boolean> {
  const apiPath = osConfigState?.return_api || '/api/launcher';
  const res = await callBridge<{ ok?: boolean; action?: string }>(apiPath, 'POST');
  return Boolean(res?.ok);
}

/**
 * 退出到原生桌面（POST /api/desktop 或 config.exit_api）
 */
export async function exitToDesktop(): Promise<boolean> {
  const apiPath = osConfigState?.exit_api || '/api/desktop';
  const res = await callBridge<{ ok?: boolean; action?: string }>(apiPath, 'POST');
  return Boolean(res?.ok);
}

/**
 * 记录开始演出事件
 */
export async function notifyLaunch(url?: string): Promise<boolean> {
  const res = await callBridge<{ ok?: boolean }>('/api/launch', 'POST', {
    url: url || (typeof window !== 'undefined' ? window.location.href : ''),
  });
  return Boolean(res?.ok);
}

export function getOsConfig(): OsBridgeConfig | null {
  return osConfigState;
}

export function isOsActive(): boolean {
  return inOsState;
}

/**
 * React Hook 获取当前是否处于 OS 环境
 */
export function useOsEnvironment(): { inOs: boolean; osConfig: OsBridgeConfig | null } {
  const [state, setState] = useState<{ inOs: boolean; osConfig: OsBridgeConfig | null }>({
    inOs: inOsState,
    osConfig: osConfigState,
  });

  useEffect(() => {
    void detectOsEnvironment();
    return subscribeOsState((inOs, osConfig) => {
      setState({ inOs, osConfig });
    });
  }, []);

  return state;
}
