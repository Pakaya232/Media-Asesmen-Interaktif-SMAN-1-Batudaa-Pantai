import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AttemptStatus,
  CheatLogEntry,
  DifficultyCategory,
  ExamAttempt,
  LiveMonitorStudent,
  Question,
  QuestionAnalysisItem,
  QuestionType,
  StudentAnswerRecord,
  SubjectToken,
  SyncDiagnosticIssue,
  UserAccount,
  UserRole,
} from '../src/types.ts';
import { DEFAULT_QUESTION_DURATION } from '../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'asesmen.db');

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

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
    answers_json TEXT NOT NULL DEFAULT '{}',
    cheat_count INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0,
    device_type TEXT NOT NULL DEFAULT 'Desktop',
    started_at TEXT NOT NULL,
    finished_at TEXT,
    last_heartbeat_at TEXT NOT NULL,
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
`);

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

export function generateRandomStudentUsername(): string {
  for (let i = 0; i < 20; i++) {
    const code = `SBP-${crypto.randomInt(1000, 9999)}`;
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(code);
    if (!existing) return code;
  }
  return `SBP-${Date.now().toString().slice(-5)}`;
}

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

export function rowToQuestion(row: Record<string, unknown>): Question {
  return {
    id: String(row.id),
    teacherId: String(row.teacher_id),
    teacherName: row.teacher_name ? String(row.teacher_name) : undefined,
    subject: String(row.subject),
    className: String(row.class_name),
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

export function rowToAttempt(row: Record<string, unknown>): ExamAttempt {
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
    attemptNumber: Number(row.attempt_number),
    attemptLabel: String(row.attempt_label),
    status: String(row.status) as AttemptStatus,
    questionOrder: JSON.parse(String(row.question_order_json || '[]')),
    optionOrders: JSON.parse(String(row.option_orders_json || '{}')),
    currentQuestionIndex: Number(row.current_question_index || 0),
    questionTimers: JSON.parse(String(row.question_timers_json || '{}')),
    answers: JSON.parse(String(row.answers_json || '{}')),
    cheatCount: Number(row.cheat_count || 0),
    score: Number(row.score || 0),
    deviceType: String(row.device_type || 'Desktop'),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    lastHeartbeatAt: String(row.last_heartbeat_at),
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
    for (const st of question.matchingStatements) {
      if (map[st.id] && map[st.id] === st.correctOptionId) {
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
      JSON.stringify(['Ekonomi', 'Akuntansi']),
      JSON.stringify(['XI-IPS-1', 'XII-IPS-1']),
      ts
    );

    const sampleStudents = [
      { id: 'usr_murid_1', username: 'SBP-1042', name: 'Aulia Rahmawati', cls: 'XI-IPS-1' },
      { id: 'usr_murid_2', username: 'SBP-2085', name: 'Mohamad Rizky Pakaya', cls: 'XI-IPS-1' },
      { id: 'usr_murid_3', username: 'SBP-3197', name: 'Siti Nurhaliza Daud', cls: 'XI-IPS-1' },
    ];
    for (const s of sampleStudents) {
      db.prepare(
        `INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
         VALUES (?, ?, ?, ?, 'student', '[]', ?, 1, ?)`
      ).run(s.id, s.username, hashPassword('Murid123'), s.name, JSON.stringify([s.cls]), ts);
    }

    // Seed 1 active token for Ekonomi XI-IPS-1
    db.prepare(
      `INSERT INTO tokens (id, token, teacher_id, subject, class_name, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).run('tok_eko_1', 'EKO101', teacherId, 'Ekonomi', 'XI-IPS-1', ts);

    // Seed 6 TKA-style Ekonomi questions covering all 6 question types
    const sampleQuestions: Array<Omit<Question, 'createdAt' | 'updatedAt'>> = [
      {
        id: 'q_eko_pg_1',
        teacherId,
        subject: 'Ekonomi',
        className: 'XI-IPS-1',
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
        className: 'XI-IPS-1',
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
        className: 'XI-IPS-1',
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
        className: 'XI-IPS-1',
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
        className: 'XI-IPS-1',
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
        className: 'XI-IPS-1',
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
  }
}

