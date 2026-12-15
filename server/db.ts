import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AssessmentSettings,
  AttemptStatus,
  CheatLogEntry,
  DbInstanceMeta,
  DifficultyCategory,
  ExamAttempt,
  LiveMonitorStudent,
  PortableDatabaseSnapshot,
  Question,
  QuestionAnalysisItem,
  QuestionType,
  RemedialRequest,
  RemedialRequestStatus,
  SemesterType,
  StudentAnswerRecord,
  SubjectToken,
  SyncDiagnosticIssue,
  UserAccount,
  UserRole,
} from '../src/types.js';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_ACADEMIC_YEARS,
  DEFAULT_CLASSES,
  DEFAULT_QUESTION_DURATION,
  DEFAULT_SEMESTER,
  DEFAULT_SUBJECTS,
  normalizeSemester,
} from '../src/types.js';
import {
  ensureRemoteSessionSecret,
  fetchRemoteRevision,
  fetchRemoteState,
  hasRemotePersistentStore,
  pushRemoteState,
  type RemotePersistentStatePayload,
} from './remoteSync.js';

const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = IS_SERVERLESS
  ? path.join(os.tmpdir(), 'sman1-tka-data')
  : path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'asesmen.db');
const SNAPSHOT_PATH = path.resolve(process.cwd(), 'server', 'seedSnapshot.json');
const SNAPSHOT_CANDIDATES = [
  SNAPSHOT_PATH,
  path.resolve(__dirname, 'seedSnapshot.json'),
  path.resolve(__dirname, '..', 'server', 'seedSnapshot.json'),
  path.resolve(process.cwd(), 'seedSnapshot.json'),
];

const SCHEMA_SQL = `
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = DELETE;
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS system_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'teacher', 'student')),
    subjects_json TEXT NOT NULL DEFAULT '[]',
    classes_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    teacher_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    class_name TEXT NOT NULL,
    type TEXT NOT NULL,
    prompt_html TEXT NOT NULL,
    chart_config_json TEXT,
    options_json TEXT NOT NULL DEFAULT '[]',
    correct_keys_json TEXT NOT NULL DEFAULT '[]',
    bs_statements_json TEXT NOT NULL DEFAULT '[]',
    matching_statements_json TEXT NOT NULL DEFAULT '[]',
    short_answer_key TEXT NOT NULL DEFAULT '',
    essay_keywords TEXT NOT NULL DEFAULT '',
    duration_seconds INTEGER NOT NULL DEFAULT 180,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    teacher_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    class_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS exam_attempts (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    student_username TEXT NOT NULL,
    student_name TEXT NOT NULL,
    class_name TEXT NOT NULL,
    absent_number TEXT NOT NULL,
    token_id TEXT NOT NULL,
    token_code TEXT NOT NULL,
    teacher_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    attempt_number INTEGER NOT NULL DEFAULT 1,
    attempt_label TEXT NOT NULL DEFAULT 'Nilai Murni',
    status TEXT NOT NULL DEFAULT 'in_progress',
    question_order_json TEXT NOT NULL DEFAULT '[]',
    option_orders_json TEXT NOT NULL DEFAULT '{}',
    current_question_index INTEGER NOT NULL DEFAULT 0,
    question_timers_json TEXT NOT NULL DEFAULT '{}',
    test_duration_seconds INTEGER NOT NULL DEFAULT 3600,
    remaining_seconds INTEGER NOT NULL DEFAULT 3600,
    answers_json TEXT NOT NULL DEFAULT '{}',
    cheat_count INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0,
    device_type TEXT NOT NULL DEFAULT 'Desktop',
    started_at TEXT NOT NULL,
    finished_at TEXT,
    last_heartbeat_at TEXT NOT NULL,
    completion_reason TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cheat_logs (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    student_name TEXT NOT NULL,
    class_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    event_type TEXT NOT NULL,
    detail TEXT NOT NULL,
    question_number INTEGER NOT NULL DEFAULT 1,
    device_type TEXT NOT NULL DEFAULT 'Desktop',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS remedial_requests (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    student_username TEXT NOT NULL,
    student_name TEXT NOT NULL,
    class_name TEXT NOT NULL,
    absent_number TEXT NOT NULL DEFAULT '',
    teacher_id TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL,
    semester TEXT NOT NULL DEFAULT 'Ganjil',
    academic_year TEXT NOT NULL DEFAULT '2026/2027',
    next_attempt_number INTEGER NOT NULL DEFAULT 2,
    next_attempt_label TEXT NOT NULL DEFAULT 'Remedial 1',
    latest_score REAL NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'consumed')),
    reviewed_by_teacher_id TEXT,
    reviewed_by_teacher_name TEXT,
    review_note TEXT NOT NULL DEFAULT '',
    requested_at TEXT NOT NULL,
    reviewed_at TEXT,
    consumed_attempt_id TEXT,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );
`;

function removeSqliteSidecars(dbFilePath: string) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      const p = `${dbFilePath}${suffix}`;
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore unlink error
    }
  }
}

function tryOpenAndVerifyDb(dbFilePath: string): DatabaseSync {
  const conn = new DatabaseSync(dbFilePath);
  try {
    conn.exec(SCHEMA_SQL);
    const qc = conn.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined;
    const status = qc ? String(Object.values(qc)[0] || '').toLowerCase() : '';
    if (status !== 'ok') {
      throw new Error(`SQLite quick_check failed: ${status || 'unknown'}`);
    }
    return conn;
  } catch (err) {
    try {
      conn.close();
    } catch {
      // ignore close error
    }
    throw err;
  }
}

function openResilientDatabase(): DatabaseSync {
  try {
    return tryOpenAndVerifyDb(DB_PATH);
  } catch (firstErr) {
    console.warn(
      'SQLite startup check failed, attempting WAL/sidecar recovery:',
      firstErr instanceof Error ? firstErr.message : firstErr
    );
    removeSqliteSidecars(DB_PATH);
    try {
      return tryOpenAndVerifyDb(DB_PATH);
    } catch (secondErr) {
      console.warn(
        'SQLite DB file corrupted, rebuilding clean database from snapshot/remote store:',
        secondErr instanceof Error ? secondErr.message : secondErr
      );
      removeSqliteSidecars(DB_PATH);
      try {
        if (fs.existsSync(DB_PATH)) {
          fs.renameSync(DB_PATH, `${DB_PATH}.corrupt`);
        }
      } catch {
        try {
          fs.unlinkSync(DB_PATH);
        } catch {
          // ignore
        }
      }
      return tryOpenAndVerifyDb(DB_PATH);
    }
  }
}

export const db = openResilientDatabase();

export const TOKEN_LIFETIME_MS = 10 * 60 * 1000;

export function computeTokenExpiresAt(fromMs = Date.now()): string {
  return new Date(fromMs + TOKEN_LIFETIME_MS).toISOString();
}

