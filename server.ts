import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  buildLiveMonitorData,
  buildQuestionAnalysis,
  buildSyncDiagnostics,
  computeAutoScoreRatio,
  db,
  genId,
  generateRandomStudentUsername,
  generateTokenCode,
  getAttemptLabel,
  hashPassword,
  nowIso,
  recalculateAttemptScore,
  rowToAttempt,
  rowToQuestion,
  rowToUser,
  sanitizeQuestionForStudent,
  seedDatabaseIfNeeded,
  shuffleArray,
  verifyPassword,
} from './server/db.ts';
import type { ExamAttempt, Question, StudentAnswerRecord, UserAccount } from './src/types.ts';
import { DEFAULT_QUESTION_DURATION } from './src/types.ts';

seedDatabaseIfNeeded();

const app = express();
app.use(express.json({ limit: '30mb' }));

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

function getUserByBearerToken(token: string | undefined): UserAccount | null {
  if (!token) return null;
  const session = db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?')
    .get(token) as { user_id: string; expires_at: string } | undefined;
  if (!session) return null;
  if (new Date(session.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) as
    | Record<string, unknown>
    | undefined;
  if (!userRow) return null;
  const user = rowToUser(userRow);
  if (!user.isActive) return null;
  return user;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const user = getUserByBearerToken(token);
  if (!user) {
    res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.' });
    return;
  }
  req.user = user;
  req.sessionToken = token;
  next();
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

app.post('/api/auth/login', (req: Request, res: Response) => {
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

  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    token,
    user.id,
    expiresAt,
    createdAt
  );

  res.json({ token, user });
});

app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (req.sessionToken) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({ user: req.user });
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
    username = generateRandomStudentUsername();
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
  broadcastSyncToAll('users');
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  res.status(201).json({ user: created });
});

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

  if (isActive === 0) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }

  const updated = rowToUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id) as Record<string, unknown>);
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
  db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
  broadcastSyncToAll('users');
  broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  res.json({ ok: true });
});

app.get('/api/users/generate-username', requireAuth, requireRole('admin', 'teacher'), (_req, res: Response) => {
  res.json({ username: generateRandomStudentUsername() });
});

// ---------- QUESTIONS BANK ROUTES ----------

app.get('/api/questions', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const teacherId = String(req.query.teacherId || '');
  const subject = String(req.query.subject || '');
  const className = String(req.query.className || '');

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
        req.user!.classes.includes(q.className)
    );
  }
  if (teacherId) questions = questions.filter((q) => q.teacherId === teacherId);
  if (subject) questions = questions.filter((q) => q.subject === subject);
  if (className) questions = questions.filter((q) => q.className === className);

  res.json({ questions });
});