export function buildLiveMonitorData(
  onlineStudentIds: Set<string>,
  filterSubject?: string,
  filterClass?: string,
  teacherAllowedSubjects?: string[],
  teacherAllowedClasses?: string[]
): { students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] } {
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
  const qCounts = db
    .prepare('SELECT subject, class_name, COUNT(*) as cnt FROM questions GROUP BY subject, class_name')
    .all() as Array<{ subject: string; class_name: string; cnt: number }>;
  for (const r of qCounts) {
    qCountByScope.set(`${r.subject}::${r.class_name}`, r.cnt);
  }

  const activeSubjectForClass = new Map<string, string>();
  for (const t of tokenRows) {
    const cls = String(t.class_name);
    const subj = String(t.subject);
    if (filterSubject && subj !== filterSubject) continue;
    if (!activeSubjectForClass.has(cls)) activeSubjectForClass.set(cls, subj);
  }

  // Group latest attempt per (studentId, subject) or studentId
  const latestAttemptByStudent = new Map<string, ExamAttempt>();
  for (const r of attemptRows) {
    const att = rowToAttempt(r);
    if (filterSubject && att.subject !== filterSubject) continue;
    if (filterClass && att.className !== filterClass) continue;
    if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(att.subject)) continue;
    if (teacherAllowedClasses && !teacherAllowedClasses.includes(att.className)) continue;

    if (!latestAttemptByStudent.has(att.studentId)) {
      latestAttemptByStudent.set(att.studentId, att);
    }
  }

  const monitorList: LiveMonitorStudent[] = [];

  for (const sr of studentRows) {
    const user = rowToUser(sr);
    const cls = user.classes[0] || '-';
    if (filterClass && cls !== filterClass) continue;
    if (teacherAllowedClasses && !teacherAllowedClasses.includes(cls)) continue;

    const att = latestAttemptByStudent.get(user.id);
    if (att) {
      const answeredCount = Object.values(att.answers).filter(
        (a) =>
          (a.selectedKeys && a.selectedKeys.length > 0) ||
          (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
          (a.matchingAnswers && Object.keys(a.matchingAnswers).length > 0) ||
          (a.textAnswer && a.textAnswer.trim().length > 0)
      ).length;
      const totalRem = Object.values(att.questionTimers).reduce((acc, v) => acc + Math.max(0, v), 0);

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
        remainingSeconds: totalRem,
        cheatCount: att.cheatCount,
        score: att.score,
        deviceType: att.deviceType,
        lastHeartbeatAt: att.lastHeartbeatAt,
        isOnline: onlineStudentIds.has(user.id),
      });
    } else {
      const inferredSubject = filterSubject || activeSubjectForClass.get(cls) || (teacherAllowedSubjects?.[0] || 'Belum Memilih');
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
      return true;
    });

  return { students: monitorList, cheatLogs };
}

export function buildQuestionAnalysis(
  filterSubject?: string,
  filterClass?: string,
  teacherAllowedSubjects?: string[],
  teacherAllowedClasses?: string[]
): QuestionAnalysisItem[] {
  const qRows = db
    .prepare('SELECT * FROM questions ORDER BY subject ASC, class_name ASC, created_at ASC')
    .all() as Array<Record<string, unknown>>;
  const questions = qRows.map(rowToQuestion).filter((q) => {
    if (filterSubject && q.subject !== filterSubject) return false;
    if (filterClass && q.className !== filterClass) return false;
    if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(q.subject)) return false;
    if (teacherAllowedClasses && !teacherAllowedClasses.includes(q.className)) return false;
    return true;
  });

  const attemptRows = db
    .prepare("SELECT * FROM exam_attempts WHERE status != 'in_progress'")
    .all() as Array<Record<string, unknown>>;
  const attempts = attemptRows.map(rowToAttempt);

  const counterByGroup = new Map<string, number>();

  return questions.map((q) => {
    const groupKey = `${q.subject}::${q.className}`;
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
      className: q.className,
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
  const teachers = (db.prepare("SELECT * FROM users WHERE role = 'teacher'").all() as Array<Record<string, unknown>>).map(
    rowToUser
  );
  const students = (db.prepare("SELECT * FROM users WHERE role = 'student'").all() as Array<Record<string, unknown>>).map(
    rowToUser
  );
  const questions = (db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>).map(rowToQuestion);
  const tokens = db.prepare('SELECT * FROM tokens').all() as Array<Record<string, unknown>>;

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
    const subj = String(tok.subject);
    const cls = String(tok.class_name);
    const isAct = Number(tok.is_active) === 1;
    const matchingQ = questions.filter((q) => q.subject === subj && q.className === cls);
    if (isAct && matchingQ.length === 0) {
      issues.push({
        id: `diag_token_empty_${String(tok.id)}`,
        severity: 'error',
        area: 'Guru > Bank Soal',
        message: `Token aktif "${String(tok.token)}" (${subj} · ${cls}) belum memiliki soal di Bank Soal. Siswa tidak dapat memulai tes sampai soal ditambahkan.`,
        fixAction: 'Tambahkan soal manual atau impor dari Word untuk mapel dan kelas tersebut.',
      });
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
    const hasActiveToken = tokens.some((tok) => Number(tok.is_active) === 1 && String(tok.class_name) === cls);
    if (!hasActiveToken) {
      issues.push({
        id: `diag_cls_notoken_${s.id}`,
        severity: 'warning',
        area: 'Guru > Token',
        message: `Kelas "${cls}" (diikuti murid "${s.fullName}") belum memiliki Token Mata Pelajaran yang aktif.`,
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