function ensureColumnMigrations() {
  const qCols = (db.prepare('PRAGMA table_info(questions)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!qCols.includes('target_classes_json')) {
    db.exec("ALTER TABLE questions ADD COLUMN target_classes_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!qCols.includes('semester')) {
    db.exec("ALTER TABLE questions ADD COLUMN semester TEXT NOT NULL DEFAULT 'Ganjil'");
  }
  if (!qCols.includes('academic_year')) {
    db.exec(`ALTER TABLE questions ADD COLUMN academic_year TEXT NOT NULL DEFAULT '${DEFAULT_ACADEMIC_YEAR}'`);
  }

  const tokenCols = (db.prepare('PRAGMA table_info(tokens)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!tokenCols.includes('duration_minutes')) {
    db.exec('ALTER TABLE tokens ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60');
  }
  if (!tokenCols.includes('expires_at')) {
    db.exec("ALTER TABLE tokens ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
  }
  if (!tokenCols.includes('target_classes_json')) {
    db.exec("ALTER TABLE tokens ADD COLUMN target_classes_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!tokenCols.includes('semester')) {
    db.exec("ALTER TABLE tokens ADD COLUMN semester TEXT NOT NULL DEFAULT 'Ganjil'");
  }
  if (!tokenCols.includes('academic_year')) {
    db.exec(`ALTER TABLE tokens ADD COLUMN academic_year TEXT NOT NULL DEFAULT '${DEFAULT_ACADEMIC_YEAR}'`);
  }

  const attemptCols = (db.prepare('PRAGMA table_info(exam_attempts)').all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  if (!attemptCols.includes('test_duration_seconds')) {
    db.exec('ALTER TABLE exam_attempts ADD COLUMN test_duration_seconds INTEGER NOT NULL DEFAULT 3600');
  }
  if (!attemptCols.includes('remaining_seconds')) {
    db.exec('ALTER TABLE exam_attempts ADD COLUMN remaining_seconds INTEGER NOT NULL DEFAULT 3600');
  }
  if (!attemptCols.includes('completion_reason')) {
    db.exec("ALTER TABLE exam_attempts ADD COLUMN completion_reason TEXT NOT NULL DEFAULT ''");
  }
  if (!attemptCols.includes('semester')) {
    db.exec("ALTER TABLE exam_attempts ADD COLUMN semester TEXT NOT NULL DEFAULT 'Ganjil'");
  }
  if (!attemptCols.includes('academic_year')) {
    db.exec(`ALTER TABLE exam_attempts ADD COLUMN academic_year TEXT NOT NULL DEFAULT '${DEFAULT_ACADEMIC_YEAR}'`);
  }
}

ensureColumnMigrations();

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function generateNextStudentUsername(reservedLower?: Set<string>): string {
  const rows = db.prepare('SELECT username FROM users').all() as Array<{ username: string }>;
  const usedLower = new Set<string>();
  let maxNum = 0;

  for (const r of rows) {
    const uname = String(r.username || '').trim();
    if (!uname) continue;
    usedLower.add(uname.toLowerCase());
    const m = /^murid(\d+)$/i.exec(uname);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }

  if (reservedLower) {
    for (const r of reservedLower) {
      const low = String(r || '').trim().toLowerCase();
      if (!low) continue;
      usedLower.add(low);
      const m = /^murid(\d+)$/i.exec(low);
      if (m) {
        const n = Number.parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
  }

  let nextNum = maxNum + 1;
  while (true) {
    const candidate = `murid${String(nextNum).padStart(2, '0')}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    nextNum++;
  }
}

export const generateRandomStudentUsername = generateNextStudentUsername;

export function generateTokenCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 30; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[crypto.randomInt(0, chars.length)];
    }
    const existing = db.prepare('SELECT id FROM tokens WHERE token = ?').get(code);
    if (!existing) return code;
  }
  return `TKA${crypto.randomInt(100, 999)}`;
}

export function rowToUser(row: Record<string, unknown>): UserAccount {
  return {
    id: String(row.id),
    username: String(row.username),
    fullName: String(row.full_name),
    role: String(row.role) as UserRole,
    subjects: JSON.parse(String(row.subjects_json || '[]')),
    classes: JSON.parse(String(row.classes_json || '[]')),
    isActive: Number(row.is_active) === 1,
    createdAt: String(row.created_at),
  };
}

export function normalizeTargetClasses(raw: unknown, fallbackClass = ''): string[] {
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.map((x) => String(x || '').trim()).filter(Boolean);
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.map((x) => String(x || '').trim()).filter(Boolean);
      }
    } catch {
      list = raw
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    }
  }
  const unique = Array.from(new Set(list));
  if (unique.length === 0 && fallbackClass.trim()) {
    return [fallbackClass.trim()];
  }
  return unique;
}

export function getQuestionTargetClasses(q: Pick<Question, 'className' | 'targetClasses'>): string[] {
  return normalizeTargetClasses(q.targetClasses, q.className);
}

export function getTokenTargetClasses(t: Pick<SubjectToken, 'className' | 'targetClasses'>): string[] {
  return normalizeTargetClasses(t.targetClasses, t.className);
}

export function questionMatchesClass(q: Pick<Question, 'className' | 'targetClasses'>, cls: string): boolean {
  return getQuestionTargetClasses(q).includes(cls);
}

export function questionMatchesAnyClass(
  q: Pick<Question, 'className' | 'targetClasses'>,
  classes: string[]
): boolean {
  const qClasses = getQuestionTargetClasses(q);
  return classes.some((c) => qClasses.includes(c));
}

export function tokenMatchesClass(t: Pick<SubjectToken, 'className' | 'targetClasses'>, cls: string): boolean {
  return getTokenTargetClasses(t).includes(cls);
}

export function tokenMatchesAnyClass(
  t: Pick<SubjectToken, 'className' | 'targetClasses'>,
  classes: string[]
): boolean {
  const tClasses = getTokenTargetClasses(t);
  return classes.some((c) => tClasses.includes(c));
}

export function getQuestionsForSubjectAndClass(
  subject: string,
  className: string,
  semester?: SemesterType,
  academicYear?: string
): Question[] {
  const rows = db
    .prepare('SELECT * FROM questions WHERE subject = ? ORDER BY created_at ASC')
    .all(subject) as Array<Record<string, unknown>>;
  return rows
    .map(rowToQuestion)
    .filter((q) => {
      if (!questionMatchesClass(q, className)) return false;
      if (semester && (q.semester || DEFAULT_SEMESTER) !== semester) return false;
      if (academicYear && (q.academicYear || DEFAULT_ACADEMIC_YEAR) !== academicYear) return false;
      return true;
    });
}

export function rowToQuestion(row: Record<string, unknown>): Question {
  const baseClass = String(row.class_name || '').trim();
  const targetClasses = normalizeTargetClasses(row.target_classes_json, baseClass);
  const semester = normalizeSemester(row.semester);
  const academicYear = String(row.academic_year || '').trim() || DEFAULT_ACADEMIC_YEAR;
  return {
    id: String(row.id),
    teacherId: String(row.teacher_id),
    teacherName: row.teacher_name ? String(row.teacher_name) : undefined,
    subject: String(row.subject),
    className: targetClasses[0] || baseClass,
    targetClasses,
    semester,
    academicYear,
    type: String(row.type) as QuestionType,
    promptHtml: String(row.prompt_html),
    chartConfig: row.chart_config_json ? JSON.parse(String(row.chart_config_json)) : null,
    options: JSON.parse(String(row.options_json || '[]')),
    correctKeys: JSON.parse(String(row.correct_keys_json || '[]')),
    bsStatements: JSON.parse(String(row.bs_statements_json || '[]')),
    matchingStatements: JSON.parse(String(row.matching_statements_json || '[]')),
    shortAnswerKey: String(row.short_answer_key || ''),
    essayKeywords: String(row.essay_keywords || ''),
    durationSeconds: Number(row.duration_seconds || 180),
    source: (String(row.source || 'manual') as 'manual' | 'word'),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function rowToToken(row: Record<string, unknown>): SubjectToken {
  const isActive = Number(row.is_active) === 1;
  const expiresAt = String(row.expires_at || '').trim() || computeTokenExpiresAt();
  const baseClass = String(row.class_name || '').trim();
  const targetClasses = normalizeTargetClasses(row.target_classes_json, baseClass);
  const semester = normalizeSemester(row.semester);
  const academicYear = String(row.academic_year || '').trim() || DEFAULT_ACADEMIC_YEAR;

  return {
    id: String(row.id),
    token: String(row.token),
    teacherId: String(row.teacher_id),
    teacherName: row.teacher_name ? String(row.teacher_name) : undefined,
    subject: String(row.subject),
    className: targetClasses[0] || baseClass,
    targetClasses,
    semester,
    academicYear,
    isActive,
    durationMinutes: Math.max(1, Number(row.duration_minutes || 60)),
    expiresAt,
    remainingSeconds: 0,
    createdAt: String(row.created_at),
    questionCount: row.question_count !== undefined ? Number(row.question_count || 0) : undefined,
  };
}

export function rotateExpiredTokensIfNeeded(): boolean {
  // Token tidak lagi memakai timer otomatis; token hanya diperbarui secara manual oleh Admin/Guru.
  return false;
}

export function rowToAttempt(row: Record<string, unknown>): ExamAttempt {
  const questionTimers: Record<string, number> = JSON.parse(String(row.question_timers_json || '{}'));
  const legacySum = Object.values(questionTimers).reduce((a, b) => a + Math.max(0, Number(b) || 0), 0);
  const testDurationSeconds =
    Number(row.test_duration_seconds) > 0
      ? Number(row.test_duration_seconds)
      : legacySum > 0
        ? legacySum
        : 3600;
  const rawRem = row.remaining_seconds !== undefined && row.remaining_seconds !== null
    ? Number(row.remaining_seconds)
    : legacySum > 0
      ? legacySum
      : testDurationSeconds;
  const rawReason = String(row.completion_reason || '').trim();
  const validReasons = new Set(['normal', 'timeout', 'teacher_finish', 'cheat', 'teacher_kick']);
  const completionReason = validReasons.has(rawReason)
    ? (rawReason as ExamAttempt['completionReason'])
    : undefined;
  const semester = normalizeSemester(row.semester);
  const academicYear = String(row.academic_year || '').trim() || DEFAULT_ACADEMIC_YEAR;

  return {
    id: String(row.id),
    studentId: String(row.student_id),
    studentUsername: String(row.student_username),
    studentName: String(row.student_name),
    className: String(row.class_name),
    absentNumber: String(row.absent_number),
    tokenId: String(row.token_id),
    tokenCode: String(row.token_code),
    teacherId: String(row.teacher_id),
    subject: String(row.subject),
    semester,
    academicYear,
    attemptNumber: Number(row.attempt_number),
    attemptLabel: String(row.attempt_label),
    status: String(row.status) as AttemptStatus,
    questionOrder: JSON.parse(String(row.question_order_json || '[]')),
    optionOrders: JSON.parse(String(row.option_orders_json || '{}')),
    currentQuestionIndex: Number(row.current_question_index || 0),
    questionTimers,
    testDurationSeconds,
    remainingSeconds: Math.max(0, rawRem),
    answers: JSON.parse(String(row.answers_json || '{}')),
    cheatCount: Number(row.cheat_count || 0),
    score: Number(row.score || 0),
    deviceType: String(row.device_type || 'Desktop'),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    lastHeartbeatAt: String(row.last_heartbeat_at),
    completionReason,
  };
}

export function rowToRemedialRequest(row: Record<string, unknown>): RemedialRequest {
  const rawStatus = String(row.status || 'pending').trim();
  const validStatuses = new Set<RemedialRequestStatus>(['pending', 'approved', 'rejected', 'consumed']);
  const status: RemedialRequestStatus = validStatuses.has(rawStatus as RemedialRequestStatus)
    ? (rawStatus as RemedialRequestStatus)
    : 'pending';
  return {
    id: String(row.id),
    attemptId: String(row.attempt_id),
    studentId: String(row.student_id),
    studentUsername: String(row.student_username || ''),
    studentName: String(row.student_name || ''),
    className: String(row.class_name),
    absentNumber: String(row.absent_number || ''),
    teacherId: String(row.teacher_id || ''),
    subject: String(row.subject),
    semester: normalizeSemester(row.semester),
    academicYear: String(row.academic_year || '').trim() || DEFAULT_ACADEMIC_YEAR,
    nextAttemptNumber: Number(row.next_attempt_number || 2),
    nextAttemptLabel: String(row.next_attempt_label || 'Remedial 1'),
    latestScore: Number(row.latest_score || 0),
    reason: String(row.reason || ''),
    status,
    reviewedByTeacherId: row.reviewed_by_teacher_id ? String(row.reviewed_by_teacher_id) : null,
    reviewedByTeacherName: row.reviewed_by_teacher_name ? String(row.reviewed_by_teacher_name) : null,
    reviewNote: String(row.review_note || ''),
    requestedAt: String(row.requested_at || nowIso()),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    consumedAttemptId: row.consumed_attempt_id ? String(row.consumed_attempt_id) : null,
  };
}

export function sanitizeQuestionForStudent(q: Question, optionOrder?: string[]) {
  let orderedOptions = q.options;
  if (optionOrder && optionOrder.length > 0) {
    const map = new Map(q.options.map((o) => [o.id, o]));
    orderedOptions = optionOrder.map((id) => map.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
    for (const o of q.options) {
      if (!orderedOptions.some((x) => x.id === o.id)) {
        orderedOptions.push(o);
      }
    }
  }
  return {
    id: q.id,
    subject: q.subject,
    className: q.className,
    type: q.type,
    promptHtml: q.promptHtml,
    chartConfig: q.chartConfig || null,
    options: orderedOptions,
    bsStatements: q.bsStatements.map((s) => ({ id: s.id, textHtml: s.textHtml })),
    matchingStatements: q.matchingStatements.map((s) => ({ id: s.id, textHtml: s.textHtml })),
    durationSeconds: q.durationSeconds,
  };
}

export function computeAutoScoreRatio(question: Question, answer: Partial<StudentAnswerRecord>): number {
  if (!answer) return 0;

  if (question.type === 'PG') {
    const selected = answer.selectedKeys?.[0];
    if (!selected) return 0;
    return question.correctKeys.includes(selected) ? 1 : 0;
  }

  if (question.type === 'PGK') {
    const selected = Array.from(new Set(answer.selectedKeys || []));
    if (selected.length === 0) return 0;
    const correctSet = new Set(question.correctKeys);
    let hits = 0;
    let wrongs = 0;
    for (const key of selected) {
      if (correctSet.has(key)) hits++;
      else wrongs++;
    }
    const totalCorrect = Math.max(1, question.correctKeys.length);
    return Math.max(0, Number(((hits - wrongs * 0.5) / totalCorrect).toFixed(4)));
  }

  if (question.type === 'BS') {
    const map = answer.bsAnswers || {};
    if (question.bsStatements.length === 0) return 0;
    let correct = 0;
    for (const st of question.bsStatements) {
      if (typeof map[st.id] === 'boolean' && map[st.id] === st.correct) {
        correct++;
      }
    }
    return Number((correct / question.bsStatements.length).toFixed(4));
  }

  if (question.type === 'MENJODOHKAN') {
    const map = answer.matchingAnswers || {};
    if (question.matchingStatements.length === 0) return 0;
    let correct = 0;
    const usedOptionIds = new Set<string>();
    for (const st of question.matchingStatements) {
      const chosen = map[st.id];
      if (!chosen) continue;
      // Prevent duplicate pairing exploit: one option may only be paired once per question
      if (usedOptionIds.has(chosen)) continue;
      usedOptionIds.add(chosen);
      if (chosen === st.correctOptionId) {
        correct++;
      }
    }
    return Number((correct / question.matchingStatements.length).toFixed(4));
  }

  if (question.type === 'ISIAN') {
    const raw = (answer.textAnswer || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!raw) return 0;
    const accepted = question.shortAnswerKey
      .split(/[|;]/)
      .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
      .filter(Boolean);
    return accepted.includes(raw) ? 1 : 0;
  }

  if (question.type === 'URAIAN') {
    const raw = (answer.textAnswer || '').trim().toLowerCase();
    if (!raw) return 0;
    const keywords = question.essayKeywords
      .split(/[,;|]/)
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    if (keywords.length === 0) {
      return raw.length >= 15 ? 1 : 0.5;
    }
    let matched = 0;
    for (const kw of keywords) {
      if (raw.includes(kw)) matched++;
    }
    return Number((matched / keywords.length).toFixed(4));
  }

  return 0;
}

export function recalculateAttemptScore(attempt: ExamAttempt, questionMap: Map<string, Question>): number {
  const totalQuestions = attempt.questionOrder.length;
  if (totalQuestions === 0) return 0;
  let sumRatio = 0;
  for (const qId of attempt.questionOrder) {
    const rec = attempt.answers[qId];
    if (!rec) continue;
    const q = questionMap.get(qId);
    const ratio =
      typeof rec.manualScoreRatio === 'number'
        ? Math.max(0, Math.min(1, rec.manualScoreRatio))
        : q
          ? computeAutoScoreRatio(q, rec)
          : rec.autoScoreRatio || 0;
    sumRatio += ratio;
  }
  return Number(((sumRatio / totalQuestions) * 100).toFixed(2));
}

export function getAttemptLabel(attemptNumber: number): string {
  if (attemptNumber <= 1) return 'Nilai Murni';
  return `Remedial ${attemptNumber - 1}`;
}

export function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function seedDatabaseIfNeeded() {
  const adminUsername = (process.env.ADMIN_USERNAME || 'Admin').trim() || 'Admin';
  const adminPassword = (process.env.ADMIN_PASSWORD || '').trim() || 'Admin123';

  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as
    | { id: string }
    | undefined;

  if (!existingAdmin) {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'admin', '[]', '[]', 1, ?)`
    ).run('usr_admin_1', adminUsername, hashPassword(adminPassword), 'Administrator & Operator Sekolah', ts);
  } else if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()) {
    db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run(
      adminUsername,
      hashPassword(process.env.ADMIN_PASSWORD.trim()),
      existingAdmin.id
    );
  }

  const existingInst = db
    .prepare("SELECT value FROM system_meta WHERE key = 'db_instance_id'")
    .get() as { value: string } | undefined;
  if (!existingInst) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('db_instance_id', ?)").run(
      genId('dbinst')
    );
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('runtime_mutations', '0')").run();
  }

  const snapshotLoaded = hydrateFromSeedSnapshotIfPresent();

  const seedDoneRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'initial_seed_done'")
    .get() as { value: string } | undefined;

  if (!seedDoneRow && !snapshotLoaded) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('initial_seed_done', '1')").run();
    const userCountRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    if (userCountRow.cnt <= 1) {
    const ts = nowIso();
    const teacherId = 'usr_guru_ekonomi';
    db.prepare(
      `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'teacher', ?, ?, 1, ?)`
    ).run(
      teacherId,
      'guru_ekonomi',
      hashPassword('Guru123'),
      'Guru Ekonomi SMAN 1 Batudaa Pantai',
      JSON.stringify(['Ekonomi']),
      JSON.stringify(['XA', 'XB', 'XI', 'XII']),
      ts
    );

    // Seed 1 active token for Ekonomi XI
    db.prepare(
      `INSERT INTO tokens (id, token, teacher_id, subject, class_name, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run('tok_eko_1', 'EKO101', teacherId, 'Ekonomi', 'XI', ts);

    // Seed 6 TKA-style Ekonomi questions covering all 6 question types
    const sampleQuestions: Array<Omit<Question, 'createdAt' | 'updatedAt'>> = [
      {
        id: 'q_eko_pg_1',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'PG',
        promptHtml:
          '<p style="text-align: justify;">Perhatikan grafik keseimbangan pasar komoditas beras di Gorontalo berikut ini. Diketahui fungsi permintaan $Q_d = 120 - 2P$ dan fungsi penawaran $Q_s = -30 + 3P$. Jika pemerintah menetapkan harga dasar sebesar Rp35.000/kg, maka dampak yang paling tepat terjadi pada pasar adalah...</p>',
        chartConfig: {
          type: 'supply_demand',
          title: 'Kurva Permintaan & Penawaran Beras (dalam ribu Rp)',
          xLabel: 'Kuantitas (Q)',
          yLabel: 'Harga (P)',
          seriesLabel1: 'Permintaan (Qd)',
          seriesLabel2: 'Penawaran (Qs)',
          points: [
            { label: 'P=20', value: 80, value2: 30 },
            { label: 'P=25', value: 70, value2: 45 },
            { label: 'P=30', value: 60, value2: 60 },
            { label: 'P=35', value: 50, value2: 75 },
            { label: 'P=40', value: 40, value2: 90 },
          ],
        },
        options: [
          { id: 'A', textHtml: 'Terjadi kelebihan penawaran (excess supply) sebanyak 25 unit' },
          { id: 'B', textHtml: 'Terjadi kelebihan permintaan (excess demand) sebanyak 25 unit' },
          { id: 'C', textHtml: 'Pasar mencapai titik keseimbangan baru pada harga Rp35.000' },
          { id: 'D', textHtml: 'Jumlah barang yang diminta meningkat menjadi 75 unit' },
          { id: 'E', textHtml: 'Terjadi kelangkaan beras sebanyak 50 unit di pasar lokal' },
        ],
        correctKeys: ['A'],
        bsStatements: [],
        matchingStatements: [],
        shortAnswerKey: '',
        essayKeywords: '',
        durationSeconds: DEFAULT_QUESTION_DURATION.PG,
        source: 'manual',
      },
      {
        id: 'q_eko_pgk_2',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'PGK',
        promptHtml:
          '<p style="text-align: justify;">Bank Indonesia menjalankan kebijakan moneter kontraktif untuk mengendalikan laju inflasi yang melebihi target tahunan. Manakah <strong>3 (tiga) instrumen</strong> kebijakan moneter kontraktif yang tepat untuk mengurangi jumlah uang beredar ($M_s$) di masyarakat?</p>',
        chartConfig: null,
        options: [
          { id: 'A', textHtml: 'Menaikkan suku bunga acuan (BI-Rate)' },
          { id: 'B', textHtml: 'Menjual Surat Berharga Negara (SBN) melalui operasi pasar terbuka' },
          { id: 'C', textHtml: 'Menaikkan rasio giro wajib minimum (GWM) perbankan' },
          { id: 'D', textHtml: 'Menurunkan tarif pajak penghasilan badan usaha' },
          { id: 'E', textHtml: 'Membeli kembali surat berharga dari bank umum' },
        ],
        correctKeys: ['A', 'B', 'C'],
        bsStatements: [],
        matchingStatements: [],
        shortAnswerKey: '',
        essayKeywords: '',
        durationSeconds: DEFAULT_QUESTION_DURATION.PGK,
        source: 'manual',
      },
      {
        id: 'q_eko_bs_3',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'BS',
        promptHtml:
          '<p style="text-align: justify;">Cermati tabel data Pendapatan Nasional Negara X (dalam miliar rupiah) berikut:</p><table><thead><tr><th>Komponen Ekonomi</th><th>Nilai (Miliar Rp)</th></tr></thead><tbody><tr><td>Produk Domestik Bruto (PDB)</td><td>4.500</td></tr><tr><td>Pendapatan Faktor Neto Luar Negeri</td><td>-250</td></tr><tr><td>Penyusutan Barang Modal</td><td>150</td></tr><tr><td>Pajak Tidak Langsung</td><td>200</td></tr></tbody></table><p style="text-align: justify;">Tentukan kebenaran setiap pernyataan berikut berdasarkan tabel di atas!</p>',
        chartConfig: null,
        options: [],
        correctKeys: [],
        bsStatements: [
          { id: 'bs1', textHtml: 'Nilai Produk Nasional Bruto (PNB) Negara X adalah Rp4.250 miliar.', correct: true },
          { id: 'bs2', textHtml: 'Nilai Produk Nasional Neto (PNN) Negara X adalah Rp4.400 miliar.', correct: false },
          { id: 'bs3', textHtml: 'Pendapatan Nasional Neto (NNI) bernilai Rp3.900 miliar.', correct: true },
        ],
        matchingStatements: [],
        shortAnswerKey: '',
        essayKeywords: '',
        durationSeconds: DEFAULT_QUESTION_DURATION.BS,
        source: 'manual',
      },
      {
        id: 'q_eko_match_4',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'MENJODOHKAN',
        promptHtml:
          '<p style="text-align: justify;">Pasangkan setiap konsep elastisitas permintaan di sebelah kiri dengan koefisien atau karakteristik yang sesuai di sebelah kanan!</p>',
        chartConfig: null,
        options: [
          { id: 'M1', textHtml: 'Elastis ($E_d > 1$), contohnya barang elektronik/mewah' },
          { id: 'M2', textHtml: 'Inelastis ($E_d < 1$), contohnya bahan pokok seperti garam/beras' },
          { id: 'M3', textHtml: 'Elastis Uniter ($E_d = 1$), persentase perubahan $Q$ sama dengan $P$' },
          { id: 'M4', textHtml: 'Elastis Sempurna ($E_d = \\infty$), kurva sejajar sumbu horizontal' },
          { id: 'M5', textHtml: 'Inelastis Sempurna ($E_d = 0$), contohnya obat darurat medis' },
        ],
        correctKeys: [],
        bsStatements: [],
        matchingStatements: [
          { id: 'ms1', textHtml: 'Permintaan konsumen sangat peka terhadap perubahan harga barang sekunder.', correctOptionId: 'M1' },
          { id: 'ms2', textHtml: 'Perubahan harga sebesar 20% hanya menurunkan jumlah barang diminta sebesar 5%.', correctOptionId: 'M2' },
          { id: 'ms3', textHtml: 'Berapapun harga yang berubah, jumlah barang yang diminta tetap sama.', correctOptionId: 'M5' },
        ],
        shortAnswerKey: '',
        essayKeywords: '',
        durationSeconds: DEFAULT_QUESTION_DURATION.MENJODOHKAN,
        source: 'manual',
      },
      {
        id: 'q_eko_isian_5',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'ISIAN',
        promptHtml:
          '<p style="text-align: justify;">Harga jeruk naik dari Rp10.000/kg menjadi Rp12.000/kg, sehingga jumlah permintaan turun dari 50 kg menjadi 40 kg. Hitunglah besarnya koefisien elastisitas harga permintaan ($|E_d|$) secara absolut!</p><p><em>Rumus:</em> $|E_d| = \\left|\\frac{\\Delta Q}{\\Delta P} \\times \\frac{P_1}{Q_1}\\right|$</p>',
        chartConfig: null,
        options: [],
        correctKeys: [],
        bsStatements: [],
        matchingStatements: [],
        shortAnswerKey: '1|1,0|1.0|satu',
        essayKeywords: '',
        durationSeconds: DEFAULT_QUESTION_DURATION.ISIAN,
        source: 'manual',
      },
      {
        id: 'q_eko_uraian_6',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI',
        type: 'URAIAN',
        promptHtml:
          '<p style="text-align: justify;">Wilayah pesisir Kecamatan Batudaa Pantai memiliki potensi besar pada sektor perikanan tangkap dan pariwisata bahari. Analisislah <strong>dua masalah pokok ekonomi modern</strong> (<em>What</em> dan <em>For Whom</em>) yang perlu dipecahkan oleh pelaku UMKM nelayan setempat agar usaha mereka berdaya saing!</p>',
        chartConfig: null,
        options: [],
        correctKeys: [],
        bsStatements: [],
        matchingStatements: [],
        shortAnswerKey: '',
        essayKeywords: 'what,barang,produk,ikan,for whom,konsumen,pasar,umkm',
        durationSeconds: DEFAULT_QUESTION_DURATION.URAIAN,
        source: 'manual',
      },
    ];

    const insertQ = db.prepare(`
      INSERT INTO questions (
        id, teacher_id, subject, class_name, type, prompt_html, chart_config_json,
        options_json, correct_keys_json, bs_statements_json, matching_statements_json,
        short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const q of sampleQuestions) {
      insertQ.run(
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
        ts,
        ts
      );
    }
    syncDevSnapshotIfApplicable({ incrementMutation: false });
  }
  } else if (snapshotLoaded) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('initial_seed_done', '1')").run();
  }

  applySchoolRosterAndCatalogMigrationV2();
  ensureClassXBCoverageMigrationV3();
  ensureSequentialMuridUsernamesMigrationV4();

  getClassList();
  getSubjectList();
}

const SCHOOL_ROSTER_V2: Record<'XA' | 'XB' | 'XI' | 'XII', string[]> = {
  XA: [
    'Abdul Fadil Keku',
    'Adelia Y. Yunus',
    'Ain R. Dami',
    'Allvaro Anugrah F. Rahim',
    'Aprilia J. Igirisa',
    'Chairul Royyan Irwan B. Tiro',
    'Kevin Pratama Akuba',
    'Nabil Adam',
    'Meyke Siswati G. Mohamad',
    'Moh. Fauzan M. Halid',
    'Moh. Rifky Adytia Napu',
    'Nurlela H. Umar',
    'Nurmawati G. Mohamad',
    'Rifki S. Salam',
    'Shaparil R. Dami',
    'Shelan M. Alinti',
    'Siti Nur Alisa H. Berahim',
    'Siti Sabrina J. Ahmad',
    'Tesya L. Aliasa',
    'Tiyo Prasetyo Hantuli',
  ],
  XB: [
    'Aca S. Napi',
    'Alya Usman',
    'Aryandi R. Yunus',
    'Asraf Jailani P. Hasan',
    'Ayusetyaningsih R. Ismail',
    'Fadil Rahman Pateda',
    'Mohamad Atfal A. Ismail',
    'Mohamad Farhan Pontoh',
    'Nada N. Aminu',
    'Najwa Y. Yunus',
    'Nurvita D. Husain',
    'Revan R. Tantu',
    'Taufik Y. Rahman',
    'Shelin M. Alinti',
    'Sri Susanti U. Napu',
    'Suci Ibrahim',
    "Yusni Ma'ruf",
  ],
  XI: [
    'Abel Pratama Katili',
    'Adelia Agu',
    'Anastasya Talib',
    'Andika P. Latoini',
    'Cindra H. Mohamad',
    'Dea Ananda Nusi',
    'Dea Ananda Sadapu',
    'Dimas Saputra R. Antu',
    'Dwi Rangga B. Yahya',
    'Elsawati M. Alinti',
    'Farel Mahmud',
    'Fatma Igirisa',
    'Fauzan R. Rahman',
    'Greis R. Sapiun',
    'Hamsah Ibrahim',
    'Ismail Mantali',
    'Ismail Usman',
    'M. Chaidar Ali',
    'Moh. Aslam R. Hemeto',
    'Moh. Azwar Ahmad',
    'Moh. Rifaldo Arbie',
    'Moh. Riski Ahmad',
    'Moh. Syahrul Thalib',
    'Muhammad Husin',
    'Nikita Umar',
    'Nuraini A. Yusuf',
    'Parel Pasilia',
    'Rofiq Adrianto Katili',
    'Silva Talib',
    'Sulistiya Kaharu',
    'Syahlan Zulkifli Mamu',
    'Syahril Naha',
    'Ummi Salam Toka',
    'Valentino E. Karim',
    'Nabila Hemuto',
  ],
  XII: [
    'Afdan Dami',
    'Amelia Nasim',
    'Aprilia Dwi Putri Arbie',
    'Arjun Ishak',
    'Dimas Prasetya Hasim',
    'Elsa S. Gani',
    'Falen A. Djuko',
    'Gabriela S. Rahman',
    'Imel Sunge',
    'Irma Hamsia',
    'Moh. Rafki R. Nani',
    'Mohammad Riskiaditya Abdullah',
    'Muhamad Andika A. Gani',
    'Nelva Anindhita H. Adam',
    'Nurhiya J. katili',
    'Putri Anggun Maruf',
    'Refli Yunus',
    'Rehan A. Salilama',
    'Rendi Husain',
    'Salwa Januriska Dunggio',
    'Syahril Aimanullah A. Singgu',
    'Tias Yolanda Isima',
  ],
};

export function applySchoolRosterAndCatalogMigrationV2(force = false) {
  const alreadyRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'roster_migration_v2'")
    .get() as { value: string } | undefined;
  if (!force && alreadyRow?.value === '1') {
    return;
  }

  const ts = nowIso();
  const studentDefaultHash = hashPassword('Murid123');
  const targetClasses: Array<'XA' | 'XB' | 'XI' | 'XII'> = ['XA', 'XB', 'XI', 'XII'];
  const targetSubjects = ['Pendidikan Agama Islam', 'Ekonomi'];

  db.exec('BEGIN');
  try {
    // 1. Preserve ALL existing questions while remapping subjects & classes
    db.prepare("UPDATE questions SET subject = 'Pendidikan Agama Islam' WHERE subject = 'Agama Islam'").run();
    db.prepare("UPDATE questions SET class_name = 'XA' WHERE class_name = 'X'").run();
    db.prepare("UPDATE questions SET class_name = 'XI' WHERE class_name = 'XI-IPS-1'").run();

    // 2. Remap tokens subject & class while avoiding UNIQUE(subject, class_name) issues
    db.prepare("UPDATE tokens SET subject = 'Pendidikan Agama Islam' WHERE subject = 'Agama Islam'").run();
    db.prepare("UPDATE tokens SET class_name = 'XA' WHERE class_name = 'X'").run();
    db.prepare("UPDATE tokens SET class_name = 'XI' WHERE class_name = 'XI-IPS-1'").run();

    // 3. Remap teacher assignments
    const teacherRows = db.prepare("SELECT id, username, subjects_json, classes_json FROM users WHERE role = 'teacher'").all() as Array<{
      id: string;
      username: string;
      subjects_json: string;
      classes_json: string;
    }>;
    for (const tr of teacherRows) {
      const uLower = String(tr.username || '').toLowerCase();
      let nextSubj: string[];
      let nextCls: string[];
      if (uLower === 'guru_pai') {
        nextSubj = ['Pendidikan Agama Islam'];
        nextCls = [...targetClasses];
      } else if (uLower === 'guru_ekonomi') {
        nextSubj = ['Ekonomi'];
        nextCls = [...targetClasses];
      } else {
        const rawSubj: string[] = JSON.parse(tr.subjects_json || '[]');
        nextSubj = Array.from(
          new Set(
            rawSubj
              .map((s) => (s === 'Agama Islam' ? 'Pendidikan Agama Islam' : s))
              .filter((s) => targetSubjects.includes(s))
          )
        );
        if (nextSubj.length === 0) nextSubj = ['Pendidikan Agama Islam'];
        nextCls = [...targetClasses];
      }
      db.prepare('UPDATE users SET subjects_json = ?, classes_json = ? WHERE id = ?').run(
        JSON.stringify(nextSubj),
        JSON.stringify(nextCls),
        tr.id
      );
    }

    // 4. Replace old sample students completely with the official 94 students
    db.exec('DELETE FROM cheat_logs');
    db.exec('DELETE FROM exam_attempts');
    db.exec("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'student')");
    db.exec("DELETE FROM users WHERE role = 'student'");

    const usedUsernames = new Set(
      (db.prepare('SELECT username FROM users').all() as Array<{ username: string }>).map((r) =>
        String(r.username).toLowerCase()
      )
    );
    const insertStu = db.prepare(
      `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'student', '[]', ?, 1, ?)`
    );

    let seqCounter = 1;
    for (const cls of targetClasses) {
      const names = [...SCHOOL_ROSTER_V2[cls]].sort((a, b) => a.localeCompare(b));
      names.forEach((fullName, idx) => {
        let uname = '';
        while (true) {
          const candidate = `murid${String(seqCounter).padStart(2, '0')}`;
          seqCounter++;
          if (!usedUsernames.has(candidate.toLowerCase())) {
            uname = candidate;
            break;
          }
        }
        usedUsernames.add(uname.toLowerCase());
        const stuId = `usr_murid_${cls.toLowerCase()}_${String(idx + 1).padStart(2, '0')}`;
        insertStu.run(stuId, uname, studentDefaultHash, fullName.trim(), JSON.stringify([cls]), ts);
      });
    }

    // 5. Enforce exact class & subject lists and clear stale tombstones
    saveClassList(targetClasses);
    saveSubjectList(targetSubjects);
    saveDeletedNamesMeta('deleted_classes', new Set());
    saveDeletedNamesMeta('deleted_subjects', new Set());
    const cleanedDeleted = getDeletedSeedIds();
    for (const oldStuId of ['usr_murid_1', 'usr_murid_2', 'usr_murid_3', 'att_sample_1', 'att_sample_2']) {
      cleanedDeleted.delete(oldStuId);
    }
    saveDeletedSeedIds(cleanedDeleted);

    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('roster_migration_v2', '1')").run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  syncDevSnapshotIfApplicable({ incrementMutation: true });
}

export function ensureClassXBCoverageMigrationV3(force = false) {
  const alreadyRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'xb_coverage_migration_v3'")
    .get() as { value: string } | undefined;
  if (!force && alreadyRow?.value === '1') {
    return;
  }

  const classes = getClassList();
  const hasXBClass =
    classes.includes('XB') ||
    Boolean(
      db
        .prepare("SELECT id FROM users WHERE role = 'student' AND classes_json LIKE '%\"XB\"%' LIMIT 1")
        .get()
    );

  if (!hasXBClass) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('xb_coverage_migration_v3', '1')").run();
    return;
  }

  let updatedCount = 0;
  const ts = nowIso();

  db.exec('BEGIN');
  try {
    const qRows = db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>;
    const questionsBySubject = new Map<string, Question[]>();
    for (const r of qRows) {
      const q = rowToQuestion(r);
      const list = questionsBySubject.get(q.subject) || [];
      list.push(q);
      questionsBySubject.set(q.subject, list);
    }

    const updateQStmt = db.prepare(
      'UPDATE questions SET class_name = ?, target_classes_json = ?, updated_at = ? WHERE id = ?'
    );
    for (const list of questionsBySubject.values()) {
      const hasXBQuestions = list.some((q) => questionMatchesClass(q, 'XB'));
      if (hasXBQuestions) continue;
      const xaQuestions = list.filter((q) => questionMatchesClass(q, 'XA'));
      for (const q of xaQuestions) {
        const nextClasses = normalizeTargetClasses([...getQuestionTargetClasses(q), 'XB'], q.className);
        updateQStmt.run(nextClasses[0] || q.className, JSON.stringify(nextClasses), ts, q.id);
        updatedCount++;
      }
    }

    const tokRows = db.prepare('SELECT * FROM tokens').all() as Array<Record<string, unknown>>;
    const tokensBySubject = new Map<string, SubjectToken[]>();
    const updateTokStmt = db.prepare(
      'UPDATE tokens SET token = ?, class_name = ?, target_classes_json = ? WHERE id = ?'
    );
    for (const r of tokRows) {
      const tk = rowToToken(r);
      const normalizedCode = tk.token.replace(/[\s\u200B-\u200D\uFEFF-]+/g, '').toUpperCase();
      if (normalizedCode && normalizedCode !== tk.token) {
        tk.token = normalizedCode;
        updateTokStmt.run(
          normalizedCode,
          tk.className,
          JSON.stringify(getTokenTargetClasses(tk)),
          tk.id
        );
        updatedCount++;
      }
      const list = tokensBySubject.get(tk.subject) || [];
      list.push(tk);
      tokensBySubject.set(tk.subject, list);
    }

    for (const list of tokensBySubject.values()) {
      const hasXBTokens = list.some((t) => tokenMatchesClass(t, 'XB'));
      if (hasXBTokens) continue;
      const xaTokens = list.filter((t) => tokenMatchesClass(t, 'XA'));
      for (const tk of xaTokens) {
        const nextClasses = normalizeTargetClasses([...getTokenTargetClasses(tk), 'XB'], tk.className);
        updateTokStmt.run(tk.token, nextClasses[0] || tk.className, JSON.stringify(nextClasses), tk.id);
        updatedCount++;
      }
    }

    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('xb_coverage_migration_v3', '1')").run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (updatedCount > 0) {
    syncDevSnapshotIfApplicable({ incrementMutation: true });
  }
}

export function ensureSequentialMuridUsernamesMigrationV4(force = false) {
  const alreadyRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'student_username_murid_seq_v4'")
    .get() as { value: string } | undefined;
  if (!force && alreadyRow?.value === '1') {
    return;
  }

  const studentRows = db
    .prepare("SELECT id, username, full_name, classes_json, created_at FROM users WHERE role = 'student'")
    .all() as Array<{
    id: string;
    username: string;
    full_name: string;
    classes_json: string;
    created_at: string;
  }>;

  if (studentRows.length === 0) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('student_username_murid_seq_v4', '1')").run();
    return;
  }

  const nonStudentRows = db
    .prepare("SELECT username FROM users WHERE role != 'student'")
    .all() as Array<{ username: string }>;
  const reservedNonStudent = new Set(nonStudentRows.map((r) => String(r.username || '').toLowerCase()));

  const parsedStudents = studentRows.map((row) => {
    let firstClass = '';
    try {
      const cls = JSON.parse(row.classes_json || '[]');
      if (Array.isArray(cls) && cls.length > 0) firstClass = String(cls[0] || '');
    } catch {
      firstClass = '';
    }
    return {
      id: String(row.id),
      oldUsername: String(row.username || ''),
      fullName: String(row.full_name || ''),
      firstClass,
      createdAt: String(row.created_at || ''),
    };
  });

  parsedStudents.sort((a, b) => {
    const cmpClass = a.firstClass.localeCompare(b.firstClass);
    if (cmpClass !== 0) return cmpClass;
    const cmpName = a.fullName.localeCompare(b.fullName);
    if (cmpName !== 0) return cmpName;
    const cmpCreated = a.createdAt.localeCompare(b.createdAt);
    if (cmpCreated !== 0) return cmpCreated;
    return a.id.localeCompare(b.id);
  });

  let seq = 1;
  const assignments: Array<{ id: string; oldUsername: string; newUsername: string }> = [];
  for (const stu of parsedStudents) {
    let candidate = '';
    while (true) {
      candidate = `murid${String(seq).padStart(2, '0')}`;
      seq++;
      if (!reservedNonStudent.has(candidate.toLowerCase())) break;
    }
    assignments.push({
      id: stu.id,
      oldUsername: stu.oldUsername,
      newUsername: candidate,
    });
  }

  const changedAssignments = assignments.filter((a) => a.oldUsername !== a.newUsername);

  db.exec('BEGIN');
  try {
    if (changedAssignments.length > 0) {
      const tmpStmt = db.prepare('UPDATE users SET username = ? WHERE id = ?');
      for (const a of changedAssignments) {
        tmpStmt.run(`__tmp_murid_v4_${a.id}`, a.id);
      }
      const finalUserStmt = db.prepare('UPDATE users SET username = ? WHERE id = ?');
      const updateAttemptStmt = db.prepare('UPDATE exam_attempts SET student_username = ? WHERE student_id = ?');
      const updateRemedialStmt = db.prepare('UPDATE remedial_requests SET student_username = ? WHERE student_id = ?');
      for (const a of changedAssignments) {
        finalUserStmt.run(a.newUsername, a.id);
        updateAttemptStmt.run(a.newUsername, a.id);
        updateRemedialStmt.run(a.newUsername, a.id);
      }
    } else {
      // Ensure denormalized student_username matches users.username
      const updateAttemptStmt = db.prepare('UPDATE exam_attempts SET student_username = ? WHERE student_id = ?');
      const updateRemedialStmt = db.prepare('UPDATE remedial_requests SET student_username = ? WHERE student_id = ?');
      for (const a of assignments) {
        updateAttemptStmt.run(a.newUsername, a.id);
        updateRemedialStmt.run(a.newUsername, a.id);
      }
    }

    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('student_username_murid_seq_v4', '1')").run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (changedAssignments.length > 0) {
    syncDevSnapshotIfApplicable({ incrementMutation: true });
  }
}

export function getClassList(): string[] {
  const row = db
    .prepare("SELECT value FROM system_meta WHERE key = 'class_list'")
    .get() as { value: string } | undefined;
  if (row) {
    try {
      const arr = JSON.parse(row.value);
      if (Array.isArray(arr)) {
        return Array.from(new Set(arr.map((x) => String(x).trim()).filter(Boolean)));
      }
    } catch {
      // fall through to re-init
    }
  }

  const initialSet = new Set<string>(DEFAULT_CLASSES);
  const uRows = db.prepare('SELECT classes_json FROM users').all() as Array<{ classes_json: string }>;
  for (const u of uRows) {
    try {
      const clsArr = JSON.parse(u.classes_json || '[]');
      if (Array.isArray(clsArr)) {
        clsArr.forEach((c) => {
          const t = String(c).trim();
          if (t) initialSet.add(t);
        });
      }
    } catch {
      // ignore
    }
  }
  const qCls = db.prepare('SELECT DISTINCT class_name FROM questions').all() as Array<{ class_name: string }>;
  for (const r of qCls) {
    const t = String(r.class_name || '').trim();
    if (t) initialSet.add(t);
  }
  const tCls = db.prepare('SELECT DISTINCT class_name FROM tokens').all() as Array<{ class_name: string }>;
  for (const r of tCls) {
    const t = String(r.class_name || '').trim();
    if (t) initialSet.add(t);
  }

  const list = Array.from(initialSet);
  saveClassList(list);
  return list;
}

export function saveClassList(classes: string[]): string[] {
  const clean = Array.from(new Set(classes.map((c) => String(c).trim()).filter(Boolean)));
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('class_list', ?)").run(
    JSON.stringify(clean)
  );
  return clean;
}

export function addClassGlobally(name: string, actor?: UserAccount): string[] {
  const cleanName = name.trim();
  if (!cleanName) throw new Error('Nama kelas tidak boleh kosong.');
  const list = getClassList();
  if (!list.includes(cleanName)) {
    list.push(cleanName);
    saveClassList(list);
  }
  const delCls = getDeletedNamesMeta('deleted_classes');
  if (delCls.delete(cleanName)) {
    saveDeletedNamesMeta('deleted_classes', delCls);
  }
  if (actor && actor.role === 'teacher') {
    const uRow = db.prepare('SELECT classes_json FROM users WHERE id = ?').get(actor.id) as
      | { classes_json: string }
      | undefined;
    if (uRow) {
      const existing: string[] = JSON.parse(uRow.classes_json || '[]');
      if (!existing.includes(cleanName)) {
        const next = [...existing, cleanName];
        db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), actor.id);
      }
    }
  }
  return getClassList();
}

