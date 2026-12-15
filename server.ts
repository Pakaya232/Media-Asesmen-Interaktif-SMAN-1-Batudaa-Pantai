import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  addClassGlobally,
  addSubjectGlobally,
  buildLiveMonitorData,
  buildPortableSnapshot,
  buildQuestionAnalysis,
  buildSyncDiagnostics,
  computeAutoScoreRatio,
  computeTokenExpiresAt,
  db,
  deleteClassGlobally,
  deleteSubjectGlobally,
  ensureRemoteSessionSecretSynced,
  ensureRemoteStateSynced,
  flushRemoteStateIfDirty,
  genId,
  generateNextStudentUsername,
  generateTokenCode,
  getAttemptLabel,
  getAssessmentSettings,
  getClassList,
  getDbInstanceMeta,
  getQuestionsForSubjectAndClass,
  getQuestionTargetClasses,
  getSessionSigningSecret,
  getSubjectList,
  getTokenTargetClasses,
  hashPassword,
  markRemoteStateDirty,
  mergeSnapshotIntoDb,
  normalizeTargetClasses,
  nowIso,
  questionMatchesAnyClass,
  questionMatchesClass,
  recalculateAttemptScore,
  renameClassGlobally,
  renameSubjectGlobally,
  rowToAttempt,
  rowToQuestion,
  rowToRemedialRequest,
  rowToToken,
  rowToUser,
  sanitizeQuestionForStudent,
  saveAssessmentSettings,
  seedDatabaseIfNeeded,
  shuffleArray,
  syncDevSnapshotIfApplicable,
  tokenMatchesAnyClass,
  tokenMatchesClass,
  verifyPassword,
} from './server/db.js';
import {
  deleteRemoteSession,
  getRemoteSession,
  hasRemotePersistentStore,
  saveRemoteSession,
} from './server/remoteSync.js';
import type {
  ExamAttempt,
  Question,
  RemedialRequest,
  SemesterType,
  StudentAnswerRecord,
  UserAccount,
} from './src/types.js';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_QUESTION_DURATION,
  DEFAULT_SEMESTER,
  normalizeSemester,
} from './src/types.js';

seedDatabaseIfNeeded();

const isServerless = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '30mb' }));

app.use('/api', async (_req, res, next) => {
  try {
    await ensureRemoteStateSynced();
  } catch {
    // ignore transient sync failure
  }
  if (hasRemotePersistentStore()) {
    const origJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      flushRemoteStateIfDirty()
        .catch(() => {
          // ignore remote push failure so response still completes
        })
        .finally(() => {
          origJson(body);
        });
      return res;
    }) as Response['json'];
  }
  next();
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    isServerless,
    hasPersistentStorage: !isServerless || hasRemotePersistentStore(),
    hasSessionSecret: !isServerless || Boolean((process.env.SESSION_SECRET || '').trim()) || hasRemotePersistentStore(),
  });
});

app.get('/api/settings/public', (_req: Request, res: Response) => {
  res.json({ settings: getAssessmentSettings() });
});

interface AuthenticatedRequest extends Request {
  user?: UserAccount;
  sessionToken?: string;
}

interface WsClientMeta {
  ws: WebSocket;
  user: UserAccount;
}

const wsClients = new Set<WsClientMeta>();
const onlineStudentIds = new Set<string>();

function refreshOnlineStudents() {
  onlineStudentIds.clear();
  for (const client of wsClients) {
    if (client.ws.readyState === WebSocket.OPEN && client.user.role === 'student') {
      onlineStudentIds.add(client.user.id);
    }
  }
}

function broadcastToStaff(payload: Record<string, unknown>) {
  const msg = JSON.stringify(payload);
  for (const client of wsClients) {
    if (
      client.ws.readyState === WebSocket.OPEN &&
      (client.user.role === 'admin' || client.user.role === 'teacher')
    ) {
      client.ws.send(msg);
    }
  }
}

function broadcastSyncToAll(area: string) {
  const msg = JSON.stringify({ type: 'sync:updated', area, timestamp: nowIso() });
  for (const client of wsClients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msg);
    }
  }
}

function signSessionToken(userId: string, expiresAtMs: number): string {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      exp: expiresAtMs,
      jti: crypto.randomBytes(12).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(payload)
    .digest('base64url');
  return `v1.${payload}.${sig}`;
}

function verifySignedSessionToken(token: string): { uid: string; exp: number } | null {
  if (!token.startsWith('v1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
    };
    if (!parsed.uid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return { uid: String(parsed.uid), exp: parsed.exp };
  } catch {
    return null;
  }
}

function getUserByBearerToken(token: string | undefined): UserAccount | null {
  if (!token || token === 'cookie-session') return null;
  const session = db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .get(token) as { user_id: string; expires_at: string } | undefined;

  let userId: string | null = null;
  if (session) {
    if (new Date(session.expires_at).getTime() < Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    userId = session.user_id;
  } else {
    const verified = verifySignedSessionToken(token);
    if (!verified) return null;
    userId = verified.uid;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!userRow) return null;
  const user = rowToUser(userRow);
  if (!user.isActive) return null;
  return user;
}

async function resolveUserFromTokenAsync(token: string | undefined): Promise<UserAccount | null> {
  if (!token || token === 'cookie-session') return null;
  const direct = getUserByBearerToken(token);
  if (direct) return direct;

  if (!hasRemotePersistentStore()) return null;

  try {
    await ensureRemoteSessionSecretSynced();
    const afterSecretSync = getUserByBearerToken(token);
    if (afterSecretSync) return afterSecretSync;

    const remoteSess = await getRemoteSession(token);
    if (!remoteSess) return null;

    db.prepare(
      'INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
    ).run(token, remoteSess.userId, remoteSess.expiresAt, remoteSess.createdAt);

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(remoteSess.userId) as
      | Record<string, unknown>
      | undefined;
    if (!userRow) return null;
    const user = rowToUser(userRow);
    if (!user.isActive) return null;
    return user;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function buildSessionCookieHeader(req: Request, token: string, maxAgeSeconds: number): string {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `tka_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization || '';
    const rawBearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bearerToken = rawBearer && rawBearer !== 'cookie-session' ? rawBearer : '';
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies['tka_session'] || '';
    const token = bearerToken || cookieToken;

    // Enforce CSRF protection when authenticating via cookie on mutating routes
    if (!bearerToken && cookieToken && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
      const origin = req.headers.origin || '';
      const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
      let originMatches = false;
      if (origin && expectedHost) {
        try {
          originMatches = new URL(origin).host === expectedHost;
        } catch {
          originMatches = false;
        }
      }
      if (!hasCustomHeader && !originMatches) {
        res.status(403).json({ error: 'Permintaan tidak terverifikasi.' });
        return;
      }
    }

    const user = await resolveUserFromTokenAsync(token);
    if (!user) {
      res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.' });
      return;
    }
    req.user = user;
    req.sessionToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

function requireRole(...roles: UserAccount['role'][]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Anda tidak memiliki izin akses untuk fitur ini.' });
      return;
    }
    next();
  };
}

// ---------- AUTH ROUTES ----------

app.post('/api/auth/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      res.status(400).json({ error: 'Username dan password wajib diisi.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM users WHERE lower(username) = lower(?)')
      .get(username) as Record<string, unknown> | undefined;

    if (!row || !verifyPassword(password, String(row.password_hash))) {
      res.status(401).json({ error: 'Username atau password salah.' });
      return;
    }

    const user = rowToUser(row);
    if (!user.isActive) {
      res.status(403).json({ error: 'Akun Anda sedang dinonaktifkan oleh Admin/Guru. Hubungi operator sekolah.' });
      return;
    }

    await ensureRemoteSessionSecretSynced();

    const expiresAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const token = signSessionToken(user.id, expiresAtMs);
    const createdAt = nowIso();
    const expiresAt = new Date(expiresAtMs).toISOString();
    db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
      token,
      user.id,
      expiresAt,
      createdAt
    );

    if (hasRemotePersistentStore()) {
      await saveRemoteSession(token, { userId: user.id, expiresAt, createdAt }, 30 * 24 * 60 * 60).catch(
        () => {
          // Fallback to snapshot flush if dedicated session write transiently fails
          markRemoteStateDirty();
        }
      );
    }

    res.setHeader('Set-Cookie', buildSessionCookieHeader(req, token, 30 * 24 * 60 * 60));
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (req.sessionToken) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
      await deleteRemoteSession(req.sessionToken);
    }
    res.setHeader('Set-Cookie', buildSessionCookieHeader(req, '', 0));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.user, token: req.sessionToken });
});

// ---------- USER MANAGEMENT (ADMIN & TEACHER) ----------

app.get('/api/users', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const roleFilter = String(req.query.role || '');
  let rows: Array<Record<string, unknown>>;
  if (req.user!.role === 'teacher') {
    rows = db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY created_at DESC").all() as Array<
      Record<string, unknown>
    >;
  } else if (roleFilter) {
    rows = db.prepare('SELECT * FROM users WHERE role = ? ORDER BY created_at DESC').all(roleFilter) as Array<
      Record<string, unknown>
    >;
  } else {
    rows = db.prepare("SELECT * FROM users WHERE role != 'admin' ORDER BY role ASC, created_at DESC").all() as Array<
      Record<string, unknown>
    >;
  }
  res.json({ users: rows.map(rowToUser) });
});

app.post('/api/users', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const role = String(req.body?.role || 'student') as UserAccount['role'];
  if (req.user!.role === 'teacher' && role !== 'student') {
    res.status(403).json({ error: 'Guru hanya dapat menambahkan akun Murid.' });
    return;
  }
  if (role !== 'teacher' && role !== 'student') {
    res.status(400).json({ error: 'Role tidak valid.' });
    return;
  }

  const fullName = String(req.body?.fullName || '').trim();
  let username = String(req.body?.username || '').trim();
  const subjects: string[] = Array.isArray(req.body?.subjects)
    ? req.body.subjects.map((s: unknown) => String(s).trim()).filter(Boolean)
    : [];
  const classes: string[] = Array.isArray(req.body?.classes)
    ? req.body.classes.map((c: unknown) => String(c).trim()).filter(Boolean)
    : [];
  const isActive = req.body?.isActive === false ? 0 : 1;

  if (!fullName) {
    res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
    return;
  }

  if (role === 'student' && !username) {
    username = generateNextStudentUsername();
  }
  if (!username) {
    res.status(400).json({ error: 'Username wajib diisi.' });
    return;
  }

  const dup = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username);
  if (dup) {
    res.status(409).json({ error: `Username "${username}" sudah digunakan.` });
    return;
  }

  const defaultPass = role === 'teacher' ? 'Guru123' : 'Murid123';
  const id = genId(role === 'teacher' ? 'usr_guru' : 'usr_murid');
  const createdAt = nowIso();

  db.prepare(
    `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    username,
    hashPassword(defaultPass),
    fullName,
    role,
    JSON.stringify(subjects),
    JSON.stringify(classes),
    isActive,
    createdAt
  );

  const created = rowToUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown>);
  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('users');
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  res.status(201).json({ user: created });
});

app.post(
  '/api/users/bulk-students',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const className = String(req.body?.className || '').trim();
    const rawStudents = Array.isArray(req.body?.students) ? req.body.students : [];

    if (!className) {
      res.status(400).json({ error: 'Kelas tujuan wajib dipilih.' });
      return;
    }
    if (rawStudents.length === 0) {
      res.status(400).json({ error: 'Daftar murid tidak boleh kosong.' });
      return;
    }

    const defaultHash = hashPassword('Murid123');
    const createdAt = nowIso();
    const insertStmt = db.prepare(
      `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'student', '[]', ?, 1, ?)`
    );

    const createdUsers: UserAccount[] = [];
    const seenUsernames = new Set<string>();

    db.exec('BEGIN');
    try {
      for (const item of rawStudents) {
        const fullName = String(item?.fullName || '').trim();
        if (!fullName) continue;

        let username = String(item?.username || '').trim();
        if (username) {
          const dup = db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username);
          if (dup || seenUsernames.has(username.toLowerCase())) {
            username = '';
          }
        }
        if (!username) {
          do {
            username = generateNextStudentUsername(seenUsernames);
          } while (seenUsernames.has(username.toLowerCase()));
        }
        seenUsernames.add(username.toLowerCase());

        const id = genId('usr_murid');
        insertStmt.run(id, username, defaultHash, fullName, JSON.stringify([className]), createdAt);

        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown>;
        createdUsers.push(rowToUser(row));
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan daftar murid.' });
      return;
    }

    if (createdUsers.length === 0) {
      res.status(400).json({ error: 'Tidak ada nama murid valid untuk ditambahkan.' });
      return;
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('users');
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    res.status(201).json({ users: createdUsers, count: createdUsers.length });
  }
);

app.put('/api/users/:id', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const targetRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!targetRow) {
    res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    return;
  }
  const target = rowToUser(targetRow);
  if (target.role === 'admin') {
    res.status(403).json({ error: 'Akun Admin utama tidak dapat diubah lewat endpoint ini.' });
    return;
  }
  if (req.user!.role === 'teacher' && target.role !== 'student') {
    res.status(403).json({ error: 'Guru hanya dapat mengubah data Murid.' });
    return;
  }

  const fullName = req.body?.fullName !== undefined ? String(req.body.fullName).trim() : target.fullName;
  const username = req.body?.username !== undefined ? String(req.body.username).trim() : target.username;
  const subjects = Array.isArray(req.body?.subjects)
    ? req.body.subjects.map((s: unknown) => String(s).trim()).filter(Boolean)
    : target.subjects;
  const classes = Array.isArray(req.body?.classes)
    ? req.body.classes.map((c: unknown) => String(c).trim()).filter(Boolean)
    : target.classes;
  const isActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : target.isActive ? 1 : 0;

  if (!fullName || !username) {
    res.status(400).json({ error: 'Nama lengkap dan username wajib diisi.' });
    return;
  }

  const dup = db
    .prepare('SELECT id FROM users WHERE lower(username) = lower(?) AND id != ?')
    .get(username, target.id);
  if (dup) {
    res.status(409).json({ error: `Username "${username}" sudah digunakan.` });
    return;
  }

  db.prepare(
    'UPDATE users SET username = ?, full_name = ?, subjects_json = ?, classes_json = ?, is_active = ? WHERE id = ?'
  ).run(username, fullName, JSON.stringify(subjects), JSON.stringify(classes), isActive, target.id);

  if (target.role === 'student' && (username !== target.username || fullName !== target.fullName)) {
    db.prepare('UPDATE exam_attempts SET student_username = ?, student_name = ? WHERE student_id = ?').run(
      username,
      fullName,
      target.id
    );
    db.prepare('UPDATE remedial_requests SET student_username = ?, student_name = ? WHERE student_id = ?').run(
      username,
      fullName,
      target.id
    );
  }

  if (isActive === 0) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }

  const updated = rowToUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id) as Record<string, unknown>);
  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('users');
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  res.json({ user: updated });
});

