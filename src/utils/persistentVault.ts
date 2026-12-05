import type { PortableDatabaseSnapshot } from '../types';

const DB_NAME = 'tka_sbp_persistent_vault_v1';
const STORE_NAME = 'snapshots';

export interface StoredVaultEntry {
  vaultKey: string;
  dbInstanceId: string;
  runtimeMutations: number;
  savedAt: string;
  deletedIds?: string[];
  snapshot: PortableDatabaseSnapshot;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB tidak tersedia'));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'vaultKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Gagal membuka IndexedDB'));
  });
}

export async function saveVaultBackup(entry: StoredVaultEntry): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Fallback to localStorage if IndexedDB blocked
    try {
      window.localStorage.setItem(`tka_vault_${entry.vaultKey}`, JSON.stringify(entry));
    } catch {
      // Ignore quota errors
    }
  }
}

export async function loadVaultBackup(vaultKey: string): Promise<StoredVaultEntry | null> {
  try {
    const db = await openVaultDb();
    const res = await new Promise<StoredVaultEntry | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(vaultKey);
      req.onsuccess = () => resolve((req.result as StoredVaultEntry) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (res) return res;
  } catch {
    // Fallback check below
  }

  try {
    const raw = window.localStorage.getItem(`tka_vault_${vaultKey}`);
    return raw ? (JSON.parse(raw) as StoredVaultEntry) : null;
  } catch {
    return null;
  }
}

export function countMissingRecords(
  vaultSnapshot: PortableDatabaseSnapshot,
  serverSnapshot: PortableDatabaseSnapshot,
  deletedIds: string[] = []
): number {
  const deleted = new Set([
    ...deletedIds,
    ...(vaultSnapshot.deletedIds || []),
    ...(serverSnapshot.deletedIds || []),
  ]);
  const sUsers = new Set(serverSnapshot.users.map((u) => u.id));
  const sTokens = new Set(serverSnapshot.tokens.map((t) => t.id));
  const sQuestions = new Set(serverSnapshot.questions.map((q) => q.id));
  const sAttempts = new Set(serverSnapshot.examAttempts.map((a) => a.id));
  const sLogs = new Set(serverSnapshot.cheatLogs.map((c) => c.id));

  let missing = 0;
  for (const u of vaultSnapshot.users) if (!sUsers.has(u.id) && !deleted.has(u.id)) missing++;
  for (const t of vaultSnapshot.tokens) if (!sTokens.has(t.id) && !deleted.has(t.id)) missing++;
  for (const q of vaultSnapshot.questions) if (!sQuestions.has(q.id) && !deleted.has(q.id)) missing++;
  for (const a of vaultSnapshot.examAttempts) if (!sAttempts.has(a.id) && !deleted.has(a.id)) missing++;
  for (const c of vaultSnapshot.cheatLogs) if (!sLogs.has(c.id) && !deleted.has(c.id)) missing++;
  return missing;
}

export function downloadBackupJsonFile(snapshot: PortableDatabaseSnapshot, filenamePrefix = 'backup-asesmen-sbp') {
  const dateStr = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
