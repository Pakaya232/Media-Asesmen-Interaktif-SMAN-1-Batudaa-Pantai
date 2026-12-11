import { useEffect, useRef } from 'react';

export function detectDeviceType(): string {
  const ua = navigator.userAgent || '';
  const width = window.innerWidth;
  if (/Android|iPhone|iPod/i.test(ua) || width < 640) {
    return 'HP / Mobile';
  }
  if (/iPad|Tablet/i.test(ua) || (width >= 640 && width < 1024 && 'ontouchstart' in window)) {
    return 'Tablet';
  }
  if (width >= 1600 && 'ontouchstart' in window) {
    return 'Papan Interaktif';
  }
  return 'Laptop / Desktop';
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  token: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (token && token !== 'cookie-session') {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Permintaan gagal (${res.status})`, res.status);
  }
  return data as T;
}

export interface WsEventPayload {
  type: string;
  area?: string;
  timestamp?: string;
  log?: Record<string, unknown>;
  cheatCount?: number;
  terminated?: boolean;
}

export function useRealtimeWebSocket(
  token: string | null,
  onEvent: (payload: WsEventPayload) => void
) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!token) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let disposed = false;
    let consecutiveFailures = 0;

    const connect = () => {
      if (disposed) return;
      let opened = false;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        return;
      }

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as WsEventPayload;
          onEventRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };

      ws.onopen = () => {
        opened = true;
        consecutiveFailures = 0;
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onclose = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        if (disposed) return;
        if (!opened) {
          consecutiveFailures += 1;
          // Stop infinite reconnects on serverless platforms (e.g. Vercel) without WS upgrades
          if (consecutiveFailures >= 2) return;
        }
        reconnectTimer = window.setTimeout(connect, 2500);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [token]);
}