app.post(
  '/api/users/:id/reset-password',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const targetRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!targetRow) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    const target = rowToUser(targetRow);
    if (target.role === 'admin') {
      res.status(403).json({ error: 'Tidak dapat mereset akun Admin utama.' });
      return;
    }
    if (req.user!.role === 'teacher' && target.role !== 'student') {
      res.status(403).json({ error: 'Guru hanya dapat mereset password Murid.' });
      return;
    }

    const defaultPass = target.role === 'teacher' ? 'Guru123' : 'Murid123';
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(defaultPass), target.id);
    res.json({ ok: true, defaultPassword: defaultPass });
  }
);

app.delete('/api/users/:id', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const targetRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!targetRow) {
    res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    return;
  }
  const target = rowToUser(targetRow);
  if (target.role === 'admin') {
    res.status(403).json({ error: 'Akun Admin tidak dapat dihapus.' });
    return;
  }
  if (req.user!.role === 'teacher' && target.role !== 'student') {
    res.status(403).json({ error: 'Guru hanya dapat menghapus data Murid.' });
    return;
  }
  const cascadedIds: string[] = [target.id];
  const tokRows = db.prepare('SELECT id FROM tokens WHERE teacher_id = ?').all(target.id) as Array<{ id: string }>;
  for (const r of tokRows) cascadedIds.push(r.id);
  const qRows = db.prepare('SELECT id FROM questions WHERE teacher_id = ?').all(target.id) as Array<{ id: string }>;
  for (const r of qRows) cascadedIds.push(r.id);
  const attRows = db
    .prepare('SELECT id FROM exam_attempts WHERE student_id = ?')
    .all(target.id) as Array<{ id: string }>;
  for (const r of attRows) cascadedIds.push(r.id);

  db.prepare('DELETE FROM cheat_logs WHERE student_id = ?').run(target.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  syncDevSnapshotIfApplicable({ deletedIds: cascadedIds });
  broadcastSyncToAll('users');
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  res.json({ ok: true, deletedId: target.id });
});

app.post(
  '/api/users/bulk-delete',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu pengguna untuk dihapus.' });
      return;
    }

    const cascadedIds: string[] = [];
    const deletedUserIds: string[] = [];

    db.exec('BEGIN');
    try {
      for (const id of rawIds) {
        const targetRow = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!targetRow) continue;
        const target = rowToUser(targetRow);
        if (target.role === 'admin') continue;
        if (req.user!.role === 'teacher' && target.role !== 'student') continue;

        cascadedIds.push(target.id);
        deletedUserIds.push(target.id);

        const tokRows = db.prepare('SELECT id FROM tokens WHERE teacher_id = ?').all(target.id) as Array<{ id: string }>;
        for (const r of tokRows) cascadedIds.push(r.id);
        const qRows = db.prepare('SELECT id FROM questions WHERE teacher_id = ?').all(target.id) as Array<{ id: string }>;
        for (const r of qRows) cascadedIds.push(r.id);
        const attRows = db
          .prepare('SELECT id FROM exam_attempts WHERE student_id = ?')
          .all(target.id) as Array<{ id: string }>;
        for (const r of attRows) cascadedIds.push(r.id);

        db.prepare('DELETE FROM cheat_logs WHERE student_id = ?').run(target.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
        db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menghapus data terpilih.' });
      return;
    }

    if (deletedUserIds.length === 0) {
      res.status(400).json({ error: 'Tidak ada data yang memenuhi izin untuk dihapus.' });
      return;
    }

    syncDevSnapshotIfApplicable({ deletedIds: cascadedIds });
    broadcastSyncToAll('users');
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    res.json({ ok: true, deletedCount: deletedUserIds.length, deletedIds: deletedUserIds });
  }
);

app.post(
  '/api/users/bulk-move-class',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const targetClassName = String(req.body?.targetClassName || '').trim();

    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu murid yang akan dipindahkan kelasnya.' });
      return;
    }
    if (!targetClassName) {
      res.status(400).json({ error: 'Kelas tujuan wajib dipilih.' });
      return;
    }

    if (!getClassList().includes(targetClassName)) {
      addClassGlobally(targetClassName, req.user);
    }

    let movedCount = 0;
    const classesJson = JSON.stringify([targetClassName]);
    db.exec('BEGIN');
    try {
      const updateStmt = db.prepare("UPDATE users SET classes_json = ? WHERE id = ? AND role = 'student'");
      for (const id of rawIds) {
        const result = updateStmt.run(classesJson, id);
        if (Number(result.changes || 0) > 0) movedCount++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memindahkan kelas murid.' });
      return;
    }

    if (movedCount === 0) {
      res.status(404).json({ error: 'Tidak ada data murid yang ditemukan untuk dipindahkan.' });
      return;
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('users');
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    res.json({ ok: true, movedCount, targetClassName });
  }
);

app.get('/api/users/generate-username', requireAuth, requireRole('admin', 'teacher'), (_req, res: Response) => {
  res.json({ username: generateNextStudentUsername() });
});

// ---------- CLASS MANAGEMENT ROUTES (ADMIN & TEACHER) ----------

app.get('/api/classes', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ classes: getClassList() });
});

app.post('/api/classes', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Nama kelas wajib diisi.' });
    return;
  }
  const classes = addClassGlobally(name, req.user);
  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('classes');
  res.status(201).json({ classes });
});

app.put('/api/classes', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const oldName = String(req.body?.oldName || '').trim();
  const newName = String(req.body?.newName || '').trim();
  if (!oldName || !newName) {
    res.status(400).json({ error: 'Nama kelas lama dan nama kelas baru wajib diisi.' });
    return;
  }
  try {
    const result = renameClassGlobally(oldName, newName);
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('classes');
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengubah nama kelas.' });
  }
});

app.delete(
  '/api/classes/:name',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const name = decodeURIComponent(String(req.params.name || '')).trim();
    if (!name) {
      res.status(400).json({ error: 'Nama kelas wajib diisi.' });
      return;
    }
    try {
      const result = deleteClassGlobally(name);
      syncDevSnapshotIfApplicable();
      broadcastSyncToAll('classes');
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menghapus kelas.' });
    }
  }
);

// ---------- SUBJECT MANAGEMENT ROUTES (ADMIN & TEACHER) ----------

app.get('/api/subjects', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ subjects: getSubjectList() });
});

app.post('/api/subjects', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Nama mata pelajaran wajib diisi.' });
    return;
  }
  const subjects = addSubjectGlobally(name, req.user);
  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('subjects');
  res.status(201).json({ subjects });
});

app.put('/api/subjects', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const oldName = String(req.body?.oldName || '').trim();
  const newName = String(req.body?.newName || '').trim();
  if (!oldName || !newName) {
    res.status(400).json({ error: 'Nama mata pelajaran lama dan baru wajib diisi.' });
    return;
  }
  try {
    const result = renameSubjectGlobally(oldName, newName);
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('subjects');
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengubah nama mata pelajaran.' });
  }
});

app.delete(
  '/api/subjects/:name',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const name = decodeURIComponent(String(req.params.name || '')).trim();
    if (!name) {
      res.status(400).json({ error: 'Nama mata pelajaran wajib diisi.' });
      return;
    }
    try {
      const result = deleteSubjectGlobally(name);
      syncDevSnapshotIfApplicable();
      broadcastSyncToAll('subjects');
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menghapus mata pelajaran.' });
    }
  }
);

app.put(
  '/api/settings',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const activeSemester =
      req.body?.activeSemester !== undefined
        ? normalizeSemester(req.body.activeSemester)
        : undefined;
    const activeAcademicYear =
      typeof req.body?.activeAcademicYear === 'string' && req.body.activeAcademicYear.trim()
        ? req.body.activeAcademicYear.trim()
        : undefined;
    const academicYears = Array.isArray(req.body?.academicYears)
      ? req.body.academicYears.map((y: unknown) => String(y || '').trim()).filter(Boolean)
      : undefined;

    const settings = saveAssessmentSettings({
      ...(activeSemester !== undefined ? { activeSemester } : {}),
      ...(activeAcademicYear !== undefined ? { activeAcademicYear } : {}),
      ...(academicYears !== undefined ? { academicYears } : {}),
    });

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('settings');
    broadcastSyncToAll('diagnostics');
    res.json({ settings });
  }
);

// ---------- QUESTIONS BANK ROUTES ----------

app.get('/api/questions', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const teacherId = String(req.query.teacherId || '');
  const subject = String(req.query.subject || '');
  const className = String(req.query.className || '');
  const semester = req.query.semester ? normalizeSemester(req.query.semester) : undefined;
  const academicYear = req.query.academicYear ? String(req.query.academicYear).trim() : '';

  const rows = db
    .prepare(
      `SELECT q.*, u.full_name as teacher_name
       FROM questions q
       LEFT JOIN users u ON u.id = q.teacher_id
       ORDER BY q.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;

  let questions = rows.map(rowToQuestion);
  if (req.user!.role === 'teacher') {
    questions = questions.filter(
      (q) =>
        req.user!.subjects.includes(q.subject) &&
        questionMatchesAnyClass(q, req.user!.classes)
    );
  }
  if (teacherId) questions = questions.filter((q) => q.teacherId === teacherId);
  if (subject) questions = questions.filter((q) => q.subject === subject);
  if (className) questions = questions.filter((q) => questionMatchesClass(q, className));
  if (semester) questions = questions.filter((q) => (q.semester || DEFAULT_SEMESTER) === semester);
  if (academicYear) {
    questions = questions.filter((q) => (q.academicYear || DEFAULT_ACADEMIC_YEAR) === academicYear);
  }

  res.json({ questions });
});

function validateAndNormalizeQuestionInput(
  body: Record<string, unknown>,
  actor: UserAccount
): { error?: string; question?: Question } {
  const subject = String(body.subject || '').trim();
  const targetClasses = normalizeTargetClasses(body.targetClasses, String(body.className || '').trim());
  const className = targetClasses[0] || '';
  const type = String(body.type || 'PG') as Question['type'];
  const promptHtml = String(body.promptHtml || '').trim();

  if (!subject || targetClasses.length === 0 || !promptHtml) {
    return { error: 'Mata pelajaran, minimal satu kelas, dan teks soal wajib diisi.' };
  }

  if (actor.role === 'teacher') {
    const invalidClass = targetClasses.find((c) => !actor.classes.includes(c));
    if (!actor.subjects.includes(subject) || invalidClass) {
      return {
        error: `Anda hanya dapat membuat soal untuk mata pelajaran (${actor.subjects.join(', ')}) dan kelas (${actor.classes.join(', ')}) yang ditetapkan Admin.`,
      };
    }
  }

  const validTypes: Question['type'][] = ['PG', 'PGK', 'BS', 'MENJODOHKAN', 'ISIAN', 'URAIAN'];
  if (!validTypes.includes(type)) {
    return { error: 'Tipe soal tidak valid.' };
  }

  const options = Array.isArray(body.options) ? body.options : [];
  const correctKeys = Array.isArray(body.correctKeys) ? body.correctKeys.map(String) : [];
  const bsStatements = Array.isArray(body.bsStatements) ? body.bsStatements : [];
  const matchingStatements = Array.isArray(body.matchingStatements) ? body.matchingStatements : [];
  const shortAnswerKey = String(body.shortAnswerKey || '').trim();
  const essayKeywords = String(body.essayKeywords || '').trim();
  const durationSeconds =
    Number(body.durationSeconds) > 0 ? Number(body.durationSeconds) : DEFAULT_QUESTION_DURATION[type];
  const source = body.source === 'word' ? 'word' : 'manual';
  const teacherId = actor.role === 'admin' && body.teacherId ? String(body.teacherId) : actor.id;

  const settings = getAssessmentSettings();
  const semester = body.semester ? normalizeSemester(body.semester) : settings.activeSemester;
  const academicYear = String(body.academicYear || '').trim() || settings.activeAcademicYear;

  const ts = nowIso();
  return {
    question: {
      id: genId('q'),
      teacherId,
      subject,
      className,
      targetClasses,
      semester,
      academicYear,
      type,
      promptHtml,
      chartConfig: (body.chartConfig as Question['chartConfig']) || null,
      options,
      correctKeys,
      bsStatements,
      matchingStatements,
      shortAnswerKey,
      essayKeywords,
      durationSeconds,
      source,
      createdAt: ts,
      updatedAt: ts,
    },
  };
}

app.post('/api/questions', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const result = validateAndNormalizeQuestionInput(req.body || {}, req.user!);
  if (result.error || !result.question) {
    res.status(400).json({ error: result.error || 'Data soal tidak valid.' });
    return;
  }
  const q = result.question;
  const targetClassesJson = JSON.stringify(getQuestionTargetClasses(q));
  db.prepare(
    `INSERT INTO questions (
      id, teacher_id, subject, class_name, target_classes_json, semester, academic_year, type, prompt_html, chart_config_json,
      options_json, correct_keys_json, bs_statements_json, matching_statements_json,
      short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    q.id,
    q.teacherId,
    q.subject,
    q.className,
    targetClassesJson,
    q.semester || DEFAULT_SEMESTER,
    q.academicYear || DEFAULT_ACADEMIC_YEAR,
    q.type,
    q.promptHtml,
    q.chartConfig ? JSON.stringify(q.chartConfig) : null,
    JSON.stringify(q.options),
    JSON.stringify(q.correctKeys),
    JSON.stringify(q.bsStatements),
    JSON.stringify(q.matchingStatements),
    q.shortAnswerKey,
    q.essayKeywords,
    q.durationSeconds,
    q.source,
    q.createdAt,
    q.updatedAt
  );

  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('questions');
  broadcastSyncToAll('tokens');
  res.status(201).json({ question: q });
});