function validateAndNormalizeQuestionInput(
  body: Record<string, unknown>,
  actor: UserAccount
): { error?: string; question?: Question } {
  const subject = String(body.subject || '').trim();
  const className = String(body.className || '').trim();
  const type = String(body.type || 'PG') as Question['type'];
  const promptHtml = String(body.promptHtml || '').trim();

  if (!subject || !className || !promptHtml) {
    return { error: 'Mata pelajaran, kelas, dan teks soal wajib diisi.' };
  }

  if (actor.role === 'teacher') {
    if (!actor.subjects.includes(subject) || !actor.classes.includes(className)) {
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

  const ts = nowIso();
  return {
    question: {
      id: genId('q'),
      teacherId,
      subject,
      className,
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
  db.prepare(
    `INSERT INTO questions (
      id, teacher_id, subject, class_name, type, prompt_html, chart_config_json,
      options_json, correct_keys_json, bs_statements_json, matching_statements_json,
      short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    q.id,
    q.teacherId,
    q.subject,
    q.className,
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

  broadcastSyncToAll('questions');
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
        id, teacher_id, subject, class_name, type, prompt_html, chart_config_json,
        options_json, correct_keys_json, bs_statements_json, matching_statements_json,
        short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

    broadcastSyncToAll('questions');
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
      (!req.user!.subjects.includes(existing.subject) || !req.user!.classes.includes(existing.className))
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
        subject = ?, class_name = ?, type = ?, prompt_html = ?, chart_config_json = ?,
        options_json = ?, correct_keys_json = ?, bs_statements_json = ?, matching_statements_json = ?,
        short_answer_key = ?, essay_keywords = ?, duration_seconds = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      q.subject,
      q.className,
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
    broadcastSyncToAll('questions');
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
      (!req.user!.subjects.includes(existing.subject) || !req.user!.classes.includes(existing.className))
    ) {
      res.status(403).json({ error: 'Anda tidak memiliki akses menghapus soal ini.' });
      return;
    }
    db.prepare('DELETE FROM questions WHERE id = ?').run(existing.id);
    broadcastSyncToAll('questions');
    res.json({ ok: true });
  }
);

// ---------- TOKEN MANAGEMENT ROUTES ----------

app.get('/api/tokens', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const rows = db
    .prepare(
      `SELECT t.*, u.full_name as teacher_name,
        (SELECT COUNT(*) FROM questions q WHERE q.subject = t.subject AND q.class_name = t.class_name) as question_count
       FROM tokens t
       LEFT JOIN users u ON u.id = t.teacher_id
       ORDER BY t.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  let tokens = rows.map((r) => ({
    id: String(r.id),
    token: String(r.token),
    teacherId: String(r.teacher_id),
    teacherName: r.teacher_name ? String(r.teacher_name) : undefined,
    subject: String(r.subject),
    className: String(r.class_name),
    isActive: Number(r.is_active) === 1,
    createdAt: String(r.created_at),
    questionCount: Number(r.question_count || 0),
  }));

  if (req.user!.role === 'teacher') {
    tokens = tokens.filter(
      (t) => req.user!.subjects.includes(t.subject) && req.user!.classes.includes(t.className)
    );
  }
  res.json({ tokens });
});

app.post('/api/tokens', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const subject = String(req.body?.subject || '').trim();
  const className = String(req.body?.className || '').trim();
  if (!subject || !className) {
    res.status(400).json({ error: 'Mata pelajaran dan kelas wajib dipilih.' });
    return;
  }
  if (req.user!.role === 'teacher') {
    if (!req.user!.subjects.includes(subject) || !req.user!.classes.includes(className)) {
      res.status(403).json({ error: 'Anda hanya dapat membuat token untuk mata pelajaran dan kelas yang Anda ampu.' });
      return;
    }
  }

  const existing = db
    .prepare('SELECT * FROM tokens WHERE subject = ? AND class_name = ?')
    .get(subject, className) as Record<string, unknown> | undefined;

  if (existing) {
    const newCode = generateTokenCode();
    db.prepare('UPDATE tokens SET token = ?, is_active = 1 WHERE id = ?').run(newCode, String(existing.id));
    broadcastSyncToAll('tokens');
    res.json({
      token: {
        id: String(existing.id),
        token: newCode,
        teacherId: String(existing.teacher_id),
        subject,
        className,
        isActive: true,
        createdAt: String(existing.created_at),
      },
    });
    return;
  }

  const id = genId('tok');
  const code = generateTokenCode();
  const createdAt = nowIso();
  db.prepare(
    'INSERT INTO tokens (id, token, teacher_id, subject, class_name, is_active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  ).run(id, code, req.user!.id, subject, className, createdAt);

  broadcastSyncToAll('tokens');
  res.status(201).json({
    token: {
      id,
      token: code,
      teacherId: req.user!.id,
      subject,
      className,
      isActive: true,
      createdAt,
    },
  });
});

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
    db.prepare('UPDATE tokens SET is_active = ? WHERE id = ?').run(nextActive, String(row.id));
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
    db.prepare('UPDATE tokens SET token = ?, is_active = 1 WHERE id = ?').run(code, String(row.id));
    broadcastSyncToAll('tokens');
    res.json({ token: code });
  }
);

app.delete(
  '/api/tokens/:id',
  requireAuth,
  requireRole('admin', 'teacher'),
  (req: AuthenticatedRequest, res: Response) => {
    db.prepare('DELETE FROM tokens WHERE id = ?').run(req.params.id);
    broadcastSyncToAll('tokens');
    res.json({ ok: true });
  }
);

// ---------- STUDENT EXAM ENGINE ROUTES ----------

function buildOrderedQuestionsForAttempt(attempt: ExamAttempt): ReturnType<typeof sanitizeQuestionForStudent>[] {
  if (attempt.questionOrder.length === 0) return [];
  const rows = db.prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ?').all(
    attempt.subject,
    attempt.className
  ) as Array<Record<string, unknown>>;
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

function finalizeAttempt(attempt: ExamAttempt, status: 'completed' | 'terminated_cheat', reasonForEmpty: string): ExamAttempt {
  const qRows = db
    .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ?')
    .all(attempt.subject, attempt.className) as Array<Record<string, unknown>>;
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
        (existing.matchingAnswers && Object.keys(existing.matchingAnswers).length > 0) ||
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
  };
  draftAttempt.score = recalculateAttemptScore(draftAttempt, qMap);

  db.prepare(
    `UPDATE exam_attempts
     SET status = ?, answers_json = ?, score = ?, finished_at = ?, last_heartbeat_at = ?
     WHERE id = ?`
  ).run(status, JSON.stringify(updatedAnswers), draftAttempt.score, ts, ts, attempt.id);

  return draftAttempt;
}

app.get('/api/exam/active', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const rows = db
    .prepare('SELECT * FROM exam_attempts WHERE student_id = ? ORDER BY attempt_number DESC, started_at DESC')
    .all(student.id) as Array<Record<string, unknown>>;

  if (rows.length === 0) {
    res.json({ mode: 'none', availableClasses: student.classes });
    return;
  }

  const attempts = rows.map(rowToAttempt);
  const latest = attempts[0];
  const sameScopeAttempts = attempts.filter(
    (a) => a.subject === latest.subject && a.className === latest.className
  );
  const questions = buildOrderedQuestionsForAttempt(latest);

  if (latest.status === 'in_progress') {
    res.json({
      mode: 'resume',
      attempt: latest,
      allAttempts: sameScopeAttempts,
      questions,
    });
    return;
  }

  res.json({
    mode: 'result',
    attempt: latest,
    allAttempts: sameScopeAttempts,
    questions,
  });
});