export function renameClassGlobally(oldName: string, newName: string): {
  classes: string[];
  updatedUsers: number;
  updatedQuestions: number;
  updatedTokens: number;
} {
  const oldTrim = oldName.trim();
  const newTrim = newName.trim();
  if (!oldTrim || !newTrim) throw new Error('Nama kelas lama dan baru wajib diisi.');
  if (oldTrim === newTrim) {
    return { classes: getClassList(), updatedUsers: 0, updatedQuestions: 0, updatedTokens: 0 };
  }

  let updatedUsers = 0;
  let updatedQuestions = 0;
  let updatedTokens = 0;

  db.exec('BEGIN');
  try {
    const current = getClassList();
    const replaced = current.map((c) => (c === oldTrim ? newTrim : c));
    if (!replaced.includes(newTrim)) replaced.push(newTrim);
    saveClassList(replaced);

    const uRows = db.prepare('SELECT id, classes_json FROM users').all() as Array<{
      id: string;
      classes_json: string;
    }>;
    for (const u of uRows) {
      const arr: string[] = JSON.parse(u.classes_json || '[]');
      if (arr.includes(oldTrim)) {
        const next = Array.from(new Set(arr.map((c) => (c === oldTrim ? newTrim : c))));
        db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
        updatedUsers++;
      }
    }

    const qRowsAll = db
      .prepare('SELECT id, class_name, target_classes_json FROM questions')
      .all() as Array<{ id: string; class_name: string; target_classes_json: string }>;
    for (const qRow of qRowsAll) {
      const clsList = normalizeTargetClasses(qRow.target_classes_json, qRow.class_name);
      if (qRow.class_name === oldTrim || clsList.includes(oldTrim)) {
        const nextList = Array.from(new Set(clsList.map((c) => (c === oldTrim ? newTrim : c))));
        db.prepare('UPDATE questions SET class_name = ?, target_classes_json = ? WHERE id = ?').run(
          nextList[0] || newTrim,
          JSON.stringify(nextList),
          qRow.id
        );
        updatedQuestions++;
      }
    }

    const allTokens = db
      .prepare('SELECT id, subject, class_name, target_classes_json FROM tokens')
      .all() as Array<{ id: string; subject: string; class_name: string; target_classes_json: string }>;
    for (const tok of allTokens) {
      const clsList = normalizeTargetClasses(tok.target_classes_json, tok.class_name);
      if (tok.class_name === oldTrim || clsList.includes(oldTrim)) {
        const nextList = Array.from(new Set(clsList.map((c) => (c === oldTrim ? newTrim : c))));
        const nextPrimary = nextList[0] || newTrim;
        db.prepare('UPDATE tokens SET class_name = ?, target_classes_json = ? WHERE id = ?').run(
          nextPrimary,
          JSON.stringify(nextList),
          tok.id
        );
        updatedTokens++;
      }
    }

    db.prepare('UPDATE exam_attempts SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);
    db.prepare('UPDATE cheat_logs SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);
    db.prepare('UPDATE remedial_requests SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    classes: getClassList(),
    updatedUsers,
    updatedQuestions,
    updatedTokens,
  };
}

export function deleteClassGlobally(name: string): {
  classes: string[];
  deletedTokenIds: string[];
  deletedQuestionIds: string[];
} {
  const cleanName = name.trim();
  if (!cleanName) throw new Error('Nama kelas wajib diisi.');

  const deletedTokenIds: string[] = [];
  const deletedQuestionIds: string[] = [];

  db.exec('BEGIN');
  try {
    const current = getClassList();
    saveClassList(current.filter((c) => c !== cleanName));

    const uRows = db.prepare('SELECT id, classes_json FROM users').all() as Array<{
      id: string;
      classes_json: string;
    }>;
    for (const u of uRows) {
      const arr: string[] = JSON.parse(u.classes_json || '[]');
      if (arr.includes(cleanName)) {
        const next = arr.filter((c) => c !== cleanName);
        db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
      }
    }

    const tokRows = db
      .prepare('SELECT id, class_name, target_classes_json FROM tokens')
      .all() as Array<{ id: string; class_name: string; target_classes_json: string }>;
    for (const r of tokRows) {
      const clsList = normalizeTargetClasses(r.target_classes_json, r.class_name);
      if (r.class_name === cleanName || clsList.includes(cleanName)) {
        const remaining = clsList.filter((c) => c !== cleanName);
        if (remaining.length === 0) {
          deletedTokenIds.push(r.id);
          db.prepare('DELETE FROM tokens WHERE id = ?').run(r.id);
        } else {
          db.prepare('UPDATE tokens SET class_name = ?, target_classes_json = ? WHERE id = ?').run(
            remaining[0],
            JSON.stringify(remaining),
            r.id
          );
        }
      }
    }

    const qRows = db
      .prepare('SELECT id, class_name, target_classes_json FROM questions')
      .all() as Array<{ id: string; class_name: string; target_classes_json: string }>;
    for (const r of qRows) {
      const clsList = normalizeTargetClasses(r.target_classes_json, r.class_name);
      if (r.class_name === cleanName || clsList.includes(cleanName)) {
        const remaining = clsList.filter((c) => c !== cleanName);
        if (remaining.length === 0) {
          deletedQuestionIds.push(r.id);
          db.prepare('DELETE FROM questions WHERE id = ?').run(r.id);
        } else {
          db.prepare('UPDATE questions SET class_name = ?, target_classes_json = ? WHERE id = ?').run(
            remaining[0],
            JSON.stringify(remaining),
            r.id
          );
        }
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const delCls = getDeletedNamesMeta('deleted_classes');
  delCls.add(cleanName);
  saveDeletedNamesMeta('deleted_classes', delCls);

  if (deletedTokenIds.length > 0 || deletedQuestionIds.length > 0) {
    const deleted = getDeletedSeedIds();
    deletedTokenIds.forEach((id) => deleted.add(id));
    deletedQuestionIds.forEach((id) => deleted.add(id));
    saveDeletedSeedIds(deleted);
  }

  return {
    classes: getClassList(),
    deletedTokenIds,
    deletedQuestionIds,
  };
}

export function getSubjectList(): string[] {
  const row = db
    .prepare("SELECT value FROM system_meta WHERE key = 'subject_list'")
    .get() as { value: string } | undefined;
  if (row) {
    try {
      const arr = JSON.parse(row.value);
      if (Array.isArray(arr)) {
        return Array.from(new Set(arr.map((x) => String(x).trim()).filter(Boolean)));
      }
    } catch {
      // fall through to re-init
    }
  }

  const initialSet = new Set<string>(DEFAULT_SUBJECTS);
  const uRows = db.prepare('SELECT subjects_json FROM users').all() as Array<{ subjects_json: string }>;
  for (const u of uRows) {
    try {
      const subjArr = JSON.parse(u.subjects_json || '[]');
      if (Array.isArray(subjArr)) {
        subjArr.forEach((s) => {
          const t = String(s).trim();
          if (t) initialSet.add(t);
        });
      }
    } catch {
      // ignore
    }
  }
  const qSubj = db.prepare('SELECT DISTINCT subject FROM questions').all() as Array<{ subject: string }>;
  for (const r of qSubj) {
    const t = String(r.subject || '').trim();
    if (t) initialSet.add(t);
  }
  const tSubj = db.prepare('SELECT DISTINCT subject FROM tokens').all() as Array<{ subject: string }>;
  for (const r of tSubj) {
    const t = String(r.subject || '').trim();
    if (t) initialSet.add(t);
  }

  const list = Array.from(initialSet);
  saveSubjectList(list);
  return list;
}

export function saveSubjectList(subjects: string[]): string[] {
  const clean = Array.from(new Set(subjects.map((s) => String(s).trim()).filter(Boolean)));
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('subject_list', ?)").run(
    JSON.stringify(clean)
  );
  return clean;
}

export function addSubjectGlobally(name: string, actor?: UserAccount): string[] {
  const cleanName = name.trim();
  if (!cleanName) throw new Error('Nama mata pelajaran tidak boleh kosong.');
  const list = getSubjectList();
  if (!list.includes(cleanName)) {
    list.push(cleanName);
    saveSubjectList(list);
  }
  const delSubj = getDeletedNamesMeta('deleted_subjects');
  if (delSubj.delete(cleanName)) {
    saveDeletedNamesMeta('deleted_subjects', delSubj);
  }
  if (actor && actor.role === 'teacher') {
    const uRow = db.prepare('SELECT subjects_json FROM users WHERE id = ?').get(actor.id) as
      | { subjects_json: string }
      | undefined;
    if (uRow) {
      const existing: string[] = JSON.parse(uRow.subjects_json || '[]');
      if (!existing.includes(cleanName)) {
        const next = [...existing, cleanName];
        db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), actor.id);
      }
    }
  }
  return getSubjectList();
}

export function renameSubjectGlobally(oldName: string, newName: string): {
  subjects: string[];
  updatedUsers: number;
  updatedQuestions: number;
  updatedTokens: number;
} {
  const oldTrim = oldName.trim();
  const newTrim = newName.trim();
  if (!oldTrim || !newTrim) throw new Error('Nama mata pelajaran lama dan baru wajib diisi.');
  if (oldTrim === newTrim) {
    return { subjects: getSubjectList(), updatedUsers: 0, updatedQuestions: 0, updatedTokens: 0 };
  }

  let updatedUsers = 0;
  let updatedQuestions = 0;
  let updatedTokens = 0;

  db.exec('BEGIN');
  try {
    const current = getSubjectList();
    const replaced = current.map((s) => (s === oldTrim ? newTrim : s));
    if (!replaced.includes(newTrim)) replaced.push(newTrim);
    saveSubjectList(replaced);

    const uRows = db.prepare('SELECT id, subjects_json FROM users').all() as Array<{
      id: string;
      subjects_json: string;
    }>;
    for (const u of uRows) {
      const arr: string[] = JSON.parse(u.subjects_json || '[]');
      if (arr.includes(oldTrim)) {
        const next = Array.from(new Set(arr.map((s) => (s === oldTrim ? newTrim : s))));
        db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
        updatedUsers++;
      }
    }

    const qRes = db.prepare('UPDATE questions SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
    updatedQuestions = Number(qRes.changes || 0);

    const oldTokens = db
      .prepare('SELECT id, class_name, semester, academic_year FROM tokens WHERE subject = ?')
      .all(oldTrim) as Array<{ id: string; class_name: string; semester: string; academic_year: string }>;
    for (const tok of oldTokens) {
      const conflict = db
        .prepare(
          'SELECT id FROM tokens WHERE subject = ? AND class_name = ? AND semester = ? AND academic_year = ? AND id != ?'
        )
        .get(newTrim, tok.class_name, tok.semester || DEFAULT_SEMESTER, tok.academic_year || DEFAULT_ACADEMIC_YEAR, tok.id) as
        | { id: string }
        | undefined;
      if (conflict) {
        db.prepare('DELETE FROM tokens WHERE id = ?').run(tok.id);
      } else {
        db.prepare('UPDATE tokens SET subject = ? WHERE id = ?').run(newTrim, tok.id);
      }
      updatedTokens++;
    }

    db.prepare('UPDATE exam_attempts SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
    db.prepare('UPDATE cheat_logs SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
    db.prepare('UPDATE remedial_requests SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    subjects: getSubjectList(),
    updatedUsers,
    updatedQuestions,
    updatedTokens,
  };
}

export function deleteSubjectGlobally(name: string): {
  subjects: string[];
  deletedTokenIds: string[];
  deletedQuestionIds: string[];
} {
  const cleanName = name.trim();
  if (!cleanName) throw new Error('Nama mata pelajaran wajib diisi.');

  const deletedTokenIds: string[] = [];
  const deletedQuestionIds: string[] = [];

  db.exec('BEGIN');
  try {
    const current = getSubjectList();
    saveSubjectList(current.filter((s) => s !== cleanName));

    const uRows = db.prepare('SELECT id, subjects_json FROM users').all() as Array<{
      id: string;
      subjects_json: string;
    }>;
    for (const u of uRows) {
      const arr: string[] = JSON.parse(u.subjects_json || '[]');
      if (arr.includes(cleanName)) {
        const next = arr.filter((s) => s !== cleanName);
        db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
      }
    }

    const tokRows = db.prepare('SELECT id FROM tokens WHERE subject = ?').all(cleanName) as Array<{ id: string }>;
    for (const r of tokRows) deletedTokenIds.push(r.id);
    db.prepare('DELETE FROM tokens WHERE subject = ?').run(cleanName);

    const qRows = db.prepare('SELECT id FROM questions WHERE subject = ?').all(cleanName) as Array<{ id: string }>;
    for (const r of qRows) deletedQuestionIds.push(r.id);
    db.prepare('DELETE FROM questions WHERE subject = ?').run(cleanName);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const delSubj = getDeletedNamesMeta('deleted_subjects');
  delSubj.add(cleanName);
  saveDeletedNamesMeta('deleted_subjects', delSubj);

  if (deletedTokenIds.length > 0 || deletedQuestionIds.length > 0) {
    const deleted = getDeletedSeedIds();
    deletedTokenIds.forEach((id) => deleted.add(id));
    deletedQuestionIds.forEach((id) => deleted.add(id));
    saveDeletedSeedIds(deleted);
  }

  return {
    subjects: getSubjectList(),
    deletedTokenIds,
    deletedQuestionIds,
  };
}

export function getLocalRemoteSyncRev(): number {
  const row = db
    .prepare("SELECT value FROM system_meta WHERE key = 'remote_sync_rev'")
    .get() as { value: string } | undefined;
  const n = Number(row?.value || 0);
  return Number.isFinite(n) ? n : 0;
}

let cachedSessionSigningSecret: string | null = null;

export function setCachedSessionSigningSecret(secret: string) {
  const clean = secret.trim();
  if (clean.length < 32) return;
  cachedSessionSigningSecret = clean;
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('session_signing_secret', ?)").run(
    clean
  );
}

export function getSessionSigningSecret(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;

  if (cachedSessionSigningSecret && cachedSessionSigningSecret.length >= 32) {
    return cachedSessionSigningSecret;
  }

  const row = db
    .prepare("SELECT value FROM system_meta WHERE key = 'session_signing_secret'")
    .get() as { value: string } | undefined;
  if (row?.value && row.value.trim().length >= 32) {
    cachedSessionSigningSecret = row.value.trim();
    return cachedSessionSigningSecret;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  cachedSessionSigningSecret = generated;
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('session_signing_secret', ?)").run(
    generated
  );
  return generated;
}

export function getAssessmentSettings(): AssessmentSettings {
  const semRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'active_semester'")
    .get() as { value: string } | undefined;
  const yearRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'active_academic_year'")
    .get() as { value: string } | undefined;
  const yearsRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'academic_years'")
    .get() as { value: string } | undefined;

  const activeSemester = normalizeSemester(semRow?.value || DEFAULT_SEMESTER);
  const activeAcademicYear = String(yearRow?.value || '').trim() || DEFAULT_ACADEMIC_YEAR;

  let parsedYears: string[] = [];
  if (yearsRow?.value) {
    try {
      const arr = JSON.parse(yearsRow.value);
      if (Array.isArray(arr)) {
        parsedYears = arr.map((x) => String(x || '').trim()).filter(Boolean);
      }
    } catch {
      parsedYears = [];
    }
  }
  const academicYears = Array.from(
    new Set([...DEFAULT_ACADEMIC_YEARS, ...parsedYears, activeAcademicYear])
  ).sort((a, b) => a.localeCompare(b));

  return {
    activeSemester,
    activeAcademicYear,
    academicYears,
  };
}

export function saveAssessmentSettings(next: Partial<AssessmentSettings>): AssessmentSettings {
  const current = getAssessmentSettings();
  const activeSemester =
    next.activeSemester !== undefined
      ? normalizeSemester(next.activeSemester)
      : current.activeSemester;
  const activeAcademicYear =
    typeof next.activeAcademicYear === 'string' && next.activeAcademicYear.trim()
      ? next.activeAcademicYear.trim()
      : current.activeAcademicYear;

  const incomingYears = Array.isArray(next.academicYears)
    ? next.academicYears.map((y) => String(y || '').trim()).filter(Boolean)
    : current.academicYears;
  const academicYears = Array.from(
    new Set([...DEFAULT_ACADEMIC_YEARS, ...incomingYears, activeAcademicYear])
  ).sort((a, b) => a.localeCompare(b));

  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('active_semester', ?)").run(
    activeSemester
  );
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('active_academic_year', ?)").run(
    activeAcademicYear
  );
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('academic_years', ?)").run(
    JSON.stringify(academicYears)
  );

  return {
    activeSemester,
    activeAcademicYear,
    academicYears,
  };
}

export function getDbInstanceMeta(): DbInstanceMeta {
  const instRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'db_instance_id'")
    .get() as { value: string } | undefined;
  const mutRow = db
    .prepare("SELECT value FROM system_meta WHERE key = 'runtime_mutations'")
    .get() as { value: string } | undefined;
  return {
    dbInstanceId: instRow?.value || 'unknown',
    runtimeMutations: Number(mutRow?.value || 0),
    isServerless: IS_SERVERLESS,
    hasSessionSecret: Boolean((process.env.SESSION_SECRET || '').trim()) || hasRemotePersistentStore(),
    hasPersistentStorage: !IS_SERVERLESS || hasRemotePersistentStore(),
    remoteSyncRev: getLocalRemoteSyncRev(),
  };
}

export function getDeletedSeedIds(): Set<string> {
  const row = db
    .prepare("SELECT value FROM system_meta WHERE key = 'deleted_seed_ids'")
    .get() as { value: string } | undefined;
  if (!row) return new Set();
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function saveDeletedSeedIds(ids: Set<string>) {
  db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('deleted_seed_ids', ?)").run(
    JSON.stringify(Array.from(ids))
  );
}

function getDeletedNamesMeta(key: 'deleted_classes' | 'deleted_subjects'): Set<string> {
  const row = db.prepare('SELECT value FROM system_meta WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return new Set();
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? new Set(arr.map((x) => String(x).trim()).filter(Boolean)) : new Set();
  } catch {
    return new Set();
  }
}

function saveDeletedNamesMeta(key: 'deleted_classes' | 'deleted_subjects', values: Set<string>) {
  db.prepare('INSERT OR REPLACE INTO system_meta (key, value) VALUES (?, ?)').run(
    key,
    JSON.stringify(Array.from(values))
  );
}

export function buildPortableSnapshot(scope?: {
  role: 'admin' | 'teacher';
  subjects?: string[];
  classes?: string[];
}): PortableDatabaseSnapshot {
  const meta = getDbInstanceMeta();
  const isTeacher = scope?.role === 'teacher';
  const allowedSubj = new Set(scope?.subjects || []);
  const allowedCls = new Set(scope?.classes || []);

  const userRows = isTeacher
    ? (db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY created_at ASC").all() as Array<
        Record<string, unknown>
      >)
    : (db.prepare("SELECT * FROM users WHERE role != 'admin' ORDER BY role ASC, created_at ASC").all() as Array<
        Record<string, unknown>
      >);
  const users = userRows.map(rowToUser);

  const tokenRows = db.prepare('SELECT * FROM tokens ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
  let tokens: SubjectToken[] = tokenRows.map((r) => rowToToken(r));
  if (isTeacher) {
    const allowedArr = Array.from(allowedCls);
    tokens = tokens.filter((t) => allowedSubj.has(t.subject) && tokenMatchesAnyClass(t, allowedArr));
  }

  const qRows = db.prepare('SELECT * FROM questions ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
  let questions = qRows.map(rowToQuestion);
  if (isTeacher) {
    const allowedArr = Array.from(allowedCls);
    questions = questions.filter((q) => allowedSubj.has(q.subject) && questionMatchesAnyClass(q, allowedArr));
  }

  const attRows = db.prepare('SELECT * FROM exam_attempts ORDER BY started_at ASC').all() as Array<
    Record<string, unknown>
  >;
  let examAttempts = attRows.map(rowToAttempt);
  if (isTeacher) {
    examAttempts = examAttempts.filter((a) => allowedSubj.has(a.subject) && allowedCls.has(a.className));
  }

  const cheatRows = db.prepare('SELECT * FROM cheat_logs ORDER BY created_at ASC').all() as Array<
    Record<string, unknown>
  >;
  let cheatLogs: CheatLogEntry[] = cheatRows.map((r) => ({
    id: String(r.id),
    attemptId: String(r.attempt_id),
    studentId: String(r.student_id),
    studentName: String(r.student_name),
    className: String(r.class_name),
    subject: String(r.subject),
    eventType: String(r.event_type) as CheatLogEntry['eventType'],
    detail: String(r.detail),
    questionNumber: Number(r.question_number || 1),
    deviceType: String(r.device_type || 'Desktop'),
    createdAt: String(r.created_at),
  }));
  if (isTeacher) {
    cheatLogs = cheatLogs.filter((c) => allowedSubj.has(c.subject) && allowedCls.has(c.className));
  }

  const reqRows = db.prepare('SELECT * FROM remedial_requests ORDER BY requested_at ASC').all() as Array<
    Record<string, unknown>
  >;
  let remedialRequests = reqRows.map(rowToRemedialRequest);
  if (isTeacher) {
    remedialRequests = remedialRequests.filter(
      (r) => allowedSubj.has(r.subject) && allowedCls.has(r.className)
    );
  }

  return {
    formatVersion: 1,
    exportedAt: nowIso(),
    dbInstanceId: meta.dbInstanceId,
    runtimeMutations: meta.runtimeMutations,
    classes: getClassList(),
    subjects: getSubjectList(),
    settings: getAssessmentSettings(),
    users,
    tokens,
    questions,
    examAttempts,
    cheatLogs,
    remedialRequests,
    deletedIds: isTeacher ? [] : Array.from(getDeletedSeedIds()),
  };
}

export function mergeSnapshotIntoDb(
  snapshot: Partial<PortableDatabaseSnapshot>,
  options?: {
    scope?: { role: 'admin' | 'teacher'; subjects: string[]; classes: string[] };
    respectLocalDeletes?: boolean;
    allowOverwrite?: boolean;
    fallbackTeacherId?: string;
  }
): {
  usersAdded: number;
  tokensAdded: number;
  questionsAdded: number;
  attemptsAdded: number;
  cheatLogsAdded: number;
} {
  const respectLocalDeletes = options?.respectLocalDeletes !== false;
  const allowOverwrite = options?.allowOverwrite === true;
  const deletedSet = respectLocalDeletes ? getDeletedSeedIds() : new Set<string>();
  if (respectLocalDeletes && Array.isArray(snapshot.deletedIds)) {
    for (const delId of snapshot.deletedIds) {
      if (delId) deletedSet.add(String(delId));
    }
  }
  const isTeacher = options?.scope?.role === 'teacher';
  const allowedSubj = new Set(options?.scope?.subjects || []);
  const allowedCls = new Set(options?.scope?.classes || []);
  const fallbackTeacherId = options?.fallbackTeacherId || 'usr_admin_1';

  let usersAdded = 0;
  let tokensAdded = 0;
  let questionsAdded = 0;
  let attemptsAdded = 0;
  let cheatLogsAdded = 0;

  const teacherDefaultHash = hashPassword('Guru123');
  const studentDefaultHash = hashPassword('Murid123');

  db.exec('BEGIN');
  try {
    if (Array.isArray(snapshot.classes) && snapshot.classes.length > 0) {
      const existingClassRow = db
        .prepare("SELECT value FROM system_meta WHERE key = 'class_list'")
        .get() as { value: string } | undefined;
      if (!existingClassRow) {
        saveClassList(snapshot.classes);
      } else if (!respectLocalDeletes) {
        const mergedCls = Array.from(new Set([...getClassList(), ...snapshot.classes.map(String)]));
        saveClassList(mergedCls);
      }
    }

    if (Array.isArray(snapshot.subjects) && snapshot.subjects.length > 0) {
      const existingSubjRow = db
        .prepare("SELECT value FROM system_meta WHERE key = 'subject_list'")
        .get() as { value: string } | undefined;
      if (!existingSubjRow) {
        saveSubjectList(snapshot.subjects);
      } else if (!respectLocalDeletes) {
        const mergedSubj = Array.from(new Set([...getSubjectList(), ...snapshot.subjects.map(String)]));
        saveSubjectList(mergedSubj);
      }
    }

    if (snapshot.settings && typeof snapshot.settings === 'object') {
      const hasSem = db.prepare("SELECT value FROM system_meta WHERE key = 'active_semester'").get();
      if (!hasSem || allowOverwrite) {
        saveAssessmentSettings(snapshot.settings);
      }
    }

    const rawUsers = Array.isArray(snapshot.users) ? snapshot.users : [];
    for (const u of rawUsers) {
      if (!u || !u.id || !u.username || !u.fullName) continue;
      if (u.role !== 'teacher' && u.role !== 'student') continue;
      if (isTeacher && u.role !== 'student') continue;
      if (deletedSet.has(String(u.id))) continue;

      const existing = db.prepare('SELECT id FROM users WHERE id = ? OR lower(username) = lower(?)').get(
        String(u.id),
        String(u.username)
      ) as { id: string } | undefined;

      if (!existing) {
        db.prepare(
          `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(u.id),
          String(u.username),
          u.role === 'teacher' ? teacherDefaultHash : studentDefaultHash,
          String(u.fullName),
          u.role,
          JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []),
          JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []),
          u.isActive === false ? 0 : 1,
          String(u.createdAt || nowIso())
        );
        usersAdded++;
      } else if (allowOverwrite && existing.id === String(u.id)) {
        db.prepare(
          `UPDATE users SET full_name = ?, subjects_json = ?, classes_json = ?, is_active = ? WHERE id = ? AND role != 'admin'`
        ).run(
          String(u.fullName),
          JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []),
          JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []),
          u.isActive === false ? 0 : 1,
          String(u.id)
        );
      }
    }

    const resolveTeacherId = (candidate: string): string => {
      const row = db.prepare('SELECT id FROM users WHERE id = ?').get(candidate) as { id: string } | undefined;
      if (row) return row.id;
      const fb = db.prepare('SELECT id FROM users WHERE id = ?').get(fallbackTeacherId) as { id: string } | undefined;
      if (fb) return fb.id;
      const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as { id: string };
      return admin.id;
    };

    const rawTokens = Array.isArray(snapshot.tokens) ? snapshot.tokens : [];
    for (const t of rawTokens) {
      if (!t || !t.id || !t.token || !t.subject || !t.className) continue;
      if (deletedSet.has(String(t.id))) continue;
      const tClasses = normalizeTargetClasses(t.targetClasses, String(t.className));
      if (isTeacher && (!allowedSubj.has(String(t.subject)) || !tClasses.some((c) => allowedCls.has(c)))) continue;
      const tSem = normalizeSemester(t.semester);
      const tAy = String(t.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;

      const existing = db.prepare('SELECT id FROM tokens WHERE id = ? OR token = ?').get(
        String(t.id),
        String(t.token)
      ) as { id: string } | undefined;

      if (!existing) {
        db.prepare(
          `INSERT INTO tokens (id, token, teacher_id, subject, class_name, target_classes_json, semester, academic_year, is_active, duration_minutes, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(t.id),
          String(t.token),
          resolveTeacherId(String(t.teacherId || fallbackTeacherId)),
          String(t.subject),
          tClasses[0] || String(t.className),
          JSON.stringify(tClasses),
          tSem,
          tAy,
          t.isActive === false ? 0 : 1,
          Math.max(1, Number(t.durationMinutes || 60)),
          String(t.expiresAt || computeTokenExpiresAt()),
          String(t.createdAt || nowIso())
        );
        tokensAdded++;
      } else if (allowOverwrite && existing.id === String(t.id)) {
        db.prepare(
          'UPDATE tokens SET class_name = ?, target_classes_json = ?, semester = ?, academic_year = ?, is_active = ?, duration_minutes = ?, expires_at = ? WHERE id = ?'
        ).run(
          tClasses[0] || String(t.className),
          JSON.stringify(tClasses),
          tSem,
          tAy,
          t.isActive === false ? 0 : 1,
          Math.max(1, Number(t.durationMinutes || 60)),
          String(t.expiresAt || computeTokenExpiresAt()),
          String(t.id)
        );
      }
    }

    const rawQuestions = Array.isArray(snapshot.questions) ? snapshot.questions : [];
    for (const q of rawQuestions) {
      if (!q || !q.id || !q.subject || !q.className || !q.promptHtml) continue;
      if (deletedSet.has(String(q.id))) continue;
      const qClasses = normalizeTargetClasses(q.targetClasses, String(q.className));
      if (isTeacher && (!allowedSubj.has(String(q.subject)) || !qClasses.some((c) => allowedCls.has(c)))) continue;
      const qSem = normalizeSemester(q.semester);
      const qAy = String(q.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;

      const existing = db.prepare('SELECT id FROM questions WHERE id = ?').get(String(q.id)) as { id: string } | undefined;
      if (!existing) {
        db.prepare(
          `INSERT INTO questions (
            id, teacher_id, subject, class_name, target_classes_json, semester, academic_year, type, prompt_html, chart_config_json,
            options_json, correct_keys_json, bs_statements_json, matching_statements_json,
            short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(q.id),
          resolveTeacherId(String(q.teacherId || fallbackTeacherId)),
          String(q.subject),
          qClasses[0] || String(q.className),
          JSON.stringify(qClasses),
          qSem,
          qAy,
          String(q.type || 'PG'),
          String(q.promptHtml),
          q.chartConfig ? JSON.stringify(q.chartConfig) : null,
          JSON.stringify(Array.isArray(q.options) ? q.options : []),
          JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []),
          JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []),
          JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []),
          String(q.shortAnswerKey || ''),
          String(q.essayKeywords || ''),
          Number(q.durationSeconds || 180),
          q.source === 'word' ? 'word' : 'manual',
          String(q.createdAt || nowIso()),
          String(q.updatedAt || nowIso())
        );
        questionsAdded++;
      } else if (allowOverwrite) {
        db.prepare(
          `UPDATE questions SET
            subject = ?, class_name = ?, target_classes_json = ?, semester = ?, academic_year = ?, type = ?, prompt_html = ?, chart_config_json = ?,
            options_json = ?, correct_keys_json = ?, bs_statements_json = ?, matching_statements_json = ?,
            short_answer_key = ?, essay_keywords = ?, duration_seconds = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          String(q.subject),
          qClasses[0] || String(q.className),
          JSON.stringify(qClasses),
          qSem,
          qAy,
          String(q.type || 'PG'),
          String(q.promptHtml),
          q.chartConfig ? JSON.stringify(q.chartConfig) : null,
          JSON.stringify(Array.isArray(q.options) ? q.options : []),
          JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []),
          JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []),
          JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []),
          String(q.shortAnswerKey || ''),
          String(q.essayKeywords || ''),
          Number(q.durationSeconds || 180),
          String(q.updatedAt || nowIso()),
          String(q.id)
        );
      }
    }

    const rawAttempts = Array.isArray(snapshot.examAttempts) ? snapshot.examAttempts : [];
    for (const a of rawAttempts) {
      if (!a || !a.id || !a.studentId || !a.subject || !a.className) continue;
      if (deletedSet.has(String(a.id))) continue;
      if (isTeacher && (!allowedSubj.has(String(a.subject)) || !allowedCls.has(String(a.className)))) continue;

      const studentExists = db.prepare('SELECT id FROM users WHERE id = ?').get(String(a.studentId)) as
        | { id: string }
        | undefined;
      if (!studentExists) continue;

      const existing = db.prepare('SELECT id FROM exam_attempts WHERE id = ?').get(String(a.id)) as
        | { id: string }
        | undefined;
      if (!existing) {
        const aSem = normalizeSemester(a.semester);
        const aAy = String(a.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
        db.prepare(
          `INSERT INTO exam_attempts (
            id, student_id, student_username, student_name, class_name, absent_number,
            token_id, token_code, teacher_id, subject, semester, academic_year, attempt_number, attempt_label,
            status, question_order_json, option_orders_json, current_question_index,
            question_timers_json, test_duration_seconds, remaining_seconds, answers_json, cheat_count, score, device_type,
            started_at, finished_at, last_heartbeat_at, completion_reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(a.id),
          String(a.studentId),
          String(a.studentUsername || ''),
          String(a.studentName || ''),
          String(a.className),
          String(a.absentNumber || ''),
          String(a.tokenId || ''),
          String(a.tokenCode || ''),
          resolveTeacherId(String(a.teacherId || fallbackTeacherId)),
          String(a.subject),
          aSem,
          aAy,
          Number(a.attemptNumber || 1),
          String(a.attemptLabel || 'Nilai Murni'),
          String(a.status || 'completed'),
          JSON.stringify(Array.isArray(a.questionOrder) ? a.questionOrder : []),
          JSON.stringify(a.optionOrders && typeof a.optionOrders === 'object' ? a.optionOrders : {}),
          Number(a.currentQuestionIndex || 0),
          JSON.stringify(a.questionTimers && typeof a.questionTimers === 'object' ? a.questionTimers : {}),
          Math.max(60, Number(a.testDurationSeconds || 3600)),
          Math.max(0, Number(a.remainingSeconds ?? a.testDurationSeconds ?? 3600)),
          JSON.stringify(a.answers && typeof a.answers === 'object' ? a.answers : {}),
          Number(a.cheatCount || 0),
          Number(a.score || 0),
          String(a.deviceType || 'Desktop'),
          String(a.startedAt || nowIso()),
          a.finishedAt ? String(a.finishedAt) : null,
          String(a.lastHeartbeatAt || nowIso()),
          String(a.completionReason || '')
        );
        attemptsAdded++;
      }
    }

    const rawLogs = Array.isArray(snapshot.cheatLogs) ? snapshot.cheatLogs : [];
    for (const c of rawLogs) {
      if (!c || !c.id || !c.attemptId) continue;
      if (isTeacher && (!allowedSubj.has(String(c.subject)) || !allowedCls.has(String(c.className)))) continue;

      const existing = db.prepare('SELECT id FROM cheat_logs WHERE id = ?').get(String(c.id)) as
        | { id: string }
        | undefined;
      if (!existing) {
        db.prepare(
          `INSERT INTO cheat_logs (
            id, attempt_id, student_id, student_name, class_name, subject,
            event_type, detail, question_number, device_type, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(c.id),
          String(c.attemptId),
          String(c.studentId || ''),
          String(c.studentName || ''),
          String(c.className || ''),
          String(c.subject || ''),
          String(c.eventType || 'TAB_SWITCH'),
          String(c.detail || ''),
          Number(c.questionNumber || 1),
          String(c.deviceType || 'Desktop'),
          String(c.createdAt || nowIso())
        );
        cheatLogsAdded++;
      }
    }

    const rawRemedialReqs = Array.isArray(snapshot.remedialRequests) ? snapshot.remedialRequests : [];
    for (const r of rawRemedialReqs) {
      if (!r || !r.id || !r.attemptId || !r.studentId || !r.subject || !r.className) continue;
      if (deletedSet.has(String(r.id)) || deletedSet.has(String(r.attemptId)) || deletedSet.has(String(r.studentId))) {
        continue;
      }
      if (isTeacher && (!allowedSubj.has(String(r.subject)) || !allowedCls.has(String(r.className)))) continue;
      const stu = db.prepare('SELECT id FROM users WHERE id = ?').get(String(r.studentId)) as
        | { id: string }
        | undefined;
      if (!stu) continue;

      const existing = db.prepare('SELECT id FROM remedial_requests WHERE id = ?').get(String(r.id)) as
        | { id: string }
        | undefined;
      if (!existing) {
        upsertRemedialRequestRow(r);
      }
    }

    db.exec('COMMIT');

    if (!respectLocalDeletes) {
      const currentDeleted = getDeletedSeedIds();
      let changed = false;
      for (const u of rawUsers) if (u?.id && currentDeleted.delete(String(u.id))) changed = true;
      for (const t of rawTokens) if (t?.id && currentDeleted.delete(String(t.id))) changed = true;
      for (const q of rawQuestions) if (q?.id && currentDeleted.delete(String(q.id))) changed = true;
      for (const a of rawAttempts) if (a?.id && currentDeleted.delete(String(a.id))) changed = true;
      for (const r of rawRemedialReqs) if (r?.id && currentDeleted.delete(String(r.id))) changed = true;
      if (changed) saveDeletedSeedIds(currentDeleted);
    }
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { usersAdded, tokensAdded, questionsAdded, attemptsAdded, cheatLogsAdded };
}

function hydrateFromSeedSnapshotIfPresent(): boolean {
  const resolvedSnapshotPath = SNAPSHOT_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!resolvedSnapshotPath) return false;
  try {
    const raw = fs.readFileSync(resolvedSnapshotPath, 'utf8');
    const parsed = JSON.parse(raw) as PortableDatabaseSnapshot;
    if (!parsed || typeof parsed !== 'object') return false;
    mergeSnapshotIntoDb(parsed, {
      respectLocalDeletes: true,
      allowOverwrite: false,
      fallbackTeacherId: 'usr_admin_1',
    });
    return true;
  } catch (err) {
    console.warn('Gagal membaca seedSnapshot.json:', err);
    return false;
  }
}

let remoteStateDirty = false;
let remotePullInFlight: Promise<void> | null = null;
let remotePushInFlight: Promise<void> | null = null;

export function markRemoteStateDirty() {
  remoteStateDirty = true;
}

export function syncDevSnapshotIfApplicable(options?: {
  incrementMutation?: boolean;
  deletedId?: string;
  deletedIds?: string[];
}) {
  if (options?.deletedId || (options?.deletedIds && options.deletedIds.length > 0)) {
    const deleted = getDeletedSeedIds();
    if (options.deletedId) deleted.add(options.deletedId);
    if (options.deletedIds) {
      for (const id of options.deletedIds) {
        if (id) deleted.add(id);
      }
    }
    saveDeletedSeedIds(deleted);
  }
  if (options?.incrementMutation !== false) {
    const meta = getDbInstanceMeta();
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('runtime_mutations', ?)").run(
      String(meta.runtimeMutations + 1)
    );
    markRemoteStateDirty();
  }

  // Persist snapshot into server/seedSnapshot.json in Development mode so Deploy/Update includes all inputted data
  if (!IS_SERVERLESS && process.env.NODE_ENV !== 'production') {
    try {
      const snap = buildPortableSnapshot();
      const tmpPath = `${SNAPSHOT_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(snap, null, 2), 'utf8');
      fs.renameSync(tmpPath, SNAPSHOT_PATH);
    } catch {
      // Ignore if filesystem is read-only
    }
  }
}

export function buildInternalRemoteState(rev: number): RemotePersistentStatePayload {
  const meta = getDbInstanceMeta();
  const snapshot = buildPortableSnapshot();
  const userHashRows = db.prepare('SELECT id, password_hash FROM users').all() as Array<{
    id: string;
    password_hash: string;
  }>;
  const passwordHashes: Record<string, string> = {};
  for (const r of userHashRows) {
    passwordHashes[String(r.id)] = String(r.password_hash);
  }

  const now = nowIso();
  const activeSessionRows = db
    .prepare('SELECT token, user_id, expires_at, created_at FROM sessions WHERE expires_at > ?')
    .all(now) as Array<{
    token: string;
    user_id: string;
    expires_at: string;
    created_at: string;
  }>;

  return {
    rev,
    updatedAt: nowIso(),
    dbInstanceId: meta.dbInstanceId,
    runtimeMutations: meta.runtimeMutations,
    snapshot,
    deletedIds: Array.from(getDeletedSeedIds()),
    deletedClasses: Array.from(getDeletedNamesMeta('deleted_classes')),
    deletedSubjects: Array.from(getDeletedNamesMeta('deleted_subjects')),
    passwordHashes,
    sessionSecret: getSessionSigningSecret(),
    rosterVersion: 4,
    sessions: activeSessionRows.map((s) => ({
      token: String(s.token),
      userId: String(s.user_id),
      expiresAt: String(s.expires_at),
      createdAt: String(s.created_at),
    })),
  };
}

function getAttemptStatusPriority(status: AttemptStatus): number {
  return status === 'in_progress' ? 1 : 2;
}

function mergeAttemptRecords(localAtt: ExamAttempt, remoteAtt: ExamAttempt): ExamAttempt {
  const localPri = getAttemptStatusPriority(localAtt.status);
  const remotePri = getAttemptStatusPriority(remoteAtt.status);
  const localHb = new Date(localAtt.lastHeartbeatAt || 0).getTime() || 0;
  const remoteHb = new Date(remoteAtt.lastHeartbeatAt || 0).getTime() || 0;

  let winner: ExamAttempt;
  if (localPri !== remotePri) {
    winner = localPri > remotePri ? localAtt : remoteAtt;
  } else if (localHb !== remoteHb) {
    winner = localHb >= remoteHb ? localAtt : remoteAtt;
  } else {
    winner =
      Object.keys(localAtt.answers).length >= Object.keys(remoteAtt.answers).length
        ? localAtt
        : remoteAtt;
  }

  const mergedAnswers: Record<string, StudentAnswerRecord> = {};
  const allQIds = new Set([
    ...Object.keys(localAtt.answers || {}),
    ...Object.keys(remoteAtt.answers || {}),
  ]);
  for (const qId of allQIds) {
    const la = localAtt.answers?.[qId];
    const ra = remoteAtt.answers?.[qId];
    if (la && !ra) {
      mergedAnswers[qId] = la;
    } else if (!la && ra) {
      mergedAnswers[qId] = ra;
    } else if (la && ra) {
      const lUpd = new Date(la.updatedAt || 0).getTime() || 0;
      const rUpd = new Date(ra.updatedAt || 0).getTime() || 0;
      const newer = lUpd >= rUpd ? la : ra;
      const older = lUpd >= rUpd ? ra : la;
      mergedAnswers[qId] = {
        ...newer,
        manualScoreRatio:
          typeof newer.manualScoreRatio === 'number'
            ? newer.manualScoreRatio
            : older.manualScoreRatio,
      };
    }
  }

  const mergedHeartbeat = localHb >= remoteHb ? localAtt.lastHeartbeatAt : remoteAtt.lastHeartbeatAt;
  const mergedRemaining =
    winner.status === 'in_progress'
      ? Math.min(localAtt.remainingSeconds, remoteAtt.remainingSeconds)
      : winner.remainingSeconds;

  return {
    ...winner,
    answers: mergedAnswers,
    cheatCount: Math.max(localAtt.cheatCount || 0, remoteAtt.cheatCount || 0),
    remainingSeconds: Math.max(0, mergedRemaining),
    lastHeartbeatAt: mergedHeartbeat || winner.lastHeartbeatAt,
  };
}

function upsertExamAttemptRow(a: ExamAttempt, resolveTid: (cand: string) => string, fallbackTeacherId: string) {
  const aSem = normalizeSemester(a.semester);
  const aAy = String(a.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
  db.prepare(
    `INSERT INTO exam_attempts (
      id, student_id, student_username, student_name, class_name, absent_number,
      token_id, token_code, teacher_id, subject, semester, academic_year, attempt_number, attempt_label,
      status, question_order_json, option_orders_json, current_question_index,
      question_timers_json, test_duration_seconds, remaining_seconds, answers_json, cheat_count, score, device_type,
      started_at, finished_at, last_heartbeat_at, completion_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      student_username = excluded.student_username,
      student_name = excluded.student_name,
      class_name = excluded.class_name,
      absent_number = excluded.absent_number,
      semester = excluded.semester,
      academic_year = excluded.academic_year,
      status = excluded.status,
      current_question_index = excluded.current_question_index,
      question_timers_json = excluded.question_timers_json,
      test_duration_seconds = excluded.test_duration_seconds,
      remaining_seconds = excluded.remaining_seconds,
      answers_json = excluded.answers_json,
      cheat_count = excluded.cheat_count,
      score = excluded.score,
      device_type = excluded.device_type,
      finished_at = excluded.finished_at,
      last_heartbeat_at = excluded.last_heartbeat_at,
      completion_reason = excluded.completion_reason`
  ).run(
    String(a.id),
    String(a.studentId),
    String(a.studentUsername || ''),
    String(a.studentName || ''),
    String(a.className),
    String(a.absentNumber || ''),
    String(a.tokenId || ''),
    String(a.tokenCode || ''),
    resolveTid(String(a.teacherId || fallbackTeacherId)),
    String(a.subject),
    aSem,
    aAy,
    Number(a.attemptNumber || 1),
    String(a.attemptLabel || 'Nilai Murni'),
    String(a.status || 'completed'),
    JSON.stringify(Array.isArray(a.questionOrder) ? a.questionOrder : []),
    JSON.stringify(a.optionOrders && typeof a.optionOrders === 'object' ? a.optionOrders : {}),
    Number(a.currentQuestionIndex || 0),
    JSON.stringify(a.questionTimers && typeof a.questionTimers === 'object' ? a.questionTimers : {}),
    Math.max(60, Number(a.testDurationSeconds || 3600)),
    Math.max(0, Number(a.remainingSeconds ?? a.testDurationSeconds ?? 3600)),
    JSON.stringify(a.answers && typeof a.answers === 'object' ? a.answers : {}),
    Number(a.cheatCount || 0),
    Number(a.score || 0),
    String(a.deviceType || 'Desktop'),
    String(a.startedAt || nowIso()),
    a.finishedAt ? String(a.finishedAt) : null,
    String(a.lastHeartbeatAt || nowIso()),
    String(a.completionReason || '')
  );
}

function remedialStatusPriority(status: RemedialRequestStatus): number {
  if (status === 'consumed') return 4;
  if (status === 'approved' || status === 'rejected') return 3;
  return 1;
}

function mergeRemedialRequestRecords(localReq: RemedialRequest, remoteReq: RemedialRequest): RemedialRequest {
  const lPri = remedialStatusPriority(localReq.status);
  const rPri = remedialStatusPriority(remoteReq.status);
  if (lPri !== rPri) {
    return lPri > rPri ? localReq : remoteReq;
  }
  const lTime = new Date(localReq.reviewedAt || localReq.requestedAt || 0).getTime() || 0;
  const rTime = new Date(remoteReq.reviewedAt || remoteReq.requestedAt || 0).getTime() || 0;
  return lTime >= rTime ? localReq : remoteReq;
}

function upsertRemedialRequestRow(r: RemedialRequest) {
  const rSem = normalizeSemester(r.semester);
  const rAy = String(r.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
  db.prepare(
    `INSERT INTO remedial_requests (
      id, attempt_id, student_id, student_username, student_name, class_name, absent_number,
      teacher_id, subject, semester, academic_year, next_attempt_number, next_attempt_label,
      latest_score, reason, status, reviewed_by_teacher_id, reviewed_by_teacher_name, review_note,
      requested_at, reviewed_at, consumed_attempt_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      class_name = excluded.class_name,
      absent_number = excluded.absent_number,
      teacher_id = excluded.teacher_id,
      subject = excluded.subject,
      semester = excluded.semester,
      academic_year = excluded.academic_year,
      latest_score = excluded.latest_score,
      reason = excluded.reason,
      status = excluded.status,
      reviewed_by_teacher_id = excluded.reviewed_by_teacher_id,
      reviewed_by_teacher_name = excluded.reviewed_by_teacher_name,
      review_note = excluded.review_note,
      reviewed_at = excluded.reviewed_at,
      consumed_attempt_id = excluded.consumed_attempt_id`
  ).run(
    String(r.id),
    String(r.attemptId),
    String(r.studentId),
    String(r.studentUsername || ''),
    String(r.studentName || ''),
    String(r.className),
    String(r.absentNumber || ''),
    String(r.teacherId || ''),
    String(r.subject),
    rSem,
    rAy,
    Number(r.nextAttemptNumber || 2),
    String(r.nextAttemptLabel || getAttemptLabel(Number(r.nextAttemptNumber || 2))),
    Number(r.latestScore || 0),
    String(r.reason || ''),
    String(r.status || 'pending'),
    r.reviewedByTeacherId ? String(r.reviewedByTeacherId) : null,
    r.reviewedByTeacherName ? String(r.reviewedByTeacherName) : null,
    String(r.reviewNote || ''),
    String(r.requestedAt || nowIso()),
    r.reviewedAt ? String(r.reviewedAt) : null,
    r.consumedAttemptId ? String(r.consumedAttemptId) : null
  );
}

export function mergeRemoteIntoLocalPreservingActive(payload: RemotePersistentStatePayload) {
  const snap = payload.snapshot;
  if (!snap || typeof snap !== 'object') return;
  const teacherDefaultHash = hashPassword('Guru123');
  const studentDefaultHash = hashPassword('Murid123');
  const hashes = payload.passwordHashes || {};

  const mergedDeleted = new Set<string>([
    ...Array.from(getDeletedSeedIds()),
    ...(Array.isArray(payload.deletedIds) ? payload.deletedIds.map(String) : []),
  ]);
  const mergedDeletedClasses = new Set<string>([
    ...Array.from(getDeletedNamesMeta('deleted_classes')),
    ...(Array.isArray(payload.deletedClasses) ? payload.deletedClasses.map(String) : []),
  ]);
  const mergedDeletedSubjects = new Set<string>([
    ...Array.from(getDeletedNamesMeta('deleted_subjects')),
    ...(Array.isArray(payload.deletedSubjects) ? payload.deletedSubjects.map(String) : []),
  ]);

  db.exec('BEGIN');
  try {
    for (const delId of mergedDeleted) {
      if (!delId) continue;
      db.prepare('DELETE FROM remedial_requests WHERE id = ? OR attempt_id = ? OR student_id = ?').run(
        delId,
        delId,
        delId
      );
      db.prepare('DELETE FROM cheat_logs WHERE attempt_id = ? OR student_id = ?').run(delId, delId);
      db.prepare('DELETE FROM exam_attempts WHERE id = ? OR student_id = ?').run(delId, delId);
      db.prepare('DELETE FROM tokens WHERE id = ?').run(delId);
      db.prepare('DELETE FROM questions WHERE id = ?').run(delId);
      db.prepare("DELETE FROM users WHERE id = ? AND role != 'admin'").run(delId);
    }

    for (const u of Array.isArray(snap.users) ? snap.users : []) {
      if (!u || !u.id || !u.username || !u.fullName) continue;
      if (u.role !== 'teacher' && u.role !== 'student') continue;
      if (mergedDeleted.has(String(u.id))) continue;
      const pwHash =
        hashes[String(u.id)] || (u.role === 'teacher' ? teacherDefaultHash : studentDefaultHash);
      db.prepare(
        `INSERT OR IGNORE INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        String(u.id),
        String(u.username),
        pwHash,
        String(u.fullName),
        u.role,
        JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []),
        JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []),
        u.isActive === false ? 0 : 1,
        String(u.createdAt || nowIso())
      );
    }

    const fallbackAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as
      | { id: string }
      | undefined;
    const fallbackTeacherId = fallbackAdmin?.id || 'usr_admin_1';
    const resolveTid = (cand: string): string => {
      const row = db.prepare('SELECT id FROM users WHERE id = ?').get(cand) as { id: string } | undefined;
      return row ? row.id : fallbackTeacherId;
    };

    for (const t of Array.isArray(snap.tokens) ? snap.tokens : []) {
      if (!t || !t.id || !t.token || mergedDeleted.has(String(t.id))) continue;
      const tClasses = normalizeTargetClasses(t.targetClasses, String(t.className));
      const tSem = normalizeSemester(t.semester);
      const tAy = String(t.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
      db.prepare(
        `INSERT OR IGNORE INTO tokens (id, token, teacher_id, subject, class_name, target_classes_json, semester, academic_year, is_active, duration_minutes, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        String(t.id),
        String(t.token),
        resolveTid(String(t.teacherId || fallbackTeacherId)),
        String(t.subject),
        tClasses[0] || String(t.className),
        JSON.stringify(tClasses),
        tSem,
        tAy,
        t.isActive === false ? 0 : 1,
        Math.max(1, Number(t.durationMinutes || 60)),
        String(t.expiresAt || computeTokenExpiresAt()),
        String(t.createdAt || nowIso())
      );
    }

    for (const q of Array.isArray(snap.questions) ? snap.questions : []) {
      if (!q || !q.id || !q.promptHtml || mergedDeleted.has(String(q.id))) continue;
      const qClasses = normalizeTargetClasses(q.targetClasses, String(q.className));
      const qSem = normalizeSemester(q.semester);
      const qAy = String(q.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
      db.prepare(
        `INSERT OR IGNORE INTO questions (
          id, teacher_id, subject, class_name, target_classes_json, semester, academic_year, type, prompt_html, chart_config_json,
          options_json, correct_keys_json, bs_statements_json, matching_statements_json,
          short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        String(q.id),
        resolveTid(String(q.teacherId || fallbackTeacherId)),
        String(q.subject),
        qClasses[0] || String(q.className),
        JSON.stringify(qClasses),
        qSem,
        qAy,
        String(q.type || 'PG'),
        String(q.promptHtml),
        q.chartConfig ? JSON.stringify(q.chartConfig) : null,
        JSON.stringify(Array.isArray(q.options) ? q.options : []),
        JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []),
        JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []),
        JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []),
        String(q.shortAnswerKey || ''),
        String(q.essayKeywords || ''),
        Number(q.durationSeconds || 180),
        q.source === 'word' ? 'word' : 'manual',
        String(q.createdAt || nowIso()),
        String(q.updatedAt || nowIso())
      );
    }

    const localAttemptsById = new Map<string, ExamAttempt>();
    const existingAttRows = db.prepare('SELECT * FROM exam_attempts').all() as Array<Record<string, unknown>>;
    for (const r of existingAttRows) {
      const att = rowToAttempt(r);
      localAttemptsById.set(att.id, att);
    }

    for (const remoteAtt of Array.isArray(snap.examAttempts) ? snap.examAttempts : []) {
      if (!remoteAtt || !remoteAtt.id || !remoteAtt.studentId) continue;
      if (mergedDeleted.has(String(remoteAtt.id)) || mergedDeleted.has(String(remoteAtt.studentId))) continue;
      const stu = db.prepare('SELECT id FROM users WHERE id = ?').get(String(remoteAtt.studentId)) as
        | { id: string }
        | undefined;
      if (!stu) continue;
      const localAtt = localAttemptsById.get(String(remoteAtt.id));
      const merged = localAtt ? mergeAttemptRecords(localAtt, remoteAtt) : remoteAtt;
      upsertExamAttemptRow(merged, resolveTid, fallbackTeacherId);
    }

    const insertLog = db.prepare(
      `INSERT OR IGNORE INTO cheat_logs (
        id, attempt_id, student_id, student_name, class_name, subject,
        event_type, detail, question_number, device_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of Array.isArray(snap.cheatLogs) ? snap.cheatLogs : []) {
      if (!c || !c.id || !c.attemptId) continue;
      if (mergedDeleted.has(String(c.attemptId)) || mergedDeleted.has(String(c.studentId || ''))) continue;
      insertLog.run(
        String(c.id),
        String(c.attemptId),
        String(c.studentId || ''),
        String(c.studentName || ''),
        String(c.className || ''),
        String(c.subject || ''),
        String(c.eventType || 'TAB_SWITCH'),
        String(c.detail || ''),
        Number(c.questionNumber || 1),
        String(c.deviceType || 'Desktop'),
        String(c.createdAt || nowIso())
      );
    }

    const localReqsById = new Map<string, RemedialRequest>();
    const existingReqRows = db.prepare('SELECT * FROM remedial_requests').all() as Array<Record<string, unknown>>;
    for (const r of existingReqRows) {
      const reqObj = rowToRemedialRequest(r);
      localReqsById.set(reqObj.id, reqObj);
    }
    for (const remoteReq of Array.isArray(snap.remedialRequests) ? snap.remedialRequests : []) {
      if (!remoteReq || !remoteReq.id || !remoteReq.attemptId || !remoteReq.studentId) continue;
      if (
        mergedDeleted.has(String(remoteReq.id)) ||
        mergedDeleted.has(String(remoteReq.attemptId)) ||
        mergedDeleted.has(String(remoteReq.studentId))
      ) {
        continue;
      }
      const stu = db.prepare('SELECT id FROM users WHERE id = ?').get(String(remoteReq.studentId)) as
        | { id: string }
        | undefined;
      if (!stu) continue;
      const localReq = localReqsById.get(String(remoteReq.id));
      const merged = localReq ? mergeRemedialRequestRecords(localReq, remoteReq) : remoteReq;
      upsertRemedialRequestRow(merged);
    }

    if (Array.isArray(snap.classes)) {
      const mergedCls = Array.from(new Set([...getClassList(), ...snap.classes.map(String)])).filter(
        (c) => !mergedDeletedClasses.has(c)
      );
      if (mergedCls.length > 0) saveClassList(mergedCls);
    }
    if (Array.isArray(snap.subjects)) {
      const mergedSubj = Array.from(new Set([...getSubjectList(), ...snap.subjects.map(String)])).filter(
        (s) => !mergedDeletedSubjects.has(s)
      );
      if (mergedSubj.length > 0) saveSubjectList(mergedSubj);
    }
    if (snap.settings && typeof snap.settings === 'object') {
      const hasSem = db.prepare("SELECT value FROM system_meta WHERE key = 'active_semester'").get();
      if (!hasSem) {
        saveAssessmentSettings(snap.settings);
      }
    }

    saveDeletedSeedIds(mergedDeleted);
    saveDeletedNamesMeta('deleted_classes', mergedDeletedClasses);
    saveDeletedNamesMeta('deleted_subjects', mergedDeletedSubjects);

    if (typeof payload.sessionSecret === 'string' && payload.sessionSecret.trim().length >= 32) {
      setCachedSessionSigningSecret(payload.sessionSecret.trim());
    }
    if (Array.isArray(payload.sessions)) {
      const now = nowIso();
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      const insertSess = db.prepare(
        `INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at)
         VALUES (?, ?, ?, ?)`
      );
      for (const s of payload.sessions) {
        if (!s || !s.token || !s.userId || !s.expiresAt || s.expiresAt <= now) continue;
        insertSess.run(
          String(s.token),
          String(s.userId),
          String(s.expiresAt),
          String(s.createdAt || now)
        );
      }
    }

    const nextKnownRev = Math.max(getLocalRemoteSyncRev(), Number(payload.rev || 1));
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('remote_sync_rev', ?)").run(
      String(nextKnownRev)
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function applyRemotePersistentState(payload: RemotePersistentStatePayload) {
  const snap = payload.snapshot;
  if (!snap || typeof snap !== 'object') return;
  const teacherDefaultHash = hashPassword('Guru123');
  const studentDefaultHash = hashPassword('Murid123');
  const hashes = payload.passwordHashes || {};
  const remoteDeletedSet = new Set<string>(
    Array.isArray(payload.deletedIds) ? payload.deletedIds.map(String) : []
  );

  // Capture local attempts & cheat logs before replacing so active/newer attempts are safely merged instead of lost
  const localAttempts = (
    db.prepare('SELECT * FROM exam_attempts').all() as Array<Record<string, unknown>>
  ).map(rowToAttempt);
  const localCheatLogs = db.prepare('SELECT * FROM cheat_logs').all() as Array<Record<string, unknown>>;
  const localRemedialReqs = (
    db.prepare('SELECT * FROM remedial_requests').all() as Array<Record<string, unknown>>
  ).map(rowToRemedialRequest);

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM remedial_requests');
    db.exec('DELETE FROM cheat_logs');
    db.exec('DELETE FROM exam_attempts');
    db.exec('DELETE FROM tokens');
    db.exec('DELETE FROM questions');

    const incomingUsers = Array.isArray(snap.users) ? snap.users : [];
    const keepUserIds = new Set<string>(incomingUsers.map((u) => String(u.id)));
    const existingUsers = db.prepare('SELECT id, role FROM users').all() as Array<{ id: string; role: string }>;
    for (const eu of existingUsers) {
      if (eu.role === 'admin') {
        keepUserIds.add(eu.id);
      } else if (!keepUserIds.has(eu.id)) {
        db.prepare('DELETE FROM users WHERE id = ?').run(eu.id);
      }
    }

    for (const u of incomingUsers) {
      if (!u || !u.id || !u.username || !u.fullName) continue;
      if (u.role !== 'teacher' && u.role !== 'student') continue;
      const pwHash =
        hashes[String(u.id)] || (u.role === 'teacher' ? teacherDefaultHash : studentDefaultHash);
      db.prepare(
        `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           username = excluded.username,
           password_hash = excluded.password_hash,
           full_name = excluded.full_name,
           role = excluded.role,
           subjects_json = excluded.subjects_json,
           classes_json = excluded.classes_json,
           is_active = excluded.is_active`
      ).run(
        String(u.id),
        String(u.username),
        pwHash,
        String(u.fullName),
        u.role,
        JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []),
        JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []),
        u.isActive === false ? 0 : 1,
        String(u.createdAt || nowIso())
      );
    }

    const fallbackAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get() as
      | { id: string }
      | undefined;
    const fallbackTeacherId = fallbackAdmin?.id || 'usr_admin_1';
    const resolveTid = (cand: string): string => {
      const row = db.prepare('SELECT id FROM users WHERE id = ?').get(cand) as { id: string } | undefined;
      return row ? row.id : fallbackTeacherId;
    };

    for (const t of Array.isArray(snap.tokens) ? snap.tokens : []) {
      if (!t || !t.id || !t.token) continue;
      const tClasses = normalizeTargetClasses(t.targetClasses, String(t.className));
      const tSem = normalizeSemester(t.semester);
      const tAy = String(t.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
      db.prepare(
        `INSERT INTO tokens (id, token, teacher_id, subject, class_name, target_classes_json, semester, academic_year, is_active, duration_minutes, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        String(t.id),
        String(t.token),
        resolveTid(String(t.teacherId || fallbackTeacherId)),
        String(t.subject),
        tClasses[0] || String(t.className),
        JSON.stringify(tClasses),
        tSem,
        tAy,
        t.isActive === false ? 0 : 1,
        Math.max(1, Number(t.durationMinutes || 60)),
        String(t.expiresAt || computeTokenExpiresAt()),
        String(t.createdAt || nowIso())
      );
    }

    const insertQ = db.prepare(
      `INSERT INTO questions (
        id, teacher_id, subject, class_name, target_classes_json, semester, academic_year, type, prompt_html, chart_config_json,
        options_json, correct_keys_json, bs_statements_json, matching_statements_json,
        short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const q of Array.isArray(snap.questions) ? snap.questions : []) {
      if (!q || !q.id || !q.promptHtml) continue;
      const qClasses = normalizeTargetClasses(q.targetClasses, String(q.className));
      const qSem = normalizeSemester(q.semester);
      const qAy = String(q.academicYear || '').trim() || DEFAULT_ACADEMIC_YEAR;
      insertQ.run(
        String(q.id),
        resolveTid(String(q.teacherId || fallbackTeacherId)),
        String(q.subject),
        qClasses[0] || String(q.className),
        JSON.stringify(qClasses),
        qSem,
        qAy,
        String(q.type || 'PG'),
        String(q.promptHtml),
        q.chartConfig ? JSON.stringify(q.chartConfig) : null,
        JSON.stringify(Array.isArray(q.options) ? q.options : []),
        JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []),
        JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []),
        JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []),
        String(q.shortAnswerKey || ''),
        String(q.essayKeywords || ''),
        Number(q.durationSeconds || 180),
        q.source === 'word' ? 'word' : 'manual',
        String(q.createdAt || nowIso()),
        String(q.updatedAt || nowIso())
      );
    }

    const mergedAttemptsById = new Map<string, ExamAttempt>();
    for (const a of Array.isArray(snap.examAttempts) ? snap.examAttempts : []) {
      if (!a || !a.id || !a.studentId) continue;
      if (remoteDeletedSet.has(String(a.id)) || remoteDeletedSet.has(String(a.studentId))) continue;
      mergedAttemptsById.set(String(a.id), a);
    }
    const nowMs = Date.now();
    let preservedUnflushedLocal = false;
    for (const localAtt of localAttempts) {
      if (remoteDeletedSet.has(localAtt.id) || remoteDeletedSet.has(localAtt.studentId)) continue;
      const remoteMatch = mergedAttemptsById.get(localAtt.id);
      if (remoteMatch) {
        mergedAttemptsById.set(localAtt.id, mergeAttemptRecords(localAtt, remoteMatch));
      } else if (
        localAtt.status === 'in_progress' &&
        nowMs - (new Date(localAtt.lastHeartbeatAt || 0).getTime() || 0) < 180_000
      ) {
        mergedAttemptsById.set(localAtt.id, localAtt);
        preservedUnflushedLocal = true;
      }
    }

    for (const a of mergedAttemptsById.values()) {
      const stu = db.prepare('SELECT id FROM users WHERE id = ?').get(String(a.studentId)) as
        | { id: string }
        | undefined;
      if (!stu) continue;
      upsertExamAttemptRow(a, resolveTid, fallbackTeacherId);
    }

    const insertLog = db.prepare(
      `INSERT OR IGNORE INTO cheat_logs (
        id, attempt_id, student_id, student_name, class_name, subject,
        event_type, detail, question_number, device_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of Array.isArray(snap.cheatLogs) ? snap.cheatLogs : []) {
      if (!c || !c.id || !c.attemptId) continue;
      insertLog.run(
        String(c.id),
        String(c.attemptId),
        String(c.studentId || ''),
        String(c.studentName || ''),
        String(c.className || ''),
        String(c.subject || ''),
        String(c.eventType || 'TAB_SWITCH'),
        String(c.detail || ''),
        Number(c.questionNumber || 1),
        String(c.deviceType || 'Desktop'),
        String(c.createdAt || nowIso())
      );
    }
    if (preservedUnflushedLocal) {
      for (const lc of localCheatLogs) {
        const attId = String(lc.attempt_id || '');
        if (!attId || !mergedAttemptsById.has(attId)) continue;
        insertLog.run(
          String(lc.id),
          attId,
          String(lc.student_id || ''),
          String(lc.student_name || ''),
          String(lc.class_name || ''),
          String(lc.subject || ''),
          String(lc.event_type || 'TAB_SWITCH'),
          String(lc.detail || ''),
          Number(lc.question_number || 1),
          String(lc.device_type || 'Desktop'),
          String(lc.created_at || nowIso())
        );
      }
    }

    const mergedReqsById = new Map<string, RemedialRequest>();
    for (const r of Array.isArray(snap.remedialRequests) ? snap.remedialRequests : []) {
      if (!r || !r.id || !r.attemptId || !r.studentId) continue;
      if (
        remoteDeletedSet.has(String(r.id)) ||
        remoteDeletedSet.has(String(r.attemptId)) ||
        remoteDeletedSet.has(String(r.studentId))
      ) {
        continue;
      }
      mergedReqsById.set(String(r.id), r);
    }
    for (const localReq of localRemedialReqs) {
      if (
        remoteDeletedSet.has(localReq.id) ||
        remoteDeletedSet.has(localReq.attemptId) ||
        remoteDeletedSet.has(localReq.studentId)
      ) {
        continue;
      }
      const remoteMatch = mergedReqsById.get(localReq.id);
      if (remoteMatch) {
        mergedReqsById.set(localReq.id, mergeRemedialRequestRecords(localReq, remoteMatch));
      }
    }
    for (const r of mergedReqsById.values()) {
      const stu = db.prepare('SELECT id FROM users WHERE id = ?').get(String(r.studentId)) as
        | { id: string }
        | undefined;
      if (!stu) continue;
      upsertRemedialRequestRow(r);
    }

    if (Array.isArray(snap.classes)) saveClassList(snap.classes);
    if (Array.isArray(snap.subjects)) saveSubjectList(snap.subjects);
    if (snap.settings && typeof snap.settings === 'object') {
      saveAssessmentSettings(snap.settings);
    }
    saveDeletedSeedIds(remoteDeletedSet);
    saveDeletedNamesMeta(
      'deleted_classes',
      new Set(Array.isArray(payload.deletedClasses) ? payload.deletedClasses.map(String) : [])
    );
    saveDeletedNamesMeta(
      'deleted_subjects',
      new Set(Array.isArray(payload.deletedSubjects) ? payload.deletedSubjects.map(String) : [])
    );
    if (payload.dbInstanceId) {
      db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('db_instance_id', ?)").run(
        String(payload.dbInstanceId)
      );
    }
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('runtime_mutations', ?)").run(
      String(Number(payload.runtimeMutations || 0))
    );
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('remote_sync_rev', ?)").run(
      String(Number(payload.rev || 1))
    );
    if (typeof payload.sessionSecret === 'string' && payload.sessionSecret.trim().length >= 32) {
      setCachedSessionSigningSecret(payload.sessionSecret.trim());
    }
    if (Array.isArray(payload.sessions)) {
      const now = nowIso();
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      const insertSess = db.prepare(
        `INSERT OR IGNORE INTO sessions (token, user_id, expires_at, created_at)
         VALUES (?, ?, ?, ?)`
      );
      for (const s of payload.sessions) {
        if (!s || !s.token || !s.userId || !s.expiresAt || s.expiresAt <= now) continue;
        insertSess.run(
          String(s.token),
          String(s.userId),
          String(s.expiresAt),
          String(s.createdAt || now)
        );
      }
    }

    db.exec('COMMIT');
    if (preservedUnflushedLocal) {
      markRemoteStateDirty();
    }
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!payload.rosterVersion || payload.rosterVersion < 2) {
    applySchoolRosterAndCatalogMigrationV2(true);
    ensureClassXBCoverageMigrationV3(true);
    ensureSequentialMuridUsernamesMigrationV4(true);
    markRemoteStateDirty();
  } else if (payload.rosterVersion < 3) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('roster_migration_v2', '1')").run();
    ensureClassXBCoverageMigrationV3(true);
    ensureSequentialMuridUsernamesMigrationV4(true);
    markRemoteStateDirty();
  } else if (payload.rosterVersion < 4) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('roster_migration_v2', '1')").run();
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('xb_coverage_migration_v3', '1')").run();
    ensureSequentialMuridUsernamesMigrationV4(true);
    markRemoteStateDirty();
  } else {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('roster_migration_v2', '1')").run();
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('xb_coverage_migration_v3', '1')").run();
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('student_username_murid_seq_v4', '1')").run();
  }
}