app.post(
  '/api/questions/bulk',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const items = Array.isArray(req.body?.questions) ? req.body.questions : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'Tidak ada soal untuk diimpor.' });
      return;
    }
    const created: Question[] = [];
    const insertStmt = db.prepare(
      `INSERT INTO questions (
        id, teacher_id, subject, class_name, target_classes_json, semester, academic_year, type, prompt_html, chart_config_json,
        options_json, correct_keys_json, bs_statements_json, matching_statements_json,
        short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of items) {
      const result = validateAndNormalizeQuestionInput(item, req.user!);
      if (result.error || !result.question) {
        res.status(400).json({ error: result.error || 'Salah satu soal gagal validasi.' });
        return;
      }
      const q = result.question;
      insertStmt.run(
        q.id,
        q.teacherId,
        q.subject,
        q.className,
        JSON.stringify(getQuestionTargetClasses(q)),
        q.semester || DEFAULT_SEMESTER,
        q.academicYear || DEFAULT_ACADEMIC_YEAR,
        q.type,
        q.promptHtml,
        q.chartConfig ? JSON.stringify(q.chartConfig) : null,
        JSON.stringify(q.options),
        JSON.stringify(q.correctKeys),
        JSON.stringify(q.bsStatements),
        JSON.stringify(q.matchingStatements),
        q.shortAnswerKey,
        q.essayKeywords,
        q.durationSeconds,
        q.source,
        q.createdAt,
        q.updatedAt
      );
      created.push(q);
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.status(201).json({ questions: created, count: created.length });
  }
);

app.put(
  '/api/questions/:id',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const existingRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!existingRow) {
      res.status(404).json({ error: 'Soal tidak ditemukan.' });
      return;
    }
    const existing = rowToQuestion(existingRow);
    if (
      req.user!.role === 'teacher' &&
      (!req.user!.subjects.includes(existing.subject) || !questionMatchesAnyClass(existing, req.user!.classes))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses ke soal ini.' });
      return;
    }

    const result = validateAndNormalizeQuestionInput(
      { ...existing, ...req.body, teacherId: existing.teacherId },
      req.user!
    );
    if (result.error || !result.question) {
      res.status(400).json({ error: result.error });
      return;
    }
    const q = result.question;
    db.prepare(
      `UPDATE questions SET
        subject = ?, class_name = ?, target_classes_json = ?, semester = ?, academic_year = ?, type = ?, prompt_html = ?, chart_config_json = ?,
        options_json = ?, correct_keys_json = ?, bs_statements_json = ?, matching_statements_json = ?,
        short_answer_key = ?, essay_keywords = ?, duration_seconds = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      q.subject,
      q.className,
      JSON.stringify(getQuestionTargetClasses(q)),
      q.semester || DEFAULT_SEMESTER,
      q.academicYear || DEFAULT_ACADEMIC_YEAR,
      q.type,
      q.promptHtml,
      q.chartConfig ? JSON.stringify(q.chartConfig) : null,
      JSON.stringify(q.options),
      JSON.stringify(q.correctKeys),
      JSON.stringify(q.bsStatements),
      JSON.stringify(q.matchingStatements),
      q.shortAnswerKey,
      q.essayKeywords,
      q.durationSeconds,
      nowIso(),
      existing.id
    );

    const updated = rowToQuestion(
      db.prepare('SELECT * FROM questions WHERE id = ?').get(existing.id) as Record<string, unknown>
    );
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.json({ question: updated });
  }
);

app.delete(
  '/api/questions/:id',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const existingRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!existingRow) {
      res.status(404).json({ error: 'Soal tidak ditemukan.' });
      return;
    }
    const existing = rowToQuestion(existingRow);
    if (
      req.user!.role === 'teacher' &&
      (!req.user!.subjects.includes(existing.subject) || !questionMatchesAnyClass(existing, req.user!.classes))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses menghapus soal ini.' });
      return;
    }
    db.prepare('DELETE FROM questions WHERE id = ?').run(existing.id);
    syncDevSnapshotIfApplicable({ deletedId: existing.id });
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.json({ ok: true });
  }
);

app.post(
  '/api/questions/bulk-delete',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu soal untuk dihapus.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const id of rawIds) {
        const existingRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!existingRow) continue;
        const existing = rowToQuestion(existingRow);
        if (
          req.user!.role === 'teacher' &&
          (!req.user!.subjects.includes(existing.subject) || !questionMatchesAnyClass(existing, req.user!.classes))
        ) {
          continue;
        }
        db.prepare('DELETE FROM questions WHERE id = ?').run(existing.id);
        deletedIds.push(existing.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menghapus soal terpilih.' });
      return;
    }

    if (deletedIds.length === 0) {
      res.status(400).json({ error: 'Tidak ada soal yang dapat dihapus.' });
      return;
    }

    syncDevSnapshotIfApplicable({ deletedIds });
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

app.post(
  '/api/questions/bulk-move',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const targetSubject = req.body?.targetSubject ? String(req.body.targetSubject).trim() : '';
    const targetSemester = req.body?.targetSemester ? normalizeSemester(req.body.targetSemester) : undefined;
    const targetAcademicYear = req.body?.targetAcademicYear ? String(req.body.targetAcademicYear).trim() : '';
    const requestedClasses = Array.isArray(req.body?.targetClasses)
      ? normalizeTargetClasses(req.body.targetClasses)
      : req.body?.targetClassName
        ? [String(req.body.targetClassName).trim()]
        : [];

    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu soal untuk dipindahkan.' });
      return;
    }
    if (!targetSubject && requestedClasses.length === 0 && !targetSemester && !targetAcademicYear) {
      res.status(400).json({ error: 'Pilih mata pelajaran, kelas, semester, atau tahun ajaran tujuan.' });
      return;
    }

    if (targetSubject && !getSubjectList().includes(targetSubject)) {
      addSubjectGlobally(targetSubject, req.user);
    }
    for (const cls of requestedClasses) {
      if (cls && !getClassList().includes(cls)) {
        addClassGlobally(cls, req.user);
      }
    }

    let updatedCount = 0;
    const ts = nowIso();
    db.exec('BEGIN');
    try {
      for (const id of rawIds) {
        const existingRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!existingRow) continue;
        const existing = rowToQuestion(existingRow);
        if (
          req.user!.role === 'teacher' &&
          (!req.user!.subjects.includes(existing.subject) || !questionMatchesAnyClass(existing, req.user!.classes))
        ) {
          continue;
        }
        const nextSubject = targetSubject || existing.subject;
        const nextClasses =
          requestedClasses.length > 0 ? requestedClasses : getQuestionTargetClasses(existing);
        const nextSemester = targetSemester || existing.semester || DEFAULT_SEMESTER;
        const nextAcademicYear = targetAcademicYear || existing.academicYear || DEFAULT_ACADEMIC_YEAR;
        db.prepare(
          'UPDATE questions SET subject = ?, class_name = ?, target_classes_json = ?, semester = ?, academic_year = ?, updated_at = ? WHERE id = ?'
        ).run(
          nextSubject,
          nextClasses[0] || existing.className,
          JSON.stringify(nextClasses),
          nextSemester,
          nextAcademicYear,
          ts,
          existing.id
        );
        updatedCount++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memindahkan soal.' });
      return;
    }

    if (updatedCount === 0) {
      res.status(400).json({ error: 'Tidak ada soal yang memenuhi akses untuk dipindahkan.' });
      return;
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.json({ ok: true, updatedCount });
  }
);

app.post(
  '/api/questions/bulk-assign-classes',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const targetClasses = normalizeTargetClasses(req.body?.targetClasses);

    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu soal untuk diatur kelasnya.' });
      return;
    }
    if (targetClasses.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu kelas yang akan diberikan soal.' });
      return;
    }
    if (req.user!.role === 'teacher') {
      const invalidClass = targetClasses.find((c) => !req.user!.classes.includes(c));
      if (invalidClass) {
        res.status(403).json({
          error: `Kelas ${invalidClass} tidak termasuk dalam kelas yang Anda ampu (${req.user!.classes.join(', ')}).`,
        });
        return;
      }
    }

    for (const cls of targetClasses) {
      if (!getClassList().includes(cls)) {
        addClassGlobally(cls, req.user);
      }
    }

    let updatedCount = 0;
    const ts = nowIso();
    const targetJson = JSON.stringify(targetClasses);
    const primaryClass = targetClasses[0];

    db.exec('BEGIN');
    try {
      for (const id of rawIds) {
        const existingRow = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!existingRow) continue;
        const existing = rowToQuestion(existingRow);
        if (
          req.user!.role === 'teacher' &&
          (!req.user!.subjects.includes(existing.subject) || !questionMatchesAnyClass(existing, req.user!.classes))
        ) {
          continue;
        }
        db.prepare(
          'UPDATE questions SET class_name = ?, target_classes_json = ?, updated_at = ? WHERE id = ?'
        ).run(primaryClass, targetJson, ts, existing.id);
        updatedCount++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal mengatur kelas soal.' });
      return;
    }

    if (updatedCount === 0) {
      res.status(400).json({ error: 'Tidak ada soal yang memenuhi akses untuk diperbarui kelasnya.' });
      return;
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('questions');
    broadcastSyncToAll('tokens');
    res.json({ ok: true, updatedCount, targetClasses });
  }
);

// ---------- TOKEN MANAGEMENT ROUTES ----------