app.post('/api/exam/enter', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const studentName = String(req.body?.studentName || student.fullName).trim();
  const className = String(req.body?.className || student.classes[0] || '').trim();
  const absentNumber = String(req.body?.absentNumber || '').trim();
  const tokenCode = String(req.body?.tokenCode || '').trim().toUpperCase();
  const deviceType = String(req.body?.deviceType || 'Desktop').trim();

  if (!studentName || !className || !absentNumber || !tokenCode) {
    res.status(400).json({ error: 'Nama lengkap, kelas, nomor absen, dan token mata pelajaran wajib diisi.' });
    return;
  }

  const tokenRow = db.prepare('SELECT * FROM tokens WHERE upper(token) = ?').get(tokenCode) as
    | Record<string, unknown>
    | undefined;

  if (!tokenRow) {
    res.status(404).json({ error: `Token "${tokenCode}" tidak ditemukan. Periksa kembali token dari Guru.` });
    return;
  }
  if (Number(tokenRow.is_active) !== 1) {
    res.status(403).json({ error: `Token "${tokenCode}" sedang dinonaktifkan oleh Guru.` });
    return;
  }

  const tokenSubject = String(tokenRow.subject);
  const tokenClass = String(tokenRow.class_name);
  const tokenTeacherId = String(tokenRow.teacher_id);
  const tokenId = String(tokenRow.id);

  if (tokenClass !== className) {
    res.status(403).json({
      error: `Sinkronisasi Kelas Ditolak: Token "${tokenCode}" khusus untuk kelas ${tokenClass}, bukan kelas ${className}.`,
    });
    return;
  }

  if (student.classes.length > 0 && !student.classes.includes(className)) {
    res.status(403).json({
      error: `Akun Anda terdaftar di kelas ${student.classes.join(', ')}, tidak sesuai dengan kelas ${className}.`,
    });
    return;
  }

  // Update student profile full name if edited on entry form
  if (studentName !== student.fullName) {
    db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(studentName, student.id);
  }

  // Check if student (or matching studentName + className) already has attempts for this subject & class
  const existingRows = db
    .prepare(
      `SELECT * FROM exam_attempts
       WHERE subject = ? AND class_name = ?
         AND (student_id = ? OR lower(student_name) = lower(?))
       ORDER BY attempt_number DESC`
    )
    .all(tokenSubject, tokenClass, student.id, studentName) as Array<Record<string, unknown>>;

  if (existingRows.length > 0) {
    const allAttempts = existingRows.map(rowToAttempt);
    const latest = allAttempts[0];

    if (latest.status === 'in_progress') {
      // Check if all timers are 0
      const totalRem = Object.values(latest.questionTimers).reduce((a, b) => a + Math.max(0, b), 0);
      if (totalRem <= 0) {
        const finalized = finalizeAttempt(latest, 'completed', 'Tidak dikerjakan (Habis Waktu)');
        broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
        res.json({
          mode: 'result',
          attempt: finalized,
          allAttempts: [finalized, ...allAttempts.slice(1)],
          questions: buildOrderedQuestionsForAttempt(finalized),
        });
        return;
      }

      db.prepare('UPDATE exam_attempts SET device_type = ?, last_heartbeat_at = ? WHERE id = ?').run(
        deviceType,
        nowIso(),
        latest.id
      );
      latest.deviceType = deviceType;
      broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
      res.json({
        mode: 'resume',
        attempt: latest,
        allAttempts,
        questions: buildOrderedQuestionsForAttempt(latest),
      });
      return;
    }

    // Already finished -> show result directly!
    res.json({
      mode: 'result',
      attempt: latest,
      allAttempts,
      questions: buildOrderedQuestionsForAttempt(latest),
    });
    return;
  }

  // Load questions for (subject, className)
  const qRows = db
    .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ? ORDER BY created_at ASC')
    .all(tokenSubject, tokenClass) as Array<Record<string, unknown>>;

  if (qRows.length === 0) {
    res.status(400).json({
      error: `Bank Soal untuk ${tokenSubject} (${tokenClass}) masih kosong. Hubungi Guru mata pelajaran.`,
    });
    return;
  }

  const questions = qRows.map(rowToQuestion);
  const shuffledQuestions = shuffleArray(questions);
  const questionOrder = shuffledQuestions.map((q) => q.id);
  const optionOrders: Record<string, string[]> = {};
  const questionTimers: Record<string, number> = {};

  for (const q of shuffledQuestions) {
    questionTimers[q.id] = q.durationSeconds || DEFAULT_QUESTION_DURATION[q.type];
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
    attemptNumber: 1,
    attemptLabel: getAttemptLabel(1),
    status: 'in_progress',
    questionOrder,
    optionOrders,
    currentQuestionIndex: 0,
    questionTimers,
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
      token_id, token_code, teacher_id, subject, attempt_number, attempt_label,
      status, question_order_json, option_orders_json, current_question_index,
      question_timers_json, answers_json, cheat_count, score, device_type,
      started_at, finished_at, last_heartbeat_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    attempt.attemptNumber,
    attempt.attemptLabel,
    attempt.status,
    JSON.stringify(attempt.questionOrder),
    JSON.stringify(attempt.optionOrders),
    attempt.currentQuestionIndex,
    JSON.stringify(attempt.questionTimers),
    JSON.stringify(attempt.answers),
    attempt.cheatCount,
    attempt.score,
    attempt.deviceType,
    attempt.startedAt,
    attempt.finishedAt,
    attempt.lastHeartbeatAt
  );

  broadcastToStaff({ type: 'monitor:update', timestamp: ts });

  res.status(201).json({
    mode: 'started',
    attempt,
    allAttempts: [attempt],
    questions: buildOrderedQuestionsForAttempt(attempt),
  });
});

