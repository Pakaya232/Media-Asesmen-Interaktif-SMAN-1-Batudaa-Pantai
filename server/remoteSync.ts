import crypto from 'node:crypto';
import type { PortableDatabaseSnapshot } from '../src/types.js';

export interface RemotePersistentStatePayload {
  rev: number;
  updatedAt: string;
  dbInstanceId: string;
  runtimeMutations: number;
  snapshot: PortableDatabaseSnapshot;
  deletedIds: string[];
  deletedClasses: string[];
  deletedSubjects: string[];
  passwordHashes: Record<string, string>;
  sessionSecret?: string;
  rosterVersion?: number;
  sessions?: Array<{
    token: string;
    userId: string;
    expiresAt: string;
    createdAt: string;
  }>;
}

export interface RemoteSessionRecord {
  userId: string;
  expiresAt: string;
  createdAt: string;
}

const STATE_KEY = 'tka_sbp_state_v1';
const REV_KEY = 'tka_sbp_state_rev_v1';
const SESSION_SECRET_KEY = 'tka_sbp_session_secret_v1';
const SESSION_KEY_PREFIX = 'tka_sbp_sess_v1:';

function hashSessionKey(token: string): string {
  return `${SESSION_KEY_PREFIX}${crypto.createHash('sha256').update(token).digest('hex')}`;
}

function getRemoteStoreConfig(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  if (!url || !token) return null;
  if (!url.startsWith('https://') && !url.startsWith('http://')) return null;
  return { url, token };
}

export function hasRemotePersistentStore(): boolean {
  return getRemoteStoreConfig() !== null;
}

async function execRedisCommand(command: Array<string | number>): Promise<unknown> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return null;

  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    throw new Error(`Remote store HTTP ${res.status}`);
  }
  const data = (await res.json()) as { result?: unknown; error?: string };
  if (data.error) {
    throw new Error(data.error);
  }
  return data.result ?? null;
}

async function execRedisPipeline(commands: Array<Array<string | number>>): Promise<unknown[]> {
  const cfg = getRemoteStoreConfig();
  if (!cfg) return [];

  const res = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    throw new Error(`Remote store pipeline HTTP ${res.status}`);
  }
  const data = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  return Array.isArray(data) ? data.map((d) => d?.result ?? null) : [];
}

export async function fetchRemoteRevision(): Promise<number | null> {
  const raw = await execRedisCommand(['GET', REV_KEY]);
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

export async function fetchRemoteState(): Promise<RemotePersistentStatePayload | null> {
  const raw = await execRedisCommand(['GET', STATE_KEY]);
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as RemotePersistentStatePayload;
    if (!parsed || typeof parsed !== 'object' || !parsed.snapshot) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function pushRemoteState(
  buildPayload: (nextRev: number) => RemotePersistentStatePayload,
  options?: {
    expectedRev?: number;
    onRemoteNewer?: (remotePayload: RemotePersistentStatePayload) => void;
  }
): Promise<number> {
  if (!hasRemotePersistentStore()) return 0;
  const currentRev = (await fetchRemoteRevision()) || 0;
  if (
    options?.onRemoteNewer &&
    currentRev > 0 &&
    currentRev !== (options.expectedRev || 0)
  ) {
    const remotePayload = await fetchRemoteState();
    if (remotePayload) {
      options.onRemoteNewer(remotePayload);
    }
  }
  const latestRev = Math.max(currentRev, options?.expectedRev || 0);
  const nextRev = Math.max(Date.now(), latestRev + 1);
  const payload = buildPayload(nextRev);
  await execRedisPipeline([
    ['SET', STATE_KEY, JSON.stringify(payload)],
    ['SET', REV_KEY, String(nextRev)],
  ]);
  return nextRev;
}

export async function ensureRemoteSessionSecret(candidateSecret: string): Promise<string | null> {
  if (!hasRemotePersistentStore()) return null;
  try {
    const clean = candidateSecret.trim();
    const results = await execRedisPipeline([
      ...(clean.length >= 32 ? [['SET', SESSION_SECRET_KEY, clean, 'NX']] : []),
      ['GET', SESSION_SECRET_KEY],
    ]);
    const stored = results[results.length - 1];
    if (typeof stored === 'string' && stored.trim().length >= 32) {
      return stored.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveRemoteSession(
  token: string,
  record: RemoteSessionRecord,
  ttlSeconds = 30 * 24 * 60 * 60
): Promise<void> {
  if (!hasRemotePersistentStore() || !token) return;
  const safeTtl = Math.max(60, Math.round(ttlSeconds));
  await execRedisCommand([
    'SETEX',
    hashSessionKey(token),
    safeTtl,
    JSON.stringify(record),
  ]);
}

export async function getRemoteSession(token: string): Promise<RemoteSessionRecord | null> {
  if (!hasRemotePersistentStore() || !token) return null;
  try {
    const raw = await execRedisCommand(['GET', hashSessionKey(token)]);
    if (!raw || typeof raw !== 'string') return null;
    const parsed = JSON.parse(raw) as Partial<RemoteSessionRecord>;
    if (!parsed.userId || !parsed.expiresAt) return null;
    if (new Date(parsed.expiresAt).getTime() < Date.now()) {
      return null;
    }
    return {
      userId: String(parsed.userId),
      expiresAt: String(parsed.expiresAt),
      createdAt: String(parsed.createdAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export async function deleteRemoteSession(token: string): Promise<void> {
  if (!hasRemotePersistentStore() || !token) return;
  try {
    await execRedisCommand(['DEL', hashSessionKey(token)]);
  } catch {
    // ignore transient delete error
  }
}