app.get('/api/tokens', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const filterSemester = req.query.semester ? normalizeSemester(req.query.semester) : undefined;
  const filterAcademicYear = req.query.academicYear ? String(req.query.academicYear).trim() : '';

  const rows = db
    .prepare(
      `SELECT t.*, u.full_name as teacher_name
       FROM tokens t
       LEFT JOIN users u ON u.id = t.teacher_id
       ORDER BY t.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const allQuestions = (
    db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>
  ).map(rowToQuestion);

  let tokens = rows.map((r) => {
    const tk = rowToToken(r);
    const tkClasses = getTokenTargetClasses(tk);
    const tkSem = tk.semester || DEFAULT_SEMESTER;
    const tkAy = tk.academicYear || DEFAULT_ACADEMIC_YEAR;
    tk.questionCount = allQuestions.filter(
      (q) =>
        q.subject === tk.subject &&
        (q.semester || DEFAULT_SEMESTER) === tkSem &&
        (q.academicYear || DEFAULT_ACADEMIC_YEAR) === tkAy &&
        questionMatchesAnyClass(q, tkClasses)
    ).length;
    return tk;
  });

  if (req.user!.role === 'teacher') {
    tokens = tokens.filter(
      (t) => req.user!.subjects.includes(t.subject) && tokenMatchesAnyClass(t, req.user!.classes)
    );
  }
  if (filterSemester) {
    tokens = tokens.filter((t) => (t.semester || DEFAULT_SEMESTER) === filterSemester);
  }
  if (filterAcademicYear) {
    tokens = tokens.filter((t) => (t.academicYear || DEFAULT_ACADEMIC_YEAR) === filterAcademicYear);
  }
  res.json({ tokens });
});

app.post('/api/tokens', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const settings = getAssessmentSettings();
  const subject = String(req.body?.subject || '').trim();
  const targetClasses = normalizeTargetClasses(req.body?.targetClasses, String(req.body?.className || '').trim());
  const className = targetClasses[0] || '';
  const semester = req.body?.semester ? normalizeSemester(req.body.semester) : settings.activeSemester;
  const academicYear = String(req.body?.academicYear || '').trim() || settings.activeAcademicYear;
  const rawDur = Number(req.body?.durationMinutes);
  const durationMinutes = Number.isFinite(rawDur) && rawDur >= 1 ? Math.min(300, Math.round(rawDur)) : 60;

  if (!subject || targetClasses.length === 0) {
    res.status(400).json({ error: 'Mata pelajaran dan minimal satu kelas wajib dipilih.' });
    return;
  }
  if (req.user!.role === 'teacher') {
    const invalidCls = targetClasses.find((c) => !req.user!.classes.includes(c));
    if (!req.user!.subjects.includes(subject) || invalidCls) {
      res.status(403).json({
        error: 'Anda hanya dapat membuat token untuk mata pelajaran dan kelas yang Anda ampu.',
      });
      return;
    }
  }

  const sortedReqKey = [...targetClasses].sort().join('||');
  const subjectTokens = (
    db.prepare('SELECT * FROM tokens WHERE subject = ?').all(subject) as Array<Record<string, unknown>>
  ).map((r) => rowToToken(r));

  const existing = subjectTokens.find(
    (tk) =>
      [...getTokenTargetClasses(tk)].sort().join('||') === sortedReqKey &&
      (tk.semester || DEFAULT_SEMESTER) === semester &&
      (tk.academicYear || DEFAULT_ACADEMIC_YEAR) === academicYear
  );

  const targetClassesJson = JSON.stringify(targetClasses);

  if (existing) {
    const newCode = generateTokenCode();
    const expiresAt = computeTokenExpiresAt();
    db.prepare(
      'UPDATE tokens SET token = ?, class_name = ?, target_classes_json = ?, semester = ?, academic_year = ?, is_active = 1, duration_minutes = ?, expires_at = ? WHERE id = ?'
    ).run(newCode, className, targetClassesJson, semester, academicYear, durationMinutes, expiresAt, existing.id);
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    const updatedRow = db.prepare('SELECT * FROM tokens WHERE id = ?').get(existing.id) as Record<string, unknown>;
    res.json({ token: rowToToken(updatedRow) });
    return;
  }

  const id = genId('tok');
  const code = generateTokenCode();
  const createdAt = nowIso();
  const expiresAt = computeTokenExpiresAt();
  db.prepare(
    'INSERT INTO tokens (id, token, teacher_id, subject, class_name, target_classes_json, semester, academic_year, is_active, duration_minutes, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)'
  ).run(
    id,
    code,
    req.user!.id,
    subject,
    className,
    targetClassesJson,
    semester,
    academicYear,
    durationMinutes,
    expiresAt,
    createdAt
  );

  syncDevSnapshotIfApplicable();
  broadcastSyncToAll('tokens');
  const insertedRow = db.prepare('SELECT * FROM tokens WHERE id = ?').get(id) as Record<string, unknown>;
  res.status(201).json({ token: rowToToken(insertedRow) });
});

app.put(
  '/api/tokens/:id/classes',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Token tidak ditemukan.' });
      return;
    }
    const existingTok = rowToToken(row);
    const targetClasses = normalizeTargetClasses(req.body?.targetClasses);
    if (targetClasses.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu kelas untuk token ini.' });
      return;
    }
    if (req.user!.role === 'teacher') {
      const invalidCls = targetClasses.find((c) => !req.user!.classes.includes(c));
      if (!req.user!.subjects.includes(existingTok.subject) || invalidCls) {
        res.status(403).json({
          error: 'Anda tidak memiliki akses mengubah kelas pada token ini.',
        });
        return;
      }
    }

    db.prepare('UPDATE tokens SET class_name = ?, target_classes_json = ? WHERE id = ?').run(
      targetClasses[0],
      JSON.stringify(targetClasses),
      existingTok.id
    );
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    const updatedRow = db.prepare('SELECT * FROM tokens WHERE id = ?').get(existingTok.id) as Record<string, unknown>;
    res.json({ token: rowToToken(updatedRow), targetClasses });
  }
);

app.put(
  '/api/tokens/:id/duration',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Token tidak ditemukan.' });
      return;
    }
    const tokObj = rowToToken(row);
    if (
      req.user!.role === 'teacher' &&
      (!req.user!.subjects.includes(tokObj.subject) || !tokenMatchesAnyClass(tokObj, req.user!.classes))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses mengubah durasi token ini.' });
      return;
    }
    const rawDur = Number(req.body?.durationMinutes);
    if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 300) {
      res.status(400).json({ error: 'Durasi tes harus antara 1 sampai 300 menit.' });
      return;
    }
    const durationMinutes = Math.round(rawDur);
    db.prepare('UPDATE tokens SET duration_minutes = ? WHERE id = ?').run(durationMinutes, tokObj.id);
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    res.json({ durationMinutes });
  }
);

app.put(
  '/api/tokens/:id/toggle',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Token tidak ditemukan.' });
      return;
    }
    const nextActive = Number(row.is_active) === 1 ? 0 : 1;
    if (nextActive === 1) {
      db.prepare('UPDATE tokens SET is_active = 1, expires_at = ? WHERE id = ?').run(
        computeTokenExpiresAt(),
        String(row.id)
      );
    } else {
      db.prepare('UPDATE tokens SET is_active = 0 WHERE id = ?').run(String(row.id));
    }
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    res.json({ isActive: nextActive === 1 });
  }
);

app.post(
  '/api/tokens/:id/regenerate',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Token tidak ditemukan.' });
      return;
    }
    const code = generateTokenCode();
    const expiresAt = computeTokenExpiresAt();
    db.prepare('UPDATE tokens SET token = ?, is_active = 1, expires_at = ? WHERE id = ?').run(
      code,
      expiresAt,
      String(row.id)
    );
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    res.json({ token: code, expiresAt });
  }
);

app.delete(
  '/api/tokens/:id',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id);
    db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
    syncDevSnapshotIfApplicable({ deletedId: id });
    broadcastSyncToAll('tokens');
    res.json({ ok: true });
  }
);

app.post(
  '/api/tokens/bulk-delete',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.ids)
      ? req.body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    if (rawIds.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu token untuk dihapus.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const id of rawIds) {
        const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!row) continue;
        const tokObj = rowToToken(row);
        if (
          req.user!.role === 'teacher' &&
          (!req.user!.subjects.includes(tokObj.subject) || !tokenMatchesAnyClass(tokObj, req.user!.classes))
        ) {
          continue;
        }
        db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
        deletedIds.push(id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menghapus token terpilih.' });
      return;
    }

    if (deletedIds.length === 0) {
      res.status(400).json({ error: 'Tidak ada token yang dapat dihapus.' });
      return;
    }

    syncDevSnapshotIfApplicable({ deletedIds });
    broadcastSyncToAll('tokens');
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

app.post(
  '/api/tokens/regenerate-all',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rows = db.prepare('SELECT * FROM tokens').all() as Array<Record<string, unknown>>;
    const isTeacher = req.user!.role === 'teacher';
    const expiresAt = computeTokenExpiresAt();
    let count = 0;

    db.exec('BEGIN');
    try {
      const stmt = db.prepare('UPDATE tokens SET token = ?, is_active = 1, expires_at = ? WHERE id = ?');
      for (const row of rows) {
        const tokObj = rowToToken(row);
        if (
          isTeacher &&
          (!req.user!.subjects.includes(tokObj.subject) || !tokenMatchesAnyClass(tokObj, req.user!.classes))
        ) {
          continue;
        }
        stmt.run(generateTokenCode(), expiresAt, tokObj.id);
        count++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menyegarkan token.' });
      return;
    }

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('tokens');
    res.json({ ok: true, count });
  }
);

// ---------- STUDENT EXAM ENGINE ROUTES ----------

function buildOrderedQuestionsForAttempt(attempt: ExamAttempt): ReturnType<typeof sanitizeQuestionForStudent>[] {
  if (attempt.questionOrder.length === 0) return [];
  const rows = db.prepare('SELECT * FROM questions WHERE subject = ?').all(attempt.subject) as Array<
    Record<string, unknown>
  >;
  const map = new Map(rows.map((r) => {
    const q = rowToQuestion(r);
    return [q.id, q];
  }));

  const ordered: ReturnType<typeof sanitizeQuestionForStudent>[] = [];
  for (const qId of attempt.questionOrder) {
    const q = map.get(qId);
    if (q) {
      ordered.push(sanitizeQuestionForStudent(q, attempt.optionOrders[q.id]));
    }
  }
  return ordered;
}

function finalizeAttempt(
  attempt: ExamAttempt,
  status: 'completed' | 'terminated_cheat',
  reasonForEmpty: string,
  completionReason: NonNullable<ExamAttempt['completionReason']> = status === 'terminated_cheat' ? 'cheat' : 'normal'
): ExamAttempt {
  const qRows = db
    .prepare('SELECT * FROM questions WHERE subject = ?')
    .all(attempt.subject) as Array<Record<string, unknown>>;
  const qMap = new Map(qRows.map((r) => {
    const q = rowToQuestion(r);
    return [q.id, q];
  }));

  const updatedAnswers: Record<string, StudentAnswerRecord> = { ...attempt.answers };
  const ts = nowIso();

  for (const qId of attempt.questionOrder) {
    const existing = updatedAnswers[qId];
    const hasResponse =
      existing &&
      ((existing.selectedKeys && existing.selectedKeys.length > 0) ||
        (existing.bsAnswers && Object.keys(existing.bsAnswers).length > 0) ||
        (existing.matchingAnswers && Object.values(existing.matchingAnswers).some((v) => Boolean(v))) ||
        (existing.textAnswer && existing.textAnswer.trim().length > 0));

    if (!hasResponse) {
      updatedAnswers[qId] = {
        ...(existing || { questionId: qId, autoScoreRatio: 0, updatedAt: ts }),
        unansweredReason: existing?.unansweredReason || reasonForEmpty,
        autoScoreRatio: 0,
        updatedAt: ts,
      };
    } else if (existing) {
      const q = qMap.get(qId);
      updatedAnswers[qId] = {
        ...existing,
        autoScoreRatio: q ? computeAutoScoreRatio(q, existing) : existing.autoScoreRatio,
      };
    }
  }

  const draftAttempt: ExamAttempt = {
    ...attempt,
    status,
    answers: updatedAnswers,
    finishedAt: ts,
    lastHeartbeatAt: ts,
    completionReason,
  };
  draftAttempt.score = recalculateAttemptScore(draftAttempt, qMap);

  db.prepare(
    `UPDATE exam_attempts
     SET status = ?, answers_json = ?, score = ?, finished_at = ?, last_heartbeat_at = ?, completion_reason = ?
     WHERE id = ?`
  ).run(status, JSON.stringify(updatedAnswers), draftAttempt.score, ts, ts, completionReason, attempt.id);

  return draftAttempt;
}

function finalizeExpiredAttempts(): number {
  const rows = db
    .prepare("SELECT * FROM exam_attempts WHERE status = 'in_progress' AND remaining_seconds <= 0")
    .all() as Array<Record<string, unknown>>;
  if (rows.length === 0) return 0;

  for (const r of rows) {
    const att = rowToAttempt(r);
    finalizeAttempt(att, 'completed', 'Tidak dikerjakan (Habis Waktu)', 'timeout');
  }
  syncDevSnapshotIfApplicable();
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  broadcastSyncToAll('rekap');
  return rows.length;
}

function sanitizeIncomingAnswersForQuestion(
  q: Question | undefined,
  merged: StudentAnswerRecord
): StudentAnswerRecord {
  if (q?.type === 'MENJODOHKAN' && merged.matchingAnswers) {
    // Enforce uniqueness: each optionId can only be paired with one statement
    const clean: Record<string, string> = {};
    const used = new Set<string>();
    for (const [stId, optId] of Object.entries(merged.matchingAnswers)) {
      if (!optId || used.has(optId)) continue;
      used.add(optId);
      clean[stId] = optId;
    }
    merged.matchingAnswers = clean;
  }
  return merged;
}

function buildCompletedGroups(attempts: ExamAttempt[]) {
  const map = new Map<
    string,
    {
      subject: string;
      className: string;
      semester: SemesterType;
      academicYear: string;
      attempts: ExamAttempt[];
    }
  >();
  for (const att of attempts) {
    if (att.status === 'in_progress') continue;
    const sem = att.semester || DEFAULT_SEMESTER;
    const ay = att.academicYear || DEFAULT_ACADEMIC_YEAR;
    const key = `${att.subject}::${att.className}::${sem}::${ay}`;
    if (!map.has(key)) {
      map.set(key, {
        subject: att.subject,
        className: att.className,
        semester: sem,
        academicYear: ay,
        attempts: [],
      });
    }
    map.get(key)!.attempts.push(att);
  }
  return Array.from(map.values()).map((g) => ({
    ...g,
    attempts: g.attempts.sort((a, b) => a.attemptNumber - b.attemptNumber),
  }));
}

function getStudentRemedialRequests(studentId: string): RemedialRequest[] {
  const rows = db
    .prepare('SELECT * FROM remedial_requests WHERE student_id = ? ORDER BY requested_at DESC')
    .all(studentId) as Array<Record<string, unknown>>;
  return rows.map(rowToRemedialRequest);
}

function isSubjectTeacherAuthorized(teacher: UserAccount, subject: string, className: string): boolean {
  return (
    teacher.role === 'teacher' &&
    teacher.isActive &&
    teacher.subjects.includes(subject) &&
    teacher.classes.includes(className)
  );
}

function getApprovedRemedialForAttempt(attempt: ExamAttempt): RemedialRequest | null {
  const row = db
    .prepare(
      `SELECT * FROM remedial_requests
       WHERE attempt_id = ? AND student_id = ? AND status = 'approved'
       ORDER BY reviewed_at DESC, requested_at DESC LIMIT 1`
    )
    .get(attempt.id, attempt.studentId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const reqObj = rowToRemedialRequest(row);
  if (!reqObj.reviewedByTeacherId) return null;
  const teacherRow = db.prepare('SELECT * FROM users WHERE id = ?').get(reqObj.reviewedByTeacherId) as
    | Record<string, unknown>
    | undefined;
  if (!teacherRow) return null;
  const teacher = rowToUser(teacherRow);
  // Strictly require a subject teacher (NEVER admin)
  if (!isSubjectTeacherAuthorized(teacher, attempt.subject, attempt.className)) {
    return null;
  }
  return reqObj;
}

function buildRemedialRequestsForStaff(actor: UserAccount): RemedialRequest[] {
  const rows = db
    .prepare(
      `SELECT * FROM remedial_requests
       ORDER BY CASE status WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 WHEN 'rejected' THEN 3 ELSE 4 END, requested_at DESC`
    )
    .all() as Array<Record<string, unknown>>;
  let list = rows.map(rowToRemedialRequest);
  if (actor.role === 'teacher') {
    list = list.filter((r) => actor.subjects.includes(r.subject) && actor.classes.includes(r.className));
  }
  return list;
}

app.get('/api/exam/active', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const settings = getAssessmentSettings();
  const availableClasses = student.classes.length > 0 ? student.classes : getClassList();
  const rows = db
    .prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY last_heartbeat_at DESC, attempt_number DESC')
    .all(student.id) as Array<Record<string, unknown>>;

  if (rows.length === 0) {
    res.json({
      mode: 'none',
      availableClasses,
      completedGroups: [],
      remedialRequests: getStudentRemedialRequests(student.id),
      settings,
    });
    return;
  }

  let attempts = rows.map(rowToAttempt);
  const activeAttempt = attempts.find((a) => a.status === 'in_progress');
  const remedialRequests = getStudentRemedialRequests(student.id);

  if (activeAttempt) {
    if (activeAttempt.remainingSeconds <= 0) {
      const finalized = finalizeAttempt(activeAttempt, 'completed', 'Tidak dikerjakan (Habis Waktu)', 'timeout');
      syncDevSnapshotIfApplicable();
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      broadcastSyncToAll('rekap');
      attempts = attempts.map((a) => (a.id === finalized.id ? finalized : a));
    } else {
      const sameScopeAttempts = attempts.filter(
        (a) =>
          a.subject === activeAttempt.subject &&
          a.className === activeAttempt.className &&
          (a.semester || DEFAULT_SEMESTER) === (activeAttempt.semester || DEFAULT_SEMESTER) &&
          (a.academicYear || DEFAULT_ACADEMIC_YEAR) === (activeAttempt.academicYear || DEFAULT_ACADEMIC_YEAR)
      );
      res.json({
        mode: 'resume',
        attempt: activeAttempt,
        allAttempts: sameScopeAttempts,
        completedGroups: buildCompletedGroups(attempts),
        remedialRequests,
        questions: buildOrderedQuestionsForAttempt(activeAttempt),
        availableClasses,
        settings,
      });
      return;
    }
  }

  const latest = attempts[0];
  const sameScopeAttempts = attempts.filter(
    (a) =>
      a.subject === latest.subject &&
      a.className === latest.className &&
      (a.semester || DEFAULT_SEMESTER) === (latest.semester || DEFAULT_SEMESTER) &&
      (a.academicYear || DEFAULT_ACADEMIC_YEAR) === (latest.academicYear || DEFAULT_ACADEMIC_YEAR)
  );

  // Always return result view on re-login so students can view their earned scores & download PDFs
  res.json({
    mode: 'result',
    attempt: latest,
    allAttempts: sameScopeAttempts,
    completedGroups: buildCompletedGroups(attempts),
    remedialRequests,
    questions: buildOrderedQuestionsForAttempt(latest),
    availableClasses,
    settings,
  });
});

app.post('/api/exam/enter', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const settings = getAssessmentSettings();
  const normalizeTokenCode = (val: unknown): string =>
    String(val || '')
      .replace(/[\s\u200B-\u200D\uFEFF-]+/g, '')
      .toUpperCase();
  const findMatchingClass = (candidates: string[], target: string): string | undefined => {
    const trimmed = target.trim();
    if (!trimmed) return undefined;
    const exact = candidates.find((c) => c.trim() === trimmed);
    if (exact) return exact;
    const compact = trimmed.replace(/\s+/g, '').toUpperCase();
    return candidates.find((c) => c.replace(/\s+/g, '').toUpperCase() === compact);
  };

  const studentName = String(req.body?.studentName || student.fullName).trim();
  const rawClassName = String(req.body?.className || student.classes[0] || '').trim();
  const absentNumber = String(req.body?.absentNumber || '').trim();
  const tokenCode = normalizeTokenCode(req.body?.tokenCode);
  const deviceType = String(req.body?.deviceType || 'Desktop').trim();

  if (!studentName || !rawClassName || !absentNumber || !tokenCode) {
    res.status(400).json({ error: 'Nama lengkap, kelas, nomor absen, dan token mata pelajaran wajib diisi.' });
    return;
  }

  let tokenRow = db.prepare('SELECT * FROM tokens WHERE upper(trim(token)) = ?').get(tokenCode) as
    | Record<string, unknown>
    | undefined;

  if (!tokenRow) {
    const allTokenRows = db.prepare('SELECT * FROM tokens').all() as Array<Record<string, unknown>>;
    tokenRow = allTokenRows.find((r) => normalizeTokenCode(r.token) === tokenCode);
  }

  if (!tokenRow) {
    res.status(404).json({
      error: `Token "${tokenCode}" tidak ditemukan. Pastikan kode token sesuai dengan yang dibagikan oleh Guru atau Admin.`,
    });
    return;
  }
  if (Number(tokenRow.is_active) !== 1) {
    res.status(403).json({ error: `Token "${tokenCode}" sedang dinonaktifkan oleh Guru.` });
    return;
  }

  const tokObj = rowToToken(tokenRow);
  const tokSemester = tokObj.semester || DEFAULT_SEMESTER;
  const tokAcademicYear = tokObj.academicYear || DEFAULT_ACADEMIC_YEAR;
  if (tokSemester !== settings.activeSemester || tokAcademicYear !== settings.activeAcademicYear) {
    res.status(403).json({
      error: `Token "${tokObj.token}" terdaftar untuk Semester ${tokSemester} (${tokAcademicYear}), sedangkan semester berjalan saat ini adalah Semester ${settings.activeSemester} (${settings.activeAcademicYear}). Minta token terbaru dari Guru atau Admin.`,
    });
    return;
  }

  const tokenSubject = tokObj.subject;
  const allowedTokenClasses = getTokenTargetClasses(tokObj);
  const tokenTeacherId = tokObj.teacherId;
  const tokenId = tokObj.id;
  const durationMinutes = tokObj.durationMinutes;
  const configuredTestSeconds = durationMinutes * 60;

  let className = rawClassName;
  if (student.classes.length > 0) {
    const matchedStudentClass = findMatchingClass(student.classes, rawClassName);
    if (!matchedStudentClass) {
      res.status(403).json({
        error: `Akun Anda terdaftar di kelas ${student.classes.join(', ')}, tidak sesuai dengan kelas ${rawClassName}.`,
      });
      return;
    }
    className = matchedStudentClass;
  }

  const matchedTokenClass = findMatchingClass(allowedTokenClasses, className);
  if (!matchedTokenClass) {
    res.status(403).json({
      error: `Sinkronisasi Kelas Ditolak: Token "${tokObj.token}" khusus untuk kelas ${allowedTokenClasses.join(', ')}, bukan kelas ${className}.`,
    });
    return;
  }
  className = matchedTokenClass;

  if (studentName !== student.fullName) {
    db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(studentName, student.id);
    markRemoteStateDirty();
  }

  const allStudentAttemptRows = db
    .prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC')
    .all(student.id) as Array<Record<string, unknown>>;
  const allStudentAttempts = allStudentAttemptRows.map(rowToAttempt);

  const existingRows = db
    .prepare(
      `SELECT * FROM exam_attempts
       WHERE subject = ? AND class_name = ? AND semester = ? AND academic_year = ?
         AND (student_id = ? OR lower(student_name) = lower(?))
       ORDER BY attempt_number DESC`
    )
    .all(tokenSubject, className, tokSemester, tokAcademicYear, student.id, studentName) as Array<
    Record<string, unknown>
  >;

  let priorAttempts: ExamAttempt[] = [];
  let nextAttemptNumber = 1;
  let approvedRemedialToConsume: RemedialRequest | null = null;

  if (existingRows.length > 0) {
    const allAttempts = existingRows.map(rowToAttempt);
    const latest = allAttempts[0];

    if (latest.status === 'in_progress') {
      if (latest.remainingSeconds <= 0) {
        const finalized = finalizeAttempt(latest, 'completed', 'Tidak dikerjakan (Habis Waktu)', 'timeout');
        syncDevSnapshotIfApplicable();
        broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
        broadcastSyncToAll('rekap');
        res.json({
          mode: 'result',
          attempt: finalized,
          allAttempts: [finalized, ...allAttempts.slice(1)],
          completedGroups: buildCompletedGroups([finalized, ...allStudentAttempts.filter((a) => a.id !== finalized.id)]),
          remedialRequests: getStudentRemedialRequests(student.id),
          questions: buildOrderedQuestionsForAttempt(finalized),
          settings,
        });
        return;
      }

      db.prepare('UPDATE exam_attempts SET device_type = ?, last_heartbeat_at = ? WHERE id = ?').run(
        deviceType,
        nowIso(),
        latest.id
      );
      markRemoteStateDirty();
      latest.deviceType = deviceType;
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      res.json({
        mode: 'resume',
        attempt: latest,
        allAttempts,
        completedGroups: buildCompletedGroups(allStudentAttempts),
        remedialRequests: getStudentRemedialRequests(student.id),
        questions: buildOrderedQuestionsForAttempt(latest),
        settings,
      });
      return;
    }

    // Remedial permitted for terminated_cheat OR completed attempts approved by subject teacher (NEVER admin)
    if (latest.status === 'terminated_cheat' && latest.attemptNumber < 4) {
      priorAttempts = allAttempts;
      nextAttemptNumber = latest.attemptNumber + 1;
    } else if (latest.status === 'completed' && latest.attemptNumber < 4) {
      const approvedReq = getApprovedRemedialForAttempt(latest);
      if (approvedReq) {
        priorAttempts = allAttempts;
        nextAttemptNumber = latest.attemptNumber + 1;
        approvedRemedialToConsume = approvedReq;
      } else {
        res.json({
          mode: 'result',
          attempt: latest,
          allAttempts,
          completedGroups: buildCompletedGroups(allStudentAttempts),
          remedialRequests: getStudentRemedialRequests(student.id),
          questions: buildOrderedQuestionsForAttempt(latest),
          settings,
        });
        return;
      }
    } else {
      res.json({
        mode: 'result',
        attempt: latest,
        allAttempts,
        completedGroups: buildCompletedGroups(allStudentAttempts),
        remedialRequests: getStudentRemedialRequests(student.id),
        questions: buildOrderedQuestionsForAttempt(latest),
        settings,
      });
      return;
    }
  }

  const questions = getQuestionsForSubjectAndClass(tokenSubject, className, tokSemester, tokAcademicYear);

  if (questions.length === 0) {
    res.status(400).json({
      error: `Bank Soal untuk ${tokenSubject} (${className} · Semester ${tokSemester} ${tokAcademicYear}) masih kosong. Hubungi Guru atau unggah/pindahkan soal ke semester ini di Data Soal Guru.`,
    });
    return;
  }

  const shuffledQuestions = shuffleArray(questions);
  const questionOrder = shuffledQuestions.map((q) => q.id);
  const optionOrders: Record<string, string[]> = {};

  for (const q of shuffledQuestions) {
    if (q.options.length > 0) {
      optionOrders[q.id] = shuffleArray(q.options.map((o) => o.id));
    }
  }

  const ts = nowIso();
  const attemptId = genId('att');
  const attempt: ExamAttempt = {
    id: attemptId,
    studentId: student.id,
    studentUsername: student.username,
    studentName,
    className,
    absentNumber,
    tokenId,
    tokenCode,
    teacherId: tokenTeacherId,
    subject: tokenSubject,
    semester: tokSemester,
    academicYear: tokAcademicYear,
    attemptNumber: nextAttemptNumber,
    attemptLabel: getAttemptLabel(nextAttemptNumber),
    status: 'in_progress',
    questionOrder,
    optionOrders,
    currentQuestionIndex: 0,
    questionTimers: {},
    testDurationSeconds: configuredTestSeconds,
    remainingSeconds: configuredTestSeconds,
    answers: {},
    cheatCount: 0,
    score: 0,
    deviceType,
    startedAt: ts,
    finishedAt: null,
    lastHeartbeatAt: ts,
  };

  db.prepare(
    `INSERT INTO exam_attempts (
      id, student_id, student_username, student_name, class_name, absent_number,
      token_id, token_code, teacher_id, subject, semester, academic_year, attempt_number, attempt_label,
      status, question_order_json, option_orders_json, current_question_index,
      question_timers_json, test_duration_seconds, remaining_seconds, answers_json, cheat_count, score, device_type,
      started_at, finished_at, last_heartbeat_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    attempt.id,
    attempt.studentId,
    attempt.studentUsername,
    attempt.studentName,
    attempt.className,
    attempt.absentNumber,
    attempt.tokenId,
    attempt.tokenCode,
    attempt.teacherId,
    attempt.subject,
    tokSemester,
    tokAcademicYear,
    attempt.attemptNumber,
    attempt.attemptLabel,
    attempt.status,
    JSON.stringify(attempt.questionOrder),
    JSON.stringify(attempt.optionOrders),
    attempt.currentQuestionIndex,
    JSON.stringify(attempt.questionTimers),
    attempt.testDurationSeconds,
    attempt.remainingSeconds,
    JSON.stringify(attempt.answers),
    attempt.cheatCount,
    attempt.score,
    attempt.deviceType,
    attempt.startedAt,
    attempt.finishedAt,
    attempt.lastHeartbeatAt
  );

  syncDevSnapshotIfApplicable();
  broadcastToStaff({ type: 'monitor:update', timestamp: ts });

  if (approvedRemedialToConsume) {
    db.prepare(
      "UPDATE remedial_requests SET status = 'consumed', consumed_attempt_id = ? WHERE id = ?"
    ).run(attempt.id, approvedRemedialToConsume.id);
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('remedial');
  }

  res.status(201).json({
    mode: 'started',
    attempt,
    allAttempts: [attempt, ...priorAttempts],
    completedGroups: buildCompletedGroups(allStudentAttempts),
    remedialRequests: getStudentRemedialRequests(student.id),
    questions: buildOrderedQuestionsForAttempt(attempt),
    settings,
  });
});