export async function ensureRemoteSessionSecretSynced(): Promise<void> {
  if (!hasRemotePersistentStore()) return;
  if ((process.env.SESSION_SECRET || '').trim()) return;
  const local = getSessionSigningSecret();
  const shared = await ensureRemoteSessionSecret(local);
  if (shared && shared !== local) {
    setCachedSessionSigningSecret(shared);
  }
}

export async function ensureRemoteStateSynced(): Promise<void> {
  if (!hasRemotePersistentStore()) return;
  if (remotePushInFlight) {
    await remotePushInFlight;
  }
  if (remotePullInFlight) {
    await remotePullInFlight;
    return;
  }
  remotePullInFlight = (async () => {
    try {
      const [remoteRev, sharedSecret] = await Promise.all([
        fetchRemoteRevision(),
        (process.env.SESSION_SECRET || '').trim()
          ? Promise.resolve(null)
          : ensureRemoteSessionSecret(getSessionSigningSecret()),
      ]);
      if (sharedSecret) {
        setCachedSessionSigningSecret(sharedSecret);
      }
      const localRev = getLocalRemoteSyncRev();
      if (remoteRev === null) {
        const pushedRev = await pushRemoteState((nextRev) => buildInternalRemoteState(nextRev));
        if (pushedRev > 0) {
          db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('remote_sync_rev', ?)").run(
            String(pushedRev)
          );
        }
        return;
      }
      if (remoteRev !== localRev) {
        const remotePayload = await fetchRemoteState();
        if (remotePayload) {
          if (remoteStateDirty) {
            mergeRemoteIntoLocalPreservingActive(remotePayload);
          } else {
            applyRemotePersistentState(remotePayload);
          }
          if (sharedSecret) {
            setCachedSessionSigningSecret(sharedSecret);
          }
        }
      }
    } catch (err) {
      console.warn('Remote state pull skipped:', err instanceof Error ? err.message : err);
    } finally {
      remotePullInFlight = null;
    }
  })();
  await remotePullInFlight;
}