app.post('/api/exam/remedial', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const student = req.user!;
  const subject = String(req.body?.subject || '').trim();
  const className = String(req.body?.className || '').trim();
  const deviceType = String(req.body?.deviceType || 'Desktop').trim();

  const existingRows = db
    .prepare(
      'SELECT * FROM exam_attempts WHERE student_id = ? AND subject = ? AND class_name = ? ORDER BY attempt_number DESC'
    )
    .all(student.id, subject, className) as Array<Record<string, unknown>>;

  if (existingRows.length === 0) {
    res.status(400).json({ error: 'Belum ada pengerjaan nilai murni sebelumnya.' });
    return;
  }

  const allAttempts = existingRows.map(rowToAttempt);
  const latest = allAttempts[0];

  if (latest.status === 'in_progress') {
    res.json({
      mode: 'resume',
      attempt: latest,
      allAttempts,
      questions: buildOrderedQuestionsForAttempt(latest),
    });
    return;
  }

  if (latest.score >= 70) {
    res.status(400).json({ error: 'Nilai Anda sudah tuntas (>= 70), tidak perlu mengikuti remedial.' });
    return;
  }

  if (latest.attemptNumber >= 4) {
    res.status(400).json({ error: 'Batas maksimal Remedial 1, 2, dan 3 telah tercapai.' });
    return;
  }

  const qRows = db
    .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ? ORDER BY created_at ASC')
    .all(subject, className) as Array<Record<string, unknown>>;

  if (qRows.length === 0) {
    res.status(400).json({ error: 'Bank soal untuk mata pelajaran ini kosong.' });
    return;
  }

  const questions = qRows.map(rowToQuestion);
  const shuffledQuestions = shuffleArray(questions);
  const questionOrder = shuffledQuestions.map((q) => q.id);
  const optionOrders: Record<string, string[]> = {};
  const questionTimers: Record<string, number> = {};

  for (const q of shuffledQuestions) {
    questionTimers[q.id] = q.durationSeconds || DEFAULT_QUESTION_DURATION[q.type];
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
    attemptNumber: nextNum,
    attemptLabel: getAttemptLabel(nextNum),
    status: 'in_progress',
    questionOrder,
    optionOrders,
    currentQuestionIndex: 0,
    questionTimers,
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
      token_id, token_code, teacher_id, subject, attempt_number, attempt_label,
      status, question_order_json, option_orders_json, current_question_index,
      question_timers_json, answers_json, cheat_count, score, device_type,
      started_at, finished_at, last_heartbeat_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    attempt.attemptNumber,
    attempt.attemptLabel,
    attempt.status,
    JSON.stringify(attempt.questionOrder),
    JSON.stringify(attempt.optionOrders),
    attempt.currentQuestionIndex,
    JSON.stringify(attempt.questionTimers),
    JSON.stringify(attempt.answers),
    attempt.cheatCount,
    attempt.score,
    attempt.deviceType,
    attempt.startedAt,
    attempt.finishedAt,
    attempt.lastHeartbeatAt
  );

  broadcastToStaff({ type: 'monitor:update', timestamp: ts });

  res.status(201).json({
    mode: 'started',
    attempt,
    allAttempts: [attempt, ...allAttempts],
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
      res.json({ attempt, finalized: true });
      return;
    }

    const qRows = db
      .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ?')
      .all(attempt.subject, attempt.className) as Array<Record<string, unknown>>;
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
        const merged: StudentAnswerRecord = {
          ...(nextAnswers[qId] || { questionId: qId, autoScoreRatio: 0, updatedAt: ts }),
          ...ans,
          questionId: qId,
          updatedAt: ts,
        };
        merged.autoScoreRatio = q ? computeAutoScoreRatio(q, merged) : 0;
        nextAnswers[qId] = merged;
      }
    }

    const nextTimers =
      req.body?.questionTimers && typeof req.body.questionTimers === 'object'
        ? { ...attempt.questionTimers, ...req.body.questionTimers }
        : attempt.questionTimers;

    const currentQuestionIndex =
      typeof req.body?.currentQuestionIndex === 'number'
        ? Math.max(0, Math.min(attempt.questionOrder.length - 1, req.body.currentQuestionIndex))
        : attempt.currentQuestionIndex;

    const deviceType = req.body?.deviceType ? String(req.body.deviceType) : attempt.deviceType;
    const draftAttempt: ExamAttempt = {
      ...attempt,
      answers: nextAnswers,
      questionTimers: nextTimers,
      currentQuestionIndex,
      deviceType,
      lastHeartbeatAt: ts,
    };
    draftAttempt.score = recalculateAttemptScore(draftAttempt, qMap);

    db.prepare(
      `UPDATE exam_attempts
       SET current_question_index = ?, question_timers_json = ?, answers_json = ?, score = ?, device_type = ?, last_heartbeat_at = ?
       WHERE id = ?`
    ).run(
      currentQuestionIndex,
      JSON.stringify(nextTimers),
      JSON.stringify(nextAnswers),
      draftAttempt.score,
      deviceType,
      ts,
      attempt.id
    );

    broadcastToStaff({ type: 'monitor:update', timestamp: ts });
    res.json({ ok: true, score: draftAttempt.score });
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
    res.json({ attempt, terminated: true });
    return;
  }

  const ts = nowIso();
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

  // Count tab switches & window exits toward the 3-strike limit
  const countsTowardStrike = eventType === 'TAB_SWITCH' || eventType === 'WINDOW_BLUR';
  let nextCheatCount = attempt.cheatCount;
  if (countsTowardStrike) {
    nextCheatCount += 1;
    db.prepare('UPDATE exam_attempts SET cheat_count = ?, last_heartbeat_at = ? WHERE id = ?').run(
      nextCheatCount,
      ts,
      attempt.id
    );
    attempt.cheatCount = nextCheatCount;
  }

  let terminated = false;
  if (nextCheatCount >= 3) {
    attempt = finalizeAttempt(
      attempt,
      'terminated_cheat',
      'Tidak dikerjakan (Terlalu banyak keluar masuk tab/aplikasi)'
    );
    terminated = true;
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

  res.json({ cheatCount: nextCheatCount, terminated, attempt });
});