app.post('/api/exam/request-remedial', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const settings = getAssessmentSettings();
  const subject = String(req.body?.subject || '').trim();
  const className = String(req.body?.className || '').trim();
  const semester = req.body?.semester ? normalizeSemester(req.body.semester) : settings.activeSemester;
  const academicYear = String(req.body?.academicYear || '').trim() || settings.activeAcademicYear;
  const reason = String(req.body?.reason || '').trim().slice(0, 400);

  if (!subject || !className) {
    res.status(400).json({ error: 'Mata pelajaran dan kelas wajib diisi.' });
    return;
  }

  const existingRows = db
    .prepare(
      'SELECT * FROM exam_attempts WHERE student_id = ? AND subject = ? AND class_name = ? AND semester = ? AND academic_year = ? ORDER BY attempt_number DESC'
    )
    .all(student.id, subject, className, semester, academicYear) as Array<Record<string, unknown>>;

  if (existingRows.length === 0) {
    res.status(400).json({ error: 'Belum ada hasil asesmen yang selesai untuk diajukan remedial.' });
    return;
  }

  const allAttempts = existingRows.map(rowToAttempt);
  const latest = allAttempts[0];

  if (latest.status === 'in_progress') {
    res.status(400).json({ error: 'Selesaikan terlebih dahulu sesi asesmen yang sedang berlangsung.' });
    return;
  }
  if (latest.status !== 'completed') {
    res.status(400).json({
      error: 'Sesi yang dihentikan karena pelanggaran sudah dapat langsung mengerjakan remedial tanpa perlu pengajuan.',
    });
    return;
  }
  if (latest.attemptNumber >= 4) {
    res.status(400).json({ error: 'Batas maksimal Remedial 1, 2, dan 3 telah tercapai.' });
    return;
  }

  const existingReqRow = db
    .prepare(
      `SELECT * FROM remedial_requests
       WHERE attempt_id = ? AND student_id = ? AND status IN ('pending', 'approved')
       ORDER BY requested_at DESC LIMIT 1`
    )
    .get(latest.id, student.id) as Record<string, unknown> | undefined;

  if (existingReqRow) {
    const existingReq = rowToRemedialRequest(existingReqRow);
    if (existingReq.status === 'approved') {
      res.status(400).json({
        error: 'Permintaan remedial Anda sudah disetujui Guru Mata Pelajaran. Silakan langsung mulai remedial.',
      });
      return;
    }
    res.json({
      ok: true,
      alreadyPending: true,
      request: existingReq,
      remedialRequests: getStudentRemedialRequests(student.id),
    });
    return;
  }

  // Resolve assigned subject teacher
  let assignedTeacherId = latest.teacherId;
  const teacherUsers = (
    db.prepare("SELECT * FROM users WHERE role = 'teacher' AND is_active = 1").all() as Array<
      Record<string, unknown>
    >
  ).map(rowToUser);
  const matchedTeacher =
    teacherUsers.find((t) => t.id === latest.teacherId && t.subjects.includes(subject) && t.classes.includes(className)) ||
    teacherUsers.find((t) => t.subjects.includes(subject) && t.classes.includes(className));
  if (matchedTeacher) {
    assignedTeacherId = matchedTeacher.id;
  }

  const nextNum = latest.attemptNumber + 1;
  const ts = nowIso();
  const reqId = genId('rem');
  const nextLabel = getAttemptLabel(nextNum);

  db.prepare(
    `INSERT INTO remedial_requests (
      id, attempt_id, student_id, student_username, student_name, class_name, absent_number,
      teacher_id, subject, semester, academic_year, next_attempt_number, next_attempt_label,
      latest_score, reason, status, requested_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  ).run(
    reqId,
    latest.id,
    student.id,
    student.username,
    latest.studentName || student.fullName,
    latest.className,
    latest.absentNumber || '',
    assignedTeacherId,
    subject,
    semester,
    academicYear,
    nextNum,
    nextLabel,
    latest.score,
    reason,
    ts
  );

  syncDevSnapshotIfApplicable();
  broadcastToStaff({ type: 'monitor:update', timestamp: ts });
  broadcastSyncToAll('remedial');

  const createdRow = db.prepare('SELECT * FROM remedial_requests WHERE id = ?').get(reqId) as Record<
    string,
    unknown
  >;

  res.status(201).json({
    ok: true,
    request: rowToRemedialRequest(createdRow),
    remedialRequests: getStudentRemedialRequests(student.id),
  });
});

app.post('/api/exam/remedial', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const settings = getAssessmentSettings();
  const subject = String(req.body?.subject || '').trim();
  const className = String(req.body?.className || '').trim();
  const semester = req.body?.semester ? normalizeSemester(req.body.semester) : settings.activeSemester;
  const academicYear = String(req.body?.academicYear || '').trim() || settings.activeAcademicYear;
  const deviceType = String(req.body?.deviceType || 'Desktop').trim();

  const existingRows = db
    .prepare(
      'SELECT * FROM exam_attempts WHERE student_id = ? AND subject = ? AND class_name = ? AND semester = ? AND academic_year = ? ORDER BY attempt_number DESC'
    )
    .all(student.id, subject, className, semester, academicYear) as Array<Record<string, unknown>>;

  if (existingRows.length === 0) {
    res.status(400).json({ error: 'Belum ada pengerjaan nilai murni sebelumnya.' });
    return;
  }

  const allAttempts = existingRows.map(rowToAttempt);
  const latest = allAttempts[0];

  if (latest.status === 'in_progress') {
    const allStudentRows = (
      db.prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC').all(student.id) as Array<
        Record<string, unknown>
      >
    ).map(rowToAttempt);
    res.json({
      mode: 'resume',
      attempt: latest,
      allAttempts,
      completedGroups: buildCompletedGroups(allStudentRows),
      remedialRequests: getStudentRemedialRequests(student.id),
      questions: buildOrderedQuestionsForAttempt(latest),
      settings,
    });
    return;
  }

  if (latest.attemptNumber >= 4) {
    res.status(400).json({ error: 'Batas maksimal Remedial 1, 2, dan 3 telah tercapai.' });
    return;
  }

  let approvedRequest: RemedialRequest | null = null;
  if (latest.status === 'completed') {
    approvedRequest = getApprovedRemedialForAttempt(latest);
    if (!approvedRequest) {
      res.status(403).json({
        error:
          'Permintaan remedial belum disetujui oleh Guru Mata Pelajaran. Silakan ajukan permintaan remedial dan tunggu persetujuan Guru Mata Pelajaran (bukan Admin).',
      });
      return;
    }
  } else if (latest.status !== 'terminated_cheat') {
    res.status(400).json({
      error: 'Status sesi pengerjaan ini belum dapat mengikuti remedial.',
    });
    return;
  }

  const questions = getQuestionsForSubjectAndClass(subject, className, semester, academicYear);

  if (questions.length === 0) {
    res.status(400).json({ error: 'Bank soal untuk mata pelajaran ini kosong.' });
    return;
  }

  const subjectTokRows = (
    db.prepare('SELECT * FROM tokens WHERE subject = ? ORDER BY created_at DESC').all(subject) as Array<
      Record<string, unknown>
    >
  ).map((r) => rowToToken(r));
  const matchedTok = subjectTokRows.find(
    (t) =>
      tokenMatchesClass(t, className) &&
      (t.semester || DEFAULT_SEMESTER) === semester &&
      (t.academicYear || DEFAULT_ACADEMIC_YEAR) === academicYear
  );
  const configuredTestSeconds = matchedTok?.durationMinutes
    ? Math.max(1, Number(matchedTok.durationMinutes)) * 60
    : latest.testDurationSeconds || 3600;

  const shuffledQuestions = shuffleArray(questions);
  const questionOrder = shuffledQuestions.map((q) => q.id);
  const optionOrders: Record<string, string[]> = {};

  for (const q of shuffledQuestions) {
    if (q.options.length > 0) {
      optionOrders[q.id] = shuffleArray(q.options.map((o) => o.id));
    }
  }

  const nextNum = latest.attemptNumber + 1;
  const ts = nowIso();
  const attempt: ExamAttempt = {
    id: genId('att'),
    studentId: student.id,
    studentUsername: student.username,
    studentName: latest.studentName,
    className: latest.className,
    absentNumber: latest.absentNumber,
    tokenId: latest.tokenId,
    tokenCode: latest.tokenCode,
    teacherId: latest.teacherId,
    subject,
    semester,
    academicYear,
    attemptNumber: nextNum,
    attemptLabel: getAttemptLabel(nextNum),
    status: 'in_progress',
    questionOrder,
    optionOrders,
    currentQuestionIndex: 0,
    questionTimers: {},
    testDurationSeconds: configuredTestSeconds,
    remainingSeconds: configuredTestSeconds,
    answers: {},
    cheatCount: 0,
    score: 0,
    deviceType,
    startedAt: ts,
    finishedAt: null,
    lastHeartbeatAt: ts,
  };

  db.prepare(
    `INSERT INTO exam_attempts (
      id, student_id, student_username, student_name, class_name, absent_number,
      token_id, token_code, teacher_id, subject, semester, academic_year, attempt_number, attempt_label,
      status, question_order_json, option_orders_json, current_question_index,
      question_timers_json, test_duration_seconds, remaining_seconds, answers_json, cheat_count, score, device_type,
      started_at, finished_at, last_heartbeat_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    attempt.id,
    attempt.studentId,
    attempt.studentUsername,
    attempt.studentName,
    attempt.className,
    attempt.absentNumber,
    attempt.tokenId,
    attempt.tokenCode,
    attempt.teacherId,
    attempt.subject,
    semester,
    academicYear,
    attempt.attemptNumber,
    attempt.attemptLabel,
    attempt.status,
    JSON.stringify(attempt.questionOrder),
    JSON.stringify(attempt.optionOrders),
    attempt.currentQuestionIndex,
    JSON.stringify(attempt.questionTimers),
    attempt.testDurationSeconds,
    attempt.remainingSeconds,
    JSON.stringify(attempt.answers),
    attempt.cheatCount,
    attempt.score,
    attempt.deviceType,
    attempt.startedAt,
    attempt.finishedAt,
    attempt.lastHeartbeatAt
  );

  if (approvedRequest) {
    db.prepare(
      "UPDATE remedial_requests SET status = 'consumed', consumed_attempt_id = ? WHERE id = ?"
    ).run(attempt.id, approvedRequest.id);
  }

  syncDevSnapshotIfApplicable();
  broadcastToStaff({ type: 'monitor:update', timestamp: ts });
  if (approvedRequest) {
    broadcastSyncToAll('remedial');
  }

  const allStudentRows = (
    db.prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC').all(student.id) as Array<
      Record<string, unknown>
    >
  ).map(rowToAttempt);

  res.status(201).json({
    mode: 'started',
    attempt,
    allAttempts: [attempt, ...allAttempts],
    completedGroups: buildCompletedGroups(allStudentRows),
    remedialRequests: getStudentRemedialRequests(student.id),
    questions: buildOrderedQuestionsForAttempt(attempt),
  });
});