export async function flushRemoteStateIfDirty(): Promise<void> {
  if (!remoteStateDirty || !hasRemotePersistentStore()) {
    if (!hasRemotePersistentStore()) remoteStateDirty = false;
    return;
  }
  if (remotePushInFlight) {
    await remotePushInFlight;
    if (!remoteStateDirty) return;
  }
  remotePushInFlight = (async () => {
    try {
      while (remoteStateDirty) {
        remoteStateDirty = false;
        try {
          const expectedRev = getLocalRemoteSyncRev();
          const pushedRev = await pushRemoteState(
            (nextRev) => buildInternalRemoteState(nextRev),
            {
              expectedRev,
              onRemoteNewer: (remotePayload) => {
                mergeRemoteIntoLocalPreservingActive(remotePayload);
              },
            }
          );
          if (pushedRev > 0) {
            db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('remote_sync_rev', ?)").run(
              String(pushedRev)
            );
          }
        } catch (pushErr) {
          remoteStateDirty = true;
          throw pushErr;
        }
      }
    } catch (err) {
      console.warn('Remote state push failed:', err instanceof Error ? err.message : err);
    } finally {
      remotePushInFlight = null;
    }
  })();
  await remotePushInFlight;
}

export function buildLiveMonitorData(
  onlineStudentIds: Set<string>,
  filterSubject?: string,
  filterClass?: string,
  teacherAllowedSubjects?: string[],
  teacherAllowedClasses?: string[],
  filterSemester?: SemesterType,
  filterAcademicYear?: string
): { students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] } {
  const settings = getAssessmentSettings();
  const activeSemester = filterSemester || settings.activeSemester;
  const activeAcademicYear = filterAcademicYear || settings.activeAcademicYear;

  const studentRows = db
    .prepare("SELECT * FROM users WHERE role = 'student' AND is_active = 1 ORDER BY full_name ASC")
    .all() as Array<Record<string, unknown>>;

  const attemptRows = db
    .prepare('SELECT * FROM exam_attempts ORDER BY attempt_number DESC, last_heartbeat_at DESC')
    .all() as Array<Record<string, unknown>>;

  const tokenRows = db
    .prepare('SELECT * FROM tokens WHERE is_active = 1')
    .all() as Array<Record<string, unknown>>;

  const qCountByScope = new Map<string, number>();
  const allQuestions = (
    db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>
  ).map(rowToQuestion);
  for (const q of allQuestions) {
    if ((q.semester || DEFAULT_SEMESTER) !== activeSemester) continue;
    if ((q.academicYear || DEFAULT_ACADEMIC_YEAR) !== activeAcademicYear) continue;
    for (const cls of getQuestionTargetClasses(q)) {
      const key = `${q.subject}::${cls}`;
      qCountByScope.set(key, (qCountByScope.get(key) || 0) + 1);
    }
  }

  const activeSubjectForClass = new Map<string, string>();
  for (const tr of tokenRows) {
    const tObj = rowToToken(tr);
    if ((tObj.semester || DEFAULT_SEMESTER) !== activeSemester) continue;
    if ((tObj.academicYear || DEFAULT_ACADEMIC_YEAR) !== activeAcademicYear) continue;
    if (filterSubject && tObj.subject !== filterSubject) continue;
    for (const cls of getTokenTargetClasses(tObj)) {
      if (!activeSubjectForClass.has(cls)) activeSubjectForClass.set(cls, tObj.subject);
    }
  }

  // Group latest attempt per (studentId, subject, className) for the selected semester & academic year
  const attemptsByStudent = new Map<string, ExamAttempt[]>();
  const attemptIdsInPeriod = new Set<string>();
  for (const r of attemptRows) {
    const att = rowToAttempt(r);
    if ((att.semester || DEFAULT_SEMESTER) !== activeSemester) continue;
    if ((att.academicYear || DEFAULT_ACADEMIC_YEAR) !== activeAcademicYear) continue;
    attemptIdsInPeriod.add(att.id);
    if (filterSubject && att.subject !== filterSubject) continue;
    if (filterClass && att.className !== filterClass) continue;
    if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(att.subject)) continue;
    if (teacherAllowedClasses && !teacherAllowedClasses.includes(att.className)) continue;

    const list = attemptsByStudent.get(att.studentId) || [];
    if (!list.some((existing) => existing.subject === att.subject && existing.className === att.className)) {
      list.push(att);
      attemptsByStudent.set(att.studentId, list);
    }
  }

  const monitorList: LiveMonitorStudent[] = [];
  const nowMs = Date.now();

  for (const sr of studentRows) {
    const user = rowToUser(sr);
    const cls = user.classes[0] || '-';
    const studentAtts = attemptsByStudent.get(user.id) || [];

    if (studentAtts.length > 0) {
      for (const att of studentAtts) {
        const validQIds = new Set(att.questionOrder);
        const answeredCount = Object.values(att.answers).filter(
          (a) =>
            (validQIds.size === 0 || validQIds.has(a.questionId)) &&
            ((a.selectedKeys && a.selectedKeys.length > 0) ||
              (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
              (a.matchingAnswers && Object.values(a.matchingAnswers).some((v) => Boolean(v))) ||
              (a.textAnswer && a.textAnswer.trim().length > 0))
        ).length;

        const hbMs = att.lastHeartbeatAt ? new Date(att.lastHeartbeatAt).getTime() : 0;
        const hasRecentHeartbeat =
          att.status === 'in_progress' && Number.isFinite(hbMs) && nowMs - hbMs < 20000;

        monitorList.push({
          studentId: user.id,
          username: user.username,
          fullName: att.studentName || user.fullName,
          className: att.className || cls,
          absentNumber: att.absentNumber,
          subject: att.subject,
          status: att.status,
          attemptId: att.id,
          attemptLabel: att.attemptLabel,
          currentQuestionIndex: att.currentQuestionIndex,
          answeredCount,
          totalQuestions: att.questionOrder.length,
          remainingSeconds: att.status === 'in_progress' ? att.remainingSeconds : 0,
          cheatCount: att.cheatCount,
          score: att.score,
          deviceType: att.deviceType,
          lastHeartbeatAt: att.lastHeartbeatAt,
          isOnline: onlineStudentIds.has(user.id) || hasRecentHeartbeat,
        });
      }
    } else {
      if (filterClass && cls !== filterClass) continue;
      if (teacherAllowedClasses && !teacherAllowedClasses.includes(cls)) continue;
      const inferredSubject =
        filterSubject || activeSubjectForClass.get(cls) || teacherAllowedSubjects?.[0] || 'Belum Memilih';
      const totalQ = qCountByScope.get(`${inferredSubject}::${cls}`) || 0;
      monitorList.push({
        studentId: user.id,
        username: user.username,
        fullName: user.fullName,
        className: cls,
        subject: inferredSubject,
        status: 'not_started',
        currentQuestionIndex: 0,
        answeredCount: 0,
        totalQuestions: totalQ,
        remainingSeconds: 0,
        cheatCount: 0,
        score: 0,
        deviceType: '-',
        isOnline: onlineStudentIds.has(user.id),
      });
    }
  }

  let cheatLogsSql = 'SELECT * FROM cheat_logs';
  const params: string[] = [];
  const conds: string[] = [];
  if (filterSubject) {
    conds.push('subject = ?');
    params.push(filterSubject);
  }
  if (filterClass) {
    conds.push('class_name = ?');
    params.push(filterClass);
  }
  if (conds.length > 0) {
    cheatLogsSql += ' WHERE ' + conds.join(' AND ');
  }
  cheatLogsSql += ' ORDER BY created_at DESC LIMIT 100';

  const rawLogs = db.prepare(cheatLogsSql).all(...params) as Array<Record<string, unknown>>;
  const cheatLogs: CheatLogEntry[] = rawLogs
    .map((l) => ({
      id: String(l.id),
      attemptId: String(l.attempt_id),
      studentId: String(l.student_id),
      studentName: String(l.student_name),
      className: String(l.class_name),
      subject: String(l.subject),
      eventType: String(l.event_type) as CheatLogEntry['eventType'],
      detail: String(l.detail),
      questionNumber: Number(l.question_number || 1),
      deviceType: String(l.device_type || 'Desktop'),
      createdAt: String(l.created_at),
    }))
    .filter((l) => {
      if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(l.subject)) return false;
      if (teacherAllowedClasses && !teacherAllowedClasses.includes(l.className)) return false;
      if ((filterSemester || filterAcademicYear) && !attemptIdsInPeriod.has(l.attemptId)) return false;
      return true;
    });

  return { students: monitorList, cheatLogs };
}