app.post('/api/exam/submit', requireAuth, requireRole('student'), (req: AuthenticatedRequest, res: Response) => {
  const attemptId = String(req.body?.attemptId || '');
  const reason = String(req.body?.reason || 'Tidak dikerjakan');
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
      .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ?')
      .all(attempt.subject, attempt.className) as Array<Record<string, unknown>>;
    const qMap = new Map(qRows.map((r) => {
      const q = rowToQuestion(r);
      return [q.id, q];
    }));

    if (req.body?.answers && typeof req.body.answers === 'object') {
      const ts = nowIso();
      for (const [qId, ans] of Object.entries(req.body.answers as Record<string, Partial<StudentAnswerRecord>>)) {
        const q = qMap.get(qId);
        const merged: StudentAnswerRecord = {
          ...(attempt.answers[qId] || { questionId: qId, autoScoreRatio: 0, updatedAt: ts }),
          ...ans,
          questionId: qId,
          updatedAt: ts,
        };
        merged.autoScoreRatio = q ? computeAutoScoreRatio(q, merged) : 0;
        attempt.answers[qId] = merged;
      }
    }

    attempt = finalizeAttempt(attempt, 'completed', reason);
    broadcastToStaff({ type: 'monitor:update', timestamp: nowIso() });
  }

  const allAttempts = (
    db
      .prepare(
        'SELECT * FROM exam_attempts WHERE student_id = ? AND subject = ? AND class_name = ? ORDER BY attempt_number DESC'
      )
      .all(attempt.studentId, attempt.subject, attempt.className) as Array<Record<string, unknown>>
  ).map(rowToAttempt);

  res.json({
    mode: 'result',
    attempt,
    allAttempts,
    questions: buildOrderedQuestionsForAttempt(attempt),
  });
});