app.post(
  '/api/exam/save-progress',
  requireAuth,
  requireRole('student'),
  (req: AuthenticatedRequest, res: Response) => {
    const attemptId = String(req.body?.attemptId || '');
    const row = db
      .prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?')
      .get(attemptId, req.user!.id) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Sesi pengerjaan tidak ditemukan.' });
      return;
    }

    const attempt = rowToAttempt(row);
    if (attempt.status !== 'in_progress') {
      const allStudentRows = (
        db.prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC').all(req.user!.id) as Array<
          Record<string, unknown>
        >
      ).map(rowToAttempt);
      res.json({
        mode: 'result',
        attempt,
        finalized: true,
        allAttempts: allStudentRows.filter((a) => a.subject === attempt.subject && a.className === attempt.className),
        completedGroups: buildCompletedGroups(allStudentRows),
        questions: buildOrderedQuestionsForAttempt(attempt),
      });
      return;
    }

    const qRows = db
      .prepare('SELECT * FROM questions WHERE subject = ?')
      .all(attempt.subject) as Array<Record<string, unknown>>;
    const qMap = new Map(qRows.map((r) => {
      const q = rowToQuestion(r);
      return [q.id, q];
    }));

    const nextAnswers: Record<string, StudentAnswerRecord> = { ...attempt.answers };
    const incomingAnswers = req.body?.answers as Record<string, Partial<StudentAnswerRecord>> | undefined;
    const ts = nowIso();

    if (incomingAnswers && typeof incomingAnswers === 'object') {
      for (const [qId, ans] of Object.entries(incomingAnswers)) {
        const q = qMap.get(qId);
        const merged = sanitizeIncomingAnswersForQuestion(q, {
          ...(nextAnswers[qId] || { questionId: qId, autoScoreRatio: 0, updatedAt: ts }),
          ...ans,
          questionId: qId,
          updatedAt: ts,
        });
        merged.autoScoreRatio = q ? computeAutoScoreRatio(q, merged) : 0;
        nextAnswers[qId] = merged;
      }
    }

    // Preserve smaller remainingSeconds so time never jumps backwards
    const nextRemaining =
      typeof req.body?.remainingSeconds === 'number' && !Number.isNaN(req.body.remainingSeconds)
        ? Math.max(0, Math.min(attempt.remainingSeconds, Math.floor(req.body.remainingSeconds)))
        : attempt.remainingSeconds;

    const currentQuestionIndex =
      typeof req.body?.currentQuestionIndex === 'number'
        ? Math.max(0, Math.min(attempt.questionOrder.length - 1, req.body.currentQuestionIndex))
        : attempt.currentQuestionIndex;

    const deviceType = req.body?.deviceType ? String(req.body.deviceType) : attempt.deviceType;
    const prevAnswersJson = JSON.stringify(attempt.answers);
    const nextAnswersJson = JSON.stringify(nextAnswers);
    const draftAttempt: ExamAttempt = {
      ...attempt,
      answers: nextAnswers,
      remainingSeconds: nextRemaining,
      currentQuestionIndex,
      deviceType,
      lastHeartbeatAt: ts,
    };
    draftAttempt.score = recalculateAttemptScore(draftAttempt, qMap);

    db.prepare(
      `UPDATE exam_attempts
       SET current_question_index = ?, remaining_seconds = ?, answers_json = ?, score = ?, device_type = ?, last_heartbeat_at = ?
       WHERE id = ?`
    ).run(
      currentQuestionIndex,
      nextRemaining,
      nextAnswersJson,
      draftAttempt.score,
      deviceType,
      ts,
      attempt.id
    );

    const timeBucketChanged =
      Math.floor(attempt.remainingSeconds / 15) !== Math.floor(nextRemaining / 15);
    const heartbeatElapsed =
      Date.now() - (new Date(attempt.lastHeartbeatAt || 0).getTime() || 0) >= 10000;
    if (
      prevAnswersJson !== nextAnswersJson ||
      currentQuestionIndex !== attempt.currentQuestionIndex ||
      timeBucketChanged ||
      heartbeatElapsed
    ) {
      markRemoteStateDirty();
    }

    if (nextRemaining <= 0) {
      const finalized = finalizeAttempt(draftAttempt, 'completed', 'Tidak dikerjakan (Habis Waktu)', 'timeout');
      syncDevSnapshotIfApplicable();
      broadcastToStaff({ type: 'monitor:update', timestamp: ts });
      broadcastSyncToAll('rekap');
      const allStudentRows = (
        db.prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC').all(req.user!.id) as Array<
          Record<string, unknown>
        >
      ).map(rowToAttempt);
      res.json({
        ok: true,
        mode: 'result',
        finalized: true,
        attempt: finalized,
        allAttempts: allStudentRows.filter((a) => a.subject === finalized.subject && a.className === finalized.className),
        completedGroups: buildCompletedGroups(allStudentRows),
        remedialRequests: getStudentRemedialRequests(req.user!.id),
        questions: buildOrderedQuestionsForAttempt(finalized),
      });
      return;
    }

    broadcastToStaff({ type: 'monitor:update', timestamp: ts });
    res.json({ ok: true, score: draftAttempt.score, remainingSeconds: nextRemaining });
  }
);

