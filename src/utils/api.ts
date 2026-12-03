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
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Permintaan gagal (${res.status})`);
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

    const connect = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      ws = new WebSocket(wsUrl);

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as WsEventPayload;
          onEventRef.current(parsed);
        } catch {
          // ignore malformed messages
        }
      };

      ws.onopen = () => {
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onclose = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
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