// ---------- MONITORING, REKAP, GRADING & DIAGNOSTICS ----------

app.get('/api/monitor', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const subject = req.query.subject ? String(req.query.subject) : undefined;
  const className = req.query.className ? String(req.query.className) : undefined;
  const isTeacher = req.user!.role === 'teacher';

  const data = buildLiveMonitorData(
    onlineStudentIds,
    subject,
    className,
    isTeacher ? req.user!.subjects : undefined,
    isTeacher ? req.user!.classes : undefined
  );
  res.json(data);
});

app.get('/api/rekap', requireAuth, requireRole('admin', 'teacher'), (req: AuthenticatedRequest, res: Response) => {
  const subject = req.query.subject ? String(req.query.subject) : undefined;
  const className = req.query.className ? String(req.query.className) : undefined;
  const isTeacher = req.user!.role === 'teacher';

  const attemptRows = db
    .prepare('SELECT * FROM exam_attempts ORDER BY student_name ASC, attempt_number ASC')
    .all() as Array<Record<string, unknown>>;
  let attempts = attemptRows.map(rowToAttempt);

  if (subject) attempts = attempts.filter((a) => a.subject === subject);
  if (className) attempts = attempts.filter((a) => a.className === className);
  if (isTeacher) {
    attempts = attempts.filter(
      (a) => req.user!.subjects.includes(a.subject) && req.user!.classes.includes(a.className)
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
    const key = `${att.studentId}::${att.subject}::${att.className}`;
    if (!summaryMap.has(key)) {
      summaryMap.set(key, {
        key,
        studentId: att.studentId,
        studentUsername: att.studentUsername,
        studentName: att.studentName,
        className: att.className,
        absentNumber: att.absentNumber,
        subject: att.subject,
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
    isTeacher ? req.user!.subjects : undefined,
    isTeacher ? req.user!.classes : undefined
  );

  // Include all questions for detailed per-student analysis drawer
  const qRows = db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>;
  const questions = qRows.map(rowToQuestion);

  const cheatLogs = buildLiveMonitorData(
    onlineStudentIds,
    subject,
    className,
    isTeacher ? req.user!.subjects : undefined,
    isTeacher ? req.user!.classes : undefined
  ).cheatLogs;

  res.json({
    summaries: Array.from(summaryMap.values()),
    attempts,
    questionAnalysis,
    questions,
    cheatLogs,
  });
});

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
      .prepare('SELECT * FROM questions WHERE subject = ? AND class_name = ?')
      .all(attempt.subject, attempt.className) as Array<Record<string, unknown>>;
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

    broadcastSyncToAll('rekap');
    res.json({ ok: true, score: newScore, attempt: { ...attempt, score: newScore } });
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

// ---------- HTTP + WEBSOCKET + VITE SERVER ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/ws', 'http://localhost');
  const token = url.searchParams.get('token') || '';
  const user = getUserByBearerToken(token);
  if (!user) {
    ws.close(4001, 'Unauthorized');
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
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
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

  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Media Asesmen Interaktif SMAN 1 Batudaa Pantai running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