app.post('/api/exam/cheat', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const attemptId = String(req.body?.attemptId || '');
  const eventType = String(req.body?.eventType || 'TAB_SWITCH');
  const detail = String(req.body?.detail || 'Terdeteksi keluar dari halaman asesmen');
  const questionNumber = Number(req.body?.questionNumber || 1);
  const deviceType = String(req.body?.deviceType || 'Desktop');

  const row = db
    .prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?')
    .get(attemptId, req.user!.id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Sesi asesmen tidak ditemukan.' });
    return;
  }

  let attempt = rowToAttempt(row);
  if (attempt.status !== 'in_progress') {
    res.json({
      attempt,
      terminated: true,
      cheatCount: attempt.cheatCount,
      remainingSeconds: attempt.remainingSeconds,
    });
    return;
  }

  let nextRemaining =
    typeof req.body?.remainingSeconds === 'number' && !Number.isNaN(req.body.remainingSeconds)
      ? Math.max(0, Math.min(attempt.remainingSeconds, Math.floor(req.body.remainingSeconds)))
      : attempt.remainingSeconds;

  const ts = nowIso();
  const strikeEventTypes = new Set([
    'TAB_SWITCH',
    'WINDOW_BLUR',
    'SCREENSHOT_ATTEMPT',
    'COPY_PASTE_ATTEMPT',
    'DEVTOOLS_ATTEMPT',
  ]);
  const countsTowardStrike = strikeEventTypes.has(eventType);

  let isRapidDuplicate = false;
  if (countsTowardStrike) {
    const recentStrike = db
      .prepare(
        `SELECT created_at FROM cheat_logs
         WHERE attempt_id = ? AND event_type IN ('TAB_SWITCH', 'WINDOW_BLUR', 'SCREENSHOT_ATTEMPT', 'COPY_PASTE_ATTEMPT', 'DEVTOOLS_ATTEMPT')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(attempt.id) as { created_at: string } | undefined;
    if (recentStrike && Date.now() - new Date(recentStrike.created_at).getTime() < 900) {
      isRapidDuplicate = true;
    }
  }

  if (isRapidDuplicate) {
    res.json({
      cheatCount: attempt.cheatCount,
      terminated: false,
      penaltyType: 'none',
      remainingSeconds: nextRemaining,
      attempt,
    });
    return;
  }

  const logId = genId('log');
  db.prepare(
    `INSERT INTO cheat_logs (id, attempt_id, student_id, student_name, class_name, subject, event_type, detail, question_number, device_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    logId,
    attempt.id,
    attempt.studentId,
    attempt.studentName,
    attempt.className,
    attempt.subject,
    eventType,
    detail,
    questionNumber,
    deviceType,
    ts
  );

  let nextCheatCount = attempt.cheatCount;
  let penaltyType: 'none' | 'deduct_60' | 'cap_45' | 'terminated' = 'none';

  if (countsTowardStrike) {
    nextCheatCount += 1;
    attempt.cheatCount = nextCheatCount;

    if (nextCheatCount === 1) {
      nextRemaining = Math.max(0, nextRemaining - 60);
      penaltyType = 'deduct_60';
    } else if (nextCheatCount === 2) {
      nextRemaining = Math.min(nextRemaining, 45);
      penaltyType = 'cap_45';
    }

    attempt.remainingSeconds = nextRemaining;
    db.prepare(
      'UPDATE exam_attempts SET cheat_count = ?, remaining_seconds = ?, last_heartbeat_at = ? WHERE id = ?'
    ).run(nextCheatCount, nextRemaining, ts, attempt.id);
  }
  markRemoteStateDirty();

  let terminated = false;
  if (nextCheatCount >= 3) {
    penaltyType = 'terminated';
    attempt = finalizeAttempt(
      attempt,
      'terminated_cheat',
      'Tidak dikerjakan (Terlalu banyak keluar masuk tab/aplikasi)',
      'cheat'
    );
    terminated = true;
    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('rekap');
  }

  broadcastToStaff({
    type: 'cheat:alert',
    log: {
      id: logId,
      attemptId: attempt.id,
      studentId: attempt.studentId,
      studentName: attempt.studentName,
      className: attempt.className,
      subject: attempt.subject,
      eventType,
      detail,
      questionNumber,
      deviceType,
      createdAt: ts,
    },
    cheatCount: nextCheatCount,
    terminated,
  });
  broadcastToStaff({ type: 'monitor:update', timestamp: ts });

  const allStudentRows = (
    db
      .prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC')
      .all(attempt.studentId) as Array<Record<string, unknown>>
  ).map(rowToAttempt);

  res.json({
    cheatCount: nextCheatCount,
    terminated,
    penaltyType,
    remainingSeconds: nextRemaining,
    attempt,
    allAttempts: allStudentRows.filter(
      (a) => a.subject === attempt.subject && a.className === attempt.className
    ),
    completedGroups: buildCompletedGroups(allStudentRows),
  });
});

app.post('/api/exam/submit', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const attemptId = String(req.body?.attemptId || '');
  const reason = String(req.body?.reason || 'Tidak dikerjakan');
  const autoTimeout = Boolean(req.body?.autoTimeout);
  const row = db
    .prepare('SELECT * FROM exam_attempts WHERE id = ? AND student_id = ?')
    .get(attemptId, req.user!.id) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Sesi asesmen tidak ditemukan.' });
    return;
  }

  let attempt = rowToAttempt(row);
  if (attempt.status === 'in_progress') {
    const qRows = db
      .prepare('SELECT * FROM questions WHERE subject = ?')
      .all(attempt.subject) as Array<Record<string, unknown>>;
    const qMap = new Map(qRows.map((r) => {
      const q = rowToQuestion(r);
      return [q.id, q];
    }));

    if (typeof req.body?.remainingSeconds === 'number' && !Number.isNaN(req.body.remainingSeconds)) {
      attempt.remainingSeconds = Math.max(
        0,
        Math.min(attempt.remainingSeconds, Math.floor(req.body.remainingSeconds))
      );
    }

    if (req.body?.answers && typeof req.body.answers === 'object') {
      const ts = nowIso();
      for (const [qId, ans] of Object.entries(req.body.answers as Record<string, Partial<StudentAnswerRecord>>)) {
        const q = qMap.get(qId);
        const merged = sanitizeIncomingAnswersForQuestion(q, {
          ...(attempt.answers[qId] || { questionId: qId, autoScoreRatio: 0, updatedAt: ts }),
          ...ans,
          questionId: qId,
          updatedAt: ts,
        });
        merged.autoScoreRatio = q ? computeAutoScoreRatio(q, merged) : 0;
        attempt.answers[qId] = merged;
      }
    }

    if (!autoTimeout && attempt.remainingSeconds > 0) {
      // Enforce answering ALL active questions before manual completion
      const orderedQuestionIds = attempt.questionOrder.filter((id) => qMap.has(id));
      for (let i = 0; i < orderedQuestionIds.length; i++) {
        const qId = orderedQuestionIds[i];
        const ans = attempt.answers[qId];
        const hasResp =
          ans &&
          ((ans.selectedKeys && ans.selectedKeys.length > 0) ||
            (ans.bsAnswers && Object.keys(ans.bsAnswers).length > 0) ||
            (ans.matchingAnswers && Object.values(ans.matchingAnswers).some((v) => Boolean(v))) ||
            (ans.textAnswer && ans.textAnswer.trim().length > 0));
        if (!hasResp) {
          res.status(400).json({
            error: `Soal No. ${i + 1} belum dijawab. Anda harus mengerjakan semua soal terlebih dahulu.`,
            unansweredIndex: i,
          });
          return;
        }
      }

      // Minimum completion wait time based on Admin/Guru configured test duration
      const testDurationSeconds = attempt.testDurationSeconds || 3600;
      const minWaitSeconds =
        testDurationSeconds >= 1800 ? 600 : Math.floor(testDurationSeconds / 3);
      const elapsedSeconds = Math.max(
        0,
        Math.floor((Date.now() - new Date(attempt.startedAt).getTime()) / 1000)
      );
      if (elapsedSeconds + 2 < minWaitSeconds) {
        const waitLeft = minWaitSeconds - elapsedSeconds;
        res.status(400).json({
          error: `Tombol Selesaikan Tes belum aktif. Tunggu ${Math.ceil(waitLeft)} detik lagi sebelum mengumpulkan jawaban.`,
          remainingWaitSeconds: waitLeft,
        });
        return;
      }
    }

    if (autoTimeout) {
      attempt.remainingSeconds = 0;
    }

    const reasonCode = autoTimeout || attempt.remainingSeconds <= 0 ? 'timeout' : 'normal';
    db.prepare('UPDATE exam_attempts SET remaining_seconds = ? WHERE id = ?').run(
      attempt.remainingSeconds,
      attempt.id
    );
    attempt = finalizeAttempt(attempt, 'completed', reason, reasonCode);
    syncDevSnapshotIfApplicable();
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
    broadcastSyncToAll('rekap');
  }

  const allStudentRows = (
    db
      .prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC')
      .all(attempt.studentId) as Array<Record<string, unknown>>
  ).map(rowToAttempt);

  const allAttempts = allStudentRows.filter(
    (a) => a.subject === attempt.subject && a.className === attempt.className
  );

  res.json({
    mode: 'result',
    attempt,
    allAttempts,
    completedGroups: buildCompletedGroups(allStudentRows),
    remedialRequests: getStudentRemedialRequests(attempt.studentId),
    questions: buildOrderedQuestionsForAttempt(attempt),
  });
});

// ---------- MONITORING, REKAP, GRADING & DIAGNOSTICS ----------

app.get('/api/monitor', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  finalizeExpiredAttempts();
  const subject = req.query.subject ? String(req.query.subject) : undefined;
  const className = req.query.className ? String(req.query.className) : undefined;
  const semester = req.query.semester ? normalizeSemester(req.query.semester) : undefined;
  const academicYear = req.query.academicYear ? String(req.query.academicYear).trim() : undefined;
  const isTeacher = req.user!.role === 'teacher';

  const data = buildLiveMonitorData(
    onlineStudentIds,
    subject,
    className,
    isTeacher ? req.user!.subjects : undefined,
    isTeacher ? req.user!.classes : undefined,
    semester,
    academicYear
  );
  res.json(data);
});

app.post(
  '/api/monitor/force-finish',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const attemptId = String(req.body?.attemptId || '').trim();
    const mode = req.body?.mode === 'kick_cheat' ? 'kick_cheat' : 'finish';

    if (!attemptId) {
      res.status(400).json({ error: 'ID sesi pengerjaan siswa wajib diisi.' });
      return;
    }

    const row = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Sesi pengerjaan siswa tidak ditemukan.' });
      return;
    }

    const attempt = rowToAttempt(row);
    if (
      req.user!.role === 'teacher' &&
      (!req.user!.subjects.includes(attempt.subject) || !req.user!.classes.includes(attempt.className))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses ke sesi kelas/mapel ini.' });
      return;
    }

    if (attempt.status !== 'in_progress') {
      res.json({ ok: true, attempt, alreadyFinalized: true });
      return;
    }

    const ts = nowIso();
    let finalized: ExamAttempt;

    if (mode === 'kick_cheat') {
      const logId = genId('log');
      const nextCheatCount = attempt.cheatCount + 1;
      const detail = `Dikeluarkan oleh ${req.user!.role === 'admin' ? 'Admin' : 'Guru'} karena terindikasi curang saat mengerjakan soal`;
      db.prepare(
        `INSERT INTO cheat_logs (id, attempt_id, student_id, student_name, class_name, subject, event_type, detail, question_number, device_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'TEACHER_KICK', ?, ?, ?, ?)`
      ).run(
        logId,
        attempt.id,
        attempt.studentId,
        attempt.studentName,
        attempt.className,
        attempt.subject,
        detail,
        attempt.currentQuestionIndex + 1,
        attempt.deviceType,
        ts
      );
      attempt.cheatCount = nextCheatCount;
      db.prepare('UPDATE exam_attempts SET cheat_count = ? WHERE id = ?').run(nextCheatCount, attempt.id);
      finalized = finalizeAttempt(
        attempt,
        'terminated_cheat',
        'Dikeluarkan oleh Guru/Admin karena kecurangan',
        'teacher_kick'
      );
      broadcastToStaff({
        type: 'cheat:alert',
        log: {
          id: logId,
          attemptId: attempt.id,
          studentId: attempt.studentId,
          studentName: attempt.studentName,
          className: attempt.className,
          subject: attempt.subject,
          eventType: 'TEACHER_KICK',
          detail,
          questionNumber: attempt.currentQuestionIndex + 1,
          deviceType: attempt.deviceType,
          createdAt: ts,
        },
        cheatCount: nextCheatCount,
        terminated: true,
      });
    } else {
      finalized = finalizeAttempt(
        attempt,
        'completed',
        'Diselesaikan & disimpan oleh Guru/Admin',
        'teacher_finish'
      );
    }

    syncDevSnapshotIfApplicable();
    broadcastToStaff({ type: 'monitor:update', timestamp: ts });
    broadcastSyncToAll('rekap');
    res.json({ ok: true, attempt: finalized, mode });
  }
);

function buildStaffRekapPayload(
  actor: UserAccount,
  subject?: string,
  className?: string,
  semester?: SemesterType,
  academicYear?: string
) {
  const isTeacher = actor.role === 'teacher';
  const attemptRows = db
    .prepare('SELECT * FROM exam_attempts ORDER BY student_name ASC, attempt_number ASC')
    .all() as Array<Record<string, unknown>>;
  let attempts = attemptRows.map(rowToAttempt);

  if (subject) attempts = attempts.filter((a) => a.subject === subject);
  if (className) attempts = attempts.filter((a) => a.className === className);
  if (semester) attempts = attempts.filter((a) => (a.semester || DEFAULT_SEMESTER) === semester);
  if (academicYear) {
    attempts = attempts.filter((a) => (a.academicYear || DEFAULT_ACADEMIC_YEAR) === academicYear);
  }
  if (isTeacher) {
    attempts = attempts.filter(
      (a) => actor.subjects.includes(a.subject) && actor.classes.includes(a.className)
    );
  }

  // Group into student-subject summary rows showing Nilai Murni + Remedial 1, 2, 3
  const summaryMap = new Map<
    string,
    {
      key: string;
      studentId: string;
      studentUsername: string;
      studentName: string;
      className: string;
      absentNumber: string;
      subject: string;
      semester: SemesterType;
      academicYear: string;
      murni: ExamAttempt | null;
      remedial1: ExamAttempt | null;
      remedial2: ExamAttempt | null;
      remedial3: ExamAttempt | null;
      finalScore: number;
      isPassed: boolean;
      totalCheatCount: number;
      attempts: ExamAttempt[];
    }
  >();

  for (const att of attempts) {
    const aSem = att.semester || DEFAULT_SEMESTER;
    const aAy = att.academicYear || DEFAULT_ACADEMIC_YEAR;
    const key = `${att.studentId}::${att.subject}::${att.className}::${aSem}::${aAy}`;
    if (!summaryMap.has(key)) {
      summaryMap.set(key, {
        key,
        studentId: att.studentId,
        studentUsername: att.studentUsername,
        studentName: att.studentName,
        className: att.className,
        absentNumber: att.absentNumber,
        subject: att.subject,
        semester: aSem,
        academicYear: aAy,
        murni: null,
        remedial1: null,
        remedial2: null,
        remedial3: null,
        finalScore: att.score,
        isPassed: att.score >= 70,
        totalCheatCount: 0,
        attempts: [],
      });
    }
    const item = summaryMap.get(key)!;
    item.attempts.push(att);
    item.totalCheatCount += att.cheatCount;
    if (att.attemptNumber === 1) item.murni = att;
    else if (att.attemptNumber === 2) item.remedial1 = att;
    else if (att.attemptNumber === 3) item.remedial2 = att;
    else if (att.attemptNumber === 4) item.remedial3 = att;

    const latestCompleted = [...item.attempts].reverse().find((a) => a.status !== 'in_progress') || att;
    item.finalScore = latestCompleted.score;
    item.isPassed = latestCompleted.score >= 70;
  }

  const questionAnalysis = buildQuestionAnalysis(
    subject,
    className,
    isTeacher ? actor.subjects : undefined,
    isTeacher ? actor.classes : undefined,
    semester,
    academicYear
  );

  // Include all questions for detailed per-student analysis drawer
  const qRows = db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>;
  const questions = qRows.map(rowToQuestion);

  const cheatLogs = buildLiveMonitorData(
    onlineStudentIds,
    subject,
    className,
    isTeacher ? actor.subjects : undefined,
    isTeacher ? actor.classes : undefined,
    semester,
    academicYear
  ).cheatLogs;

  return {
    summaries: Array.from(summaryMap.values()),
    attempts,
    questionAnalysis,
    questions,
    cheatLogs,
    remedialRequests: buildRemedialRequestsForStaff(actor),
  };
}

app.get('/api/rekap', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  finalizeExpiredAttempts();
  const subject = req.query.subject ? String(req.query.subject) : undefined;
  const className = req.query.className ? String(req.query.className) : undefined;
  const semester = req.query.semester ? normalizeSemester(req.query.semester) : undefined;
  const academicYear = req.query.academicYear ? String(req.query.academicYear).trim() : undefined;
  res.json(buildStaffRekapPayload(req.user!, subject, className, semester, academicYear));
});

app.get(
  '/api/remedial-requests',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    res.json({ remedialRequests: buildRemedialRequestsForStaff(req.user!) });
  }
);