export function buildQuestionAnalysis(
  filterSubject?: string,
  filterClass?: string,
  teacherAllowedSubjects?: string[],
  teacherAllowedClasses?: string[],
  filterSemester?: SemesterType,
  filterAcademicYear?: string
): QuestionAnalysisItem[] {
  const qRows = db
    .prepare('SELECT * FROM questions ORDER BY subject ASC, class_name ASC, created_at ASC')
    .all() as Array<Record<string, unknown>>;
  const questions = qRows.map(rowToQuestion).filter((q) => {
    if (filterSubject && q.subject !== filterSubject) return false;
    if (filterClass && !questionMatchesClass(q, filterClass)) return false;
    if (filterSemester && (q.semester || DEFAULT_SEMESTER) !== filterSemester) return false;
    if (filterAcademicYear && (q.academicYear || DEFAULT_ACADEMIC_YEAR) !== filterAcademicYear) return false;
    if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(q.subject)) return false;
    if (teacherAllowedClasses && !questionMatchesAnyClass(q, teacherAllowedClasses)) return false;
    return true;
  });

  const attemptRows = db
    .prepare("SELECT * FROM exam_attempts WHERE status != 'in_progress'")
    .all() as Array<Record<string, unknown>>;
  const attempts = attemptRows.map(rowToAttempt);

  const counterByGroup = new Map<string, number>();

  return questions.map((q) => {
    const classLabel = getQuestionTargetClasses(q).join(', ');
    const qSem = q.semester || DEFAULT_SEMESTER;
    const qAy = q.academicYear || DEFAULT_ACADEMIC_YEAR;
    const groupKey = `${q.subject}::${classLabel}::${qSem}::${qAy}`;
    const num = (counterByGroup.get(groupKey) || 0) + 1;
    counterByGroup.set(groupKey, num);

    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;

    for (const att of attempts) {
      if (!att.questionOrder.includes(q.id)) continue;
      const ans = att.answers[q.id];
      const hasAnswer =
        ans &&
        ((ans.selectedKeys && ans.selectedKeys.length > 0) ||
          (ans.bsAnswers && Object.keys(ans.bsAnswers).length > 0) ||
          (ans.matchingAnswers && Object.keys(ans.matchingAnswers).length > 0) ||
          (ans.textAnswer && ans.textAnswer.trim().length > 0));

      if (!hasAnswer) {
        unansweredCount++;
      } else {
        const ratio =
          typeof ans.manualScoreRatio === 'number'
            ? ans.manualScoreRatio
            : computeAutoScoreRatio(q, ans);
        if (ratio >= 0.7) correctCount++;
        else wrongCount++;
      }
    }

    const total = correctCount + wrongCount + unansweredCount;
    const pct = total > 0 ? Number(((correctCount / total) * 100).toFixed(1)) : 0;
    let difficulty: DifficultyCategory = 'Belum Ada Data';
    if (total > 0) {
      if (pct >= 70) difficulty = 'Mudah';
      else if (pct >= 30) difficulty = 'Sedang';
      else difficulty = 'Sulit';
    }

    const plainPrompt = q.promptHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

    return {
      questionId: q.id,
      number: num,
      type: q.type,
      subject: q.subject,
      className: classLabel,
      semester: qSem,
      academicYear: qAy,
      promptSnippet: plainPrompt.slice(0, 120) + (plainPrompt.length > 120 ? '...' : ''),
      correctCount,
      wrongCount,
      unansweredCount,
      totalAnswered: total,
      correctPercentage: pct,
      difficulty,
    };
  });
}