app.post(
  '/api/remedial-requests/:id/review',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => {
    const actor = req.user!;
    // Strictly ONLY subject teachers can approve/reject remedial requests — NEVER Admin
    if (actor.role !== 'teacher') {
      res.status(403).json({
        error:
          'Hanya Guru Mata Pelajaran yang berwenang menyetujui atau menolak permintaan remedial siswa. Admin tidak dapat menyetujui remedial.',
      });
      return;
    }

    const reqId = String(req.params.id || '').trim();
    const decision = req.body?.decision === 'reject' ? 'reject' : req.body?.decision === 'approve' ? 'approve' : '';
    const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 400);

    if (!reqId || !decision) {
      res.status(400).json({ error: 'Keputusan persetujuan remedial (approve/reject) wajib diisi.' });
      return;
    }

    const row = db.prepare('SELECT * FROM remedial_requests WHERE id = ?').get(reqId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Data permintaan remedial tidak ditemukan.' });
      return;
    }

    const reqObj = rowToRemedialRequest(row);
    if (!isSubjectTeacherAuthorized(actor, reqObj.subject, reqObj.className)) {
      res.status(403).json({
        error: `Akses ditolak: Anda bukan Guru Mata Pelajaran ${reqObj.subject} untuk kelas ${reqObj.className}.`,
      });
      return;
    }

    if (reqObj.status === 'consumed') {
      res.status(400).json({ error: 'Permintaan remedial ini sudah digunakan oleh siswa untuk mengerjakan tes ulang.' });
      return;
    }

    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
    const ts = nowIso();
    db.prepare(
      `UPDATE remedial_requests
       SET status = ?, reviewed_by_teacher_id = ?, reviewed_by_teacher_name = ?, review_note = ?, reviewed_at = ?
       WHERE id = ?`
    ).run(nextStatus, actor.id, actor.fullName, reviewNote, ts, reqId);

    syncDevSnapshotIfApplicable();
    broadcastToStaff({ type: 'monitor:update', timestamp: ts });
    broadcastSyncToAll('remedial');

    const updatedRow = db.prepare('SELECT * FROM remedial_requests WHERE id = ?').get(reqId) as Record<
      string,
      unknown
    >;
    res.json({
      ok: true,
      request: rowToRemedialRequest(updatedRow),
    });
  }
);

app.get(
  '/api/staff/bootstrap',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    finalizeExpiredAttempts();
    const actor = req.user!;
    const isTeacher = actor.role === 'teacher';
    const settings = getAssessmentSettings();

    const userRows = isTeacher
      ? (db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY created_at DESC").all() as Array<
          Record<string, unknown>
        >)
      : (db.prepare("SELECT * FROM users WHERE role != 'admin' ORDER BY role ASC, created_at DESC").all() as Array<
          Record<string, unknown>
        >);
    const users = userRows.map(rowToUser);

    const qRows = db
      .prepare(
        `SELECT q.*, u.full_name as teacher_name
         FROM questions q
         LEFT JOIN users u ON u.id = q.teacher_id
         ORDER BY q.created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;
    const allQuestionsList = qRows.map(rowToQuestion);
    let questions = allQuestionsList;
    if (isTeacher) {
      questions = questions.filter(
        (q) => actor.subjects.includes(q.subject) && questionMatchesAnyClass(q, actor.classes)
      );
    }

    const tokRows = db
      .prepare(
        `SELECT t.*, u.full_name as teacher_name
         FROM tokens t
         LEFT JOIN users u ON u.id = t.teacher_id
         ORDER BY t.created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    let tokens = tokRows.map((r) => {
      const tk = rowToToken(r);
      const tkClasses = getTokenTargetClasses(tk);
      const tkSem = tk.semester || DEFAULT_SEMESTER;
      const tkAy = tk.academicYear || DEFAULT_ACADEMIC_YEAR;
      tk.questionCount = allQuestionsList.filter(
        (q) =>
          q.subject === tk.subject &&
          (q.semester || DEFAULT_SEMESTER) === tkSem &&
          (q.academicYear || DEFAULT_ACADEMIC_YEAR) === tkAy &&
          questionMatchesAnyClass(q, tkClasses)
      ).length;
      return tk;
    });
    if (isTeacher) {
      tokens = tokens.filter(
        (t) => actor.subjects.includes(t.subject) && tokenMatchesAnyClass(t, actor.classes)
      );
    }

    const monitor = buildLiveMonitorData(
      onlineStudentIds,
      undefined,
      undefined,
      isTeacher ? actor.subjects : undefined,
      isTeacher ? actor.classes : undefined,
      settings.activeSemester,
      settings.activeAcademicYear
    );
    const rekap = buildStaffRekapPayload(actor);
    const issues = buildSyncDiagnostics();
    const scope = isTeacher
      ? { role: 'teacher' as const, subjects: actor.subjects, classes: actor.classes }
      : undefined;

    res.json({
      user: actor,
      users,
      questions,
      tokens,
      monitor,
      rekap,
      diagnostics: {
        healthy: issues.filter((i) => i.severity === 'error').length === 0,
        issues,
      },
      dbMeta: getDbInstanceMeta(),
      snapshot: buildPortableSnapshot(scope),
      classes: getClassList(),
      subjects: getSubjectList(),
      settings,
    });
  }
);

app.post(
  '/api/rekap/grade-question',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const attemptId = String(req.body?.attemptId || '');
    const questionId = String(req.body?.questionId || '');
    const manualScoreRatio = Number(req.body?.manualScoreRatio);

    if (Number.isNaN(manualScoreRatio) || manualScoreRatio < 0 || manualScoreRatio > 1) {
      res.status(400).json({ error: 'Skor manual harus antara 0% sampai 100% (0.0 - 1.0).' });
      return;
    }

    const row = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(attemptId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Data pengerjaan siswa tidak ditemukan.' });
      return;
    }
    const attempt = rowToAttempt(row);
    if (
      req.user!.role === 'teacher' &&
      (!req.user!.subjects.includes(attempt.subject) || !req.user!.classes.includes(attempt.className))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses menilai kelas/mapel ini.' });
      return;
    }

    const qRows = db
      .prepare('SELECT * FROM questions WHERE subject = ?')
      .all(attempt.subject) as Array<Record<string, unknown>>;
    const qMap = new Map(qRows.map((r) => {
      const q = rowToQuestion(r);
      return [q.id, q];
    }));

    const existingAns = attempt.answers[questionId] || {
      questionId,
      autoScoreRatio: 0,
      updatedAt: nowIso(),
    };
    attempt.answers[questionId] = {
      ...existingAns,
      manualScoreRatio,
      updatedAt: nowIso(),
    };

    const newScore = recalculateAttemptScore(attempt, qMap);
    db.prepare('UPDATE exam_attempts SET answers_json = ?, score = ? WHERE id = ?').run(
      JSON.stringify(attempt.answers),
      newScore,
      attempt.id
    );

    syncDevSnapshotIfApplicable();
    broadcastSyncToAll('rekap');
    res.json({ ok: true, score: newScore, attempt: { ...attempt, score: newScore } });
  }
);

function performDeleteAttempts(rawIds: string[], actor: UserAccount): {
  status: number;
  error?: string;
  deletedIds?: string[];
} {
  const uniqueIds = Array.from(new Set(rawIds.map((x) => String(x || '').trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { status: 400, error: 'Pilih minimal satu data rekapan siswa untuk dihapus.' };
  }

  let foundCount = 0;
  const deletedIds: string[] = [];

  db.exec('BEGIN');
  try {
    for (const id of uniqueIds) {
      const row = db.prepare('SELECT * FROM exam_attempts WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!row) continue;
      foundCount++;
      const attempt = rowToAttempt(row);
      if (
        actor.role === 'teacher' &&
        (!actor.subjects.includes(attempt.subject) || !actor.classes.includes(attempt.className))
      ) {
        continue;
      }
      const relReqs = db
        .prepare('SELECT id FROM remedial_requests WHERE attempt_id = ? OR consumed_attempt_id = ?')
        .all(attempt.id, attempt.id) as Array<{ id: string }>;
      for (const rr of relReqs) deletedIds.push(rr.id);
      db.prepare('DELETE FROM remedial_requests WHERE attempt_id = ? OR consumed_attempt_id = ?').run(
        attempt.id,
        attempt.id
      );
      db.prepare('DELETE FROM cheat_logs WHERE attempt_id = ?').run(attempt.id);
      db.prepare('DELETE FROM exam_attempts WHERE id = ?').run(attempt.id);
      deletedIds.push(attempt.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return {
      status: 500,
      error: err instanceof Error ? err.message : 'Gagal menghapus data rekapan siswa.',
    };
  }

  if (foundCount === 0) {
    return { status: 404, error: 'Data rekapan siswa tidak ditemukan.' };
  }
  if (deletedIds.length === 0) {
    return { status: 403, error: 'Anda tidak memiliki akses menghapus rekapan kelas/mapel ini.' };
  }

  syncDevSnapshotIfApplicable({ deletedIds });
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  broadcastSyncToAll('rekap');
  return { status: 200, deletedIds };
}

app.post(
  '/api/rekap/delete-attempts',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const rawIds: string[] = Array.isArray(req.body?.attemptIds)
      ? req.body.attemptIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const result = performDeleteAttempts(rawIds, req.user!);
    if (result.error || !result.deletedIds) {
      res.status(result.status).json({ error: result.error || 'Gagal menghapus rekapan siswa.' });
      return;
    }
    res.json({
      ok: true,
      deletedCount: result.deletedIds.length,
      deletedIds: result.deletedIds,
    });
  }
);

app.delete(
  '/api/rekap/attempts/:id',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const result = performDeleteAttempts([String(req.params.id || '')], req.user!);
    if (result.error || !result.deletedIds) {
      res.status(result.status).json({ error: result.error || 'Gagal menghapus rekapan siswa.' });
      return;
    }
    res.json({
      ok: true,
      deletedCount: result.deletedIds.length,
      deletedIds: result.deletedIds,
    });
  }
);

app.get(
  '/api/diagnostics',
  requireAuth,
  requireRole('admin', 'teacher'),
  (_req: AuthenticatedRequest, res: Response) => {
    const issues = buildSyncDiagnostics();
    res.json({
      healthy: issues.filter((i) => i.severity === 'error').length === 0,
      issues,
    });
  }
);

// ---------- PERSISTENT SNAPSHOT BACKUP & RESTORE (DEV + DEPLOY) ----------

app.get(
  '/api/system/backup',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const scope =
      req.user!.role === 'teacher'
        ? { role: 'teacher' as const, subjects: req.user!.subjects, classes: req.user!.classes }
        : undefined;
    const dbMeta = getDbInstanceMeta();
    const snapshot = buildPortableSnapshot(scope);
    res.json({ dbMeta, snapshot });
  }
);

app.post(
  '/api/system/restore',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    const incoming = req.body?.snapshot;
    if (!incoming || typeof incoming !== 'object') {
      res.status(400).json({ error: 'Format file backup tidak valid.' });
      return;
    }

    const mode = req.body?.mode === 'manual_import' ? 'manual_import' : 'auto_merge';
    const allowOverwrite = mode === 'manual_import' && req.body?.overwrite === true;
    const scope =
      req.user!.role === 'teacher'
        ? { role: 'teacher' as const, subjects: req.user!.subjects, classes: req.user!.classes }
        : undefined;

    try {
      const restored = mergeSnapshotIntoDb(incoming, {
        scope,
        respectLocalDeletes: mode !== 'manual_import',
        allowOverwrite,
        fallbackTeacherId: req.user!.id,
      });

      const totalChanged =
        restored.usersAdded +
        restored.tokensAdded +
        restored.questionsAdded +
        restored.attemptsAdded +
        restored.cheatLogsAdded;

      if (totalChanged > 0 || allowOverwrite) {
        syncDevSnapshotIfApplicable({ incrementMutation: true });
        broadcastSyncToAll('system_restore');
        broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      }

      res.json({
        ok: true,
        restored,
        totalChanged,
        dbMeta: getDbInstanceMeta(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Gagal memulihkan cadangan data.',
      });
    }
  }
);

// ---------- HTTP + WEBSOCKET + VITE SERVER (LOCAL / DEDICATED NODE HOSTING) ----------

function resolveListenConfig(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let cliPort: number | null = null;
  let cliHost: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) cliPort = parsed;
      i++;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) cliPort = parsed;
    } else if (arg === '--host' && args[i + 1]) {
      cliHost = args[i + 1];
      i++;
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    }
  }

  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT);
  const effectiveEnvPort =
    Number.isFinite(envPort) &&
    envPort > 0 &&
    (!Number.isFinite(nginxPort) || envPort !== nginxPort)
      ? envPort
      : Number.isFinite(defaultAppPort) && defaultAppPort > 0
        ? defaultAppPort
        : 3000;
  const port = cliPort ?? effectiveEnvPort;
  const host = (cliHost || process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';
  return { port, host };
}

async function startServer() {
  const { port: PORT, host: HOST } = resolveListenConfig();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  server.on('error', (err) => {
    console.error(`HTTP server error on ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  wss.on('error', (err) => {
    console.error('WebSocket server error:', err);
  });

  wss.on('connection', async (ws, req) => {
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const cookies = parseCookies(req.headers.cookie);
      const qToken = url.searchParams.get('token') || '';
      const token =
        (qToken && qToken !== 'cookie-session' ? qToken : '') || cookies['tka_session'] || '';
      const user = await resolveUserFromTokenAsync(token);
      if (!user || ws.readyState !== WebSocket.OPEN) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(4001, 'Unauthorized');
        }
        return;
      }

      const meta: WsClientMeta = { ws, user };
      wsClients.add(meta);
      refreshOnlineStudents();
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw));
        if (data.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: nowIso() }));
        }
      } catch {
        // Ignore malformed frames
      }
    });

      ws.on('close', () => {
        wsClients.delete(meta);
        refreshOnlineStudents();
        broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      });
    } catch {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(4001, 'Unauthorized');
      }
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const viteReadyPromise = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            allowedHosts: true,
            hmr: disableHmr ? false : undefined,
            ...(disableHmr ? { ws: false } : {}),
          },
          appType: 'spa',
        })
      )
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        process.exit(1);
      });

    app.use(async (req, res, next) => {
      try {
        const vite = await viteReadyPromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  server.listen(PORT, HOST, () => {
    console.log(`Media Asesmen Interaktif SMAN 1 Batudaa Pantai running on http://${HOST}:${PORT}`);
    void ensureRemoteStateSynced().catch(() => {
      // Ignore transient startup sync errors; /api middleware retries automatically
    });
  });
}

if (!isServerless) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export { app };
export default app;