export function buildSyncDiagnostics(): SyncDiagnosticIssue[] {
  const issues: SyncDiagnosticIssue[] = [];
  const settings = getAssessmentSettings();
  const teachers = (db.prepare("SELECT * FROM users WHERE role = 'teacher'").all() as Array<Record<string, unknown>>).map(
    rowToUser
  );
  const students = (db.prepare("SELECT * FROM users WHERE role = 'student'").all() as Array<Record<string, unknown>>).map(
    rowToUser
  );
  const questions = (db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>).map(rowToQuestion);
  const tokens = (db.prepare('SELECT * FROM tokens').all() as Array<Record<string, unknown>>).map((r) =>
    rowToToken(r)
  );

  for (const t of teachers) {
    if (!t.isActive) continue;
    if (t.subjects.length === 0 || t.classes.length === 0) {
      issues.push({
        id: `diag_teacher_scope_${t.id}`,
        severity: 'error',
        area: 'Admin > Guru',
        message: `Guru "${t.fullName}" belum memiliki Mata Pelajaran (${t.subjects.length}) atau Kelas (${t.classes.length}) yang ditetapkan Admin.`,
        fixAction: 'Tetapkan mata pelajaran dan kelas di menu Data Guru.',
      });
    }
  }

  for (const tok of tokens) {
    if (!tok.isActive) continue;
    const tSem = tok.semester || DEFAULT_SEMESTER;
    const tAy = tok.academicYear || DEFAULT_ACADEMIC_YEAR;
    if (tSem !== settings.activeSemester || tAy !== settings.activeAcademicYear) continue;
    const tokClasses = getTokenTargetClasses(tok);
    for (const cls of tokClasses) {
      const matchingQ = questions.filter(
        (q) =>
          q.subject === tok.subject &&
          (q.semester || DEFAULT_SEMESTER) === tSem &&
          (q.academicYear || DEFAULT_ACADEMIC_YEAR) === tAy &&
          questionMatchesClass(q, cls)
      );
      if (matchingQ.length === 0) {
        issues.push({
          id: `diag_token_empty_${tok.id}_${cls}`,
          severity: 'error',
          area: 'Guru > Bank Soal',
          message: `Token aktif "${tok.token}" (${tok.subject} · ${cls} · Sem. ${tSem} ${tAy}) belum memiliki soal di Bank Soal untuk kelas ${cls}. Siswa kelas ${cls} tidak dapat memulai tes sampai soal ditambahkan atau kelas soal dipilih.`,
          fixAction: 'Tambahkan soal atau atur "Pilih Kelas Diberikan" pada Data Soal Guru.',
        });
      }
    }
  }

  for (const s of students) {
    if (!s.isActive) continue;
    const cls = s.classes[0];
    if (!cls) {
      issues.push({
        id: `diag_student_nocls_${s.id}`,
        severity: 'warning',
        area: 'Guru > Siswa',
        message: `Murid "${s.fullName}" (${s.username}) belum terdaftar di kelas manapun.`,
      });
      continue;
    }
    const hasActiveToken = tokens.some(
      (tok) =>
        tok.isActive &&
        (tok.semester || DEFAULT_SEMESTER) === settings.activeSemester &&
        (tok.academicYear || DEFAULT_ACADEMIC_YEAR) === settings.activeAcademicYear &&
        tokenMatchesClass(tok, cls)
    );
    if (!hasActiveToken) {
      issues.push({
        id: `diag_cls_notoken_${s.id}`,
        severity: 'warning',
        area: 'Guru > Token',
        message: `Kelas "${cls}" (diikuti murid "${s.fullName}") belum memiliki Token Mata Pelajaran aktif untuk Semester ${settings.activeSemester} (${settings.activeAcademicYear}).`,
      });
    }
  }

  for (const q of questions) {
    if (q.type === 'PG' && (q.options.length !== 5 || q.correctKeys.length !== 1)) {
      issues.push({
        id: `diag_q_pg_${q.id}`,
        severity: 'error',
        area: 'Guru > Bank Soal',
        message: `Soal PG (${q.subject} · ${q.className}) harus memiliki tepat 5 opsi dan 1 kunci jawaban.`,
      });
    }
    if (q.type === 'PGK' && (q.options.length !== 5 || q.correctKeys.length !== 3)) {
      issues.push({
        id: `diag_q_pgk_${q.id}`,
        severity: 'error',
        area: 'Guru > Bank Soal',
        message: `Soal PG Kompleks (${q.subject} · ${q.className}) harus memiliki 5 opsi dan 3 kunci jawaban.`,
      });
    }
  }

  return issues;
}
