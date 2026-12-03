import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CLASSES, DEFAULT_QUESTION_DURATION, DEFAULT_SUBJECTS } from '../src/types.js';
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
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
export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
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
export const TOKEN_LIFETIME_MS = 10 * 60 * 1000;
export function computeTokenExpiresAt(fromMs = Date.now()) {
    return new Date(fromMs + TOKEN_LIFETIME_MS).toISOString();
}
function ensureColumnMigrations() {
    const tokenCols = db.prepare('PRAGMA table_info(tokens)').all().map((c) => c.name);
    if (!tokenCols.includes('duration_minutes')) {
        db.exec('ALTER TABLE tokens ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60');
    }
    if (!tokenCols.includes('expires_at')) {
        db.exec("ALTER TABLE tokens ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
    }
    const attemptCols = db.prepare('PRAGMA table_info(exam_attempts)').all().map((c) => c.name);
    if (!attemptCols.includes('test_duration_seconds')) {
        db.exec('ALTER TABLE exam_attempts ADD COLUMN test_duration_seconds INTEGER NOT NULL DEFAULT 3600');
    }
    if (!attemptCols.includes('remaining_seconds')) {
        db.exec('ALTER TABLE exam_attempts ADD COLUMN remaining_seconds INTEGER NOT NULL DEFAULT 3600');
    }
    // Ensure existing tokens have valid 10-minute expiry if missing
    const missingExpRows = db
        .prepare("SELECT id FROM tokens WHERE expires_at IS NULL OR expires_at = ''")
        .all();
    if (missingExpRows.length > 0) {
        const exp = computeTokenExpiresAt();
        const stmt = db.prepare('UPDATE tokens SET expires_at = ? WHERE id = ?');
        for (const r of missingExpRows) {
            stmt.run(exp, r.id);
        }
    }
}
ensureColumnMigrations();
export function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}
export function verifyPassword(password, storedHash) {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex)
        return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length)
        return false;
    return crypto.timingSafeEqual(derived, keyBuf);
}
export function nowIso() {
    return new Date().toISOString();
}
export function genId(prefix) {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}
export function generateRandomStudentUsername() {
    for (let i = 0; i < 20; i++) {
        const code = `SBP-${crypto.randomInt(1000, 9999)}`;
        const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(code);
        if (!existing)
            return code;
    }
    return `SBP-${Date.now().toString().slice(-5)}`;
}
export function generateTokenCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 30; attempt++) {
        let code = '';
        for (let i = 0; i < 6; i++) {
            code += chars[crypto.randomInt(0, chars.length)];
        }
        const existing = db.prepare('SELECT id FROM tokens WHERE token = ?').get(code);
        if (!existing)
            return code;
    }
    return `TKA${crypto.randomInt(100, 999)}`;
}
export function rowToUser(row) {
    return {
        id: String(row.id),
        username: String(row.username),
        fullName: String(row.full_name),
        role: String(row.role),
        subjects: JSON.parse(String(row.subjects_json || '[]')),
        classes: JSON.parse(String(row.classes_json || '[]')),
        isActive: Number(row.is_active) === 1,
        createdAt: String(row.created_at),
    };
}
export function rowToQuestion(row) {
    return {
        id: String(row.id),
        teacherId: String(row.teacher_id),
        teacherName: row.teacher_name ? String(row.teacher_name) : undefined,
        subject: String(row.subject),
        className: String(row.class_name),
        type: String(row.type),
        promptHtml: String(row.prompt_html),
        chartConfig: row.chart_config_json ? JSON.parse(String(row.chart_config_json)) : null,
        options: JSON.parse(String(row.options_json || '[]')),
        correctKeys: JSON.parse(String(row.correct_keys_json || '[]')),
        bsStatements: JSON.parse(String(row.bs_statements_json || '[]')),
        matchingStatements: JSON.parse(String(row.matching_statements_json || '[]')),
        shortAnswerKey: String(row.short_answer_key || ''),
        essayKeywords: String(row.essay_keywords || ''),
        durationSeconds: Number(row.duration_seconds || 180),
        source: String(row.source || 'manual'),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
    };
}
export function rowToToken(row) {
    const expiresRaw = String(row.expires_at || '').trim();
    const isActive = Number(row.is_active) === 1;
    const expiresAt = expiresRaw || computeTokenExpiresAt();
    const expMs = new Date(expiresAt).getTime();
    const maxLifetimeSec = Math.floor(TOKEN_LIFETIME_MS / 1000);
    const remainingSeconds = !isActive
        ? 0
        : expMs && !Number.isNaN(expMs)
            ? Math.max(0, Math.min(maxLifetimeSec, Math.ceil((expMs - Date.now()) / 1000)))
            : maxLifetimeSec;
    return {
        id: String(row.id),
        token: String(row.token),
        teacherId: String(row.teacher_id),
        teacherName: row.teacher_name ? String(row.teacher_name) : undefined,
        subject: String(row.subject),
        className: String(row.class_name),
        isActive,
        durationMinutes: Math.max(1, Number(row.duration_minutes || 60)),
        expiresAt,
        remainingSeconds,
        createdAt: String(row.created_at),
        questionCount: row.question_count !== undefined ? Number(row.question_count || 0) : undefined,
    };
}
export function rotateExpiredTokensIfNeeded() {
    const rows = db
        .prepare('SELECT id, expires_at, is_active FROM tokens WHERE is_active = 1')
        .all();
    const nowMs = Date.now();
    let rotatedAny = false;
    for (const r of rows) {
        const expMs = r.expires_at ? new Date(r.expires_at).getTime() : 0;
        if (!expMs || Number.isNaN(expMs) || expMs <= nowMs) {
            const nextCode = generateTokenCode();
            const nextExp = computeTokenExpiresAt(nowMs);
            db.prepare('UPDATE tokens SET token = ?, expires_at = ? WHERE id = ?').run(nextCode, nextExp, r.id);
            rotatedAny = true;
        }
    }
    return rotatedAny;
}
export function rowToAttempt(row) {
    const questionTimers = JSON.parse(String(row.question_timers_json || '{}'));
    const legacySum = Object.values(questionTimers).reduce((a, b) => a + Math.max(0, Number(b) || 0), 0);
    const testDurationSeconds = Number(row.test_duration_seconds) > 0
        ? Number(row.test_duration_seconds)
        : legacySum > 0
            ? legacySum
            : 3600;
    const rawRem = row.remaining_seconds !== undefined && row.remaining_seconds !== null
        ? Number(row.remaining_seconds)
        : legacySum > 0
            ? legacySum
            : testDurationSeconds;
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
        status: String(row.status),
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
    };
}
export function sanitizeQuestionForStudent(q, optionOrder) {
    let orderedOptions = q.options;
    if (optionOrder && optionOrder.length > 0) {
        const map = new Map(q.options.map((o) => [o.id, o]));
        orderedOptions = optionOrder.map((id) => map.get(id)).filter((x) => Boolean(x));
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
export function computeAutoScoreRatio(question, answer) {
    if (!answer)
        return 0;
    if (question.type === 'PG') {
        const selected = answer.selectedKeys?.[0];
        if (!selected)
            return 0;
        return question.correctKeys.includes(selected) ? 1 : 0;
    }
    if (question.type === 'PGK') {
        const selected = Array.from(new Set(answer.selectedKeys || []));
        if (selected.length === 0)
            return 0;
        const correctSet = new Set(question.correctKeys);
        let hits = 0;
        let wrongs = 0;
        for (const key of selected) {
            if (correctSet.has(key))
                hits++;
            else
                wrongs++;
        }
        const totalCorrect = Math.max(1, question.correctKeys.length);
        return Math.max(0, Number(((hits - wrongs * 0.5) / totalCorrect).toFixed(4)));
    }
    if (question.type === 'BS') {
        const map = answer.bsAnswers || {};
        if (question.bsStatements.length === 0)
            return 0;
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
        if (question.matchingStatements.length === 0)
            return 0;
        let correct = 0;
        const usedOptionIds = new Set();
        for (const st of question.matchingStatements) {
            const chosen = map[st.id];
            if (!chosen)
                continue;
            // Prevent duplicate pairing exploit: one option may only be paired once per question
            if (usedOptionIds.has(chosen))
                continue;
            usedOptionIds.add(chosen);
            if (chosen === st.correctOptionId) {
                correct++;
            }
        }
        return Number((correct / question.matchingStatements.length).toFixed(4));
    }
    if (question.type === 'ISIAN') {
        const raw = (answer.textAnswer || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (!raw)
            return 0;
        const accepted = question.shortAnswerKey
            .split(/[|;]/)
            .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
            .filter(Boolean);
        return accepted.includes(raw) ? 1 : 0;
    }
    if (question.type === 'URAIAN') {
        const raw = (answer.textAnswer || '').trim().toLowerCase();
        if (!raw)
            return 0;
        const keywords = question.essayKeywords
            .split(/[,;|]/)
            .map((k) => k.trim().toLowerCase())
            .filter(Boolean);
        if (keywords.length === 0) {
            return raw.length >= 15 ? 1 : 0.5;
        }
        let matched = 0;
        for (const kw of keywords) {
            if (raw.includes(kw))
                matched++;
        }
        return Number((matched / keywords.length).toFixed(4));
    }
    return 0;
}
export function recalculateAttemptScore(attempt, questionMap) {
    const totalQuestions = attempt.questionOrder.length;
    if (totalQuestions === 0)
        return 0;
    let sumRatio = 0;
    for (const qId of attempt.questionOrder) {
        const rec = attempt.answers[qId];
        if (!rec)
            continue;
        const q = questionMap.get(qId);
        const ratio = typeof rec.manualScoreRatio === 'number'
            ? Math.max(0, Math.min(1, rec.manualScoreRatio))
            : q
                ? computeAutoScoreRatio(q, rec)
                : rec.autoScoreRatio || 0;
        sumRatio += ratio;
    }
    return Number(((sumRatio / totalQuestions) * 100).toFixed(2));
}
export function getAttemptLabel(attemptNumber) {
    if (attemptNumber <= 1)
        return 'Nilai Murni';
    return `Remedial ${attemptNumber - 1}`;
}
export function shuffleArray(items) {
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
    const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
    if (!existingAdmin) {
        const ts = nowIso();
        db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'admin', '[]', '[]', 1, ?)`).run('usr_admin_1', adminUsername, hashPassword(adminPassword), 'Administrator & Operator Sekolah', ts);
    }
    else if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()) {
        db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run(adminUsername, hashPassword(process.env.ADMIN_PASSWORD.trim()), existingAdmin.id);
    }
    const existingInst = db
        .prepare("SELECT value FROM system_meta WHERE key = 'db_instance_id'")
        .get();
    if (!existingInst) {
        db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('db_instance_id', ?)").run(genId('dbinst'));
        db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('runtime_mutations', '0')").run();
    }
    const snapshotLoaded = hydrateFromSeedSnapshotIfPresent();
    const seedDoneRow = db
        .prepare("SELECT value FROM system_meta WHERE key = 'initial_seed_done'")
        .get();
    if (!seedDoneRow && !snapshotLoaded) {
        db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('initial_seed_done', '1')").run();
        const userCountRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
        if (userCountRow.cnt <= 1) {
            const ts = nowIso();
            const teacherId = 'usr_guru_ekonomi';
            db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
       VALUES (?, ?, ?, ?, 'teacher', ?, ?, 1, ?)`).run(teacherId, 'guru_ekonomi', hashPassword('Guru123'), 'Guru Ekonomi SMAN 1 Batudaa Pantai', JSON.stringify(['Ekonomi', 'Akuntansi']), JSON.stringify(['XI-IPS-1', 'XII-IPS-1']), ts);
            const sampleStudents = [
                { id: 'usr_murid_1', username: 'SBP-1042', name: 'Aulia Rahmawati', cls: 'XI-IPS-1' },
                { id: 'usr_murid_2', username: 'SBP-2085', name: 'Mohamad Rizky Pakaya', cls: 'XI-IPS-1' },
                { id: 'usr_murid_3', username: 'SBP-3197', name: 'Siti Nurhaliza Daud', cls: 'XI-IPS-1' },
            ];
            for (const s of sampleStudents) {
                db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
         VALUES (?, ?, ?, ?, 'student', '[]', ?, 1, ?)`).run(s.id, s.username, hashPassword('Murid123'), s.name, JSON.stringify([s.cls]), ts);
            }
            // Seed 1 active token for Ekonomi XI-IPS-1
            db.prepare(`INSERT INTO tokens (id, token, teacher_id, subject, class_name, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`).run('tok_eko_1', 'EKO101', teacherId, 'Ekonomi', 'XI-IPS-1', ts);
            // Seed 6 TKA-style Ekonomi questions covering all 6 question types
            const sampleQuestions = [
                {
                    id: 'q_eko_pg_1',
                    teacherId,
                    subject: 'Ekonomi',
                    className: 'XI-IPS-1',
                    type: 'PG',
                    promptHtml: '<p style="text-align: justify;">Perhatikan grafik keseimbangan pasar komoditas beras di Gorontalo berikut ini. Diketahui fungsi permintaan $Q_d = 120 - 2P$ dan fungsi penawaran $Q_s = -30 + 3P$. Jika pemerintah menetapkan harga dasar sebesar Rp35.000/kg, maka dampak yang paling tepat terjadi pada pasar adalah...</p>',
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
                    promptHtml: '<p style="text-align: justify;">Bank Indonesia menjalankan kebijakan moneter kontraktif untuk mengendalikan laju inflasi yang melebihi target tahunan. Manakah <strong>3 (tiga) instrumen</strong> kebijakan moneter kontraktif yang tepat untuk mengurangi jumlah uang beredar ($M_s$) di masyarakat?</p>',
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
                    promptHtml: '<p style="text-align: justify;">Cermati tabel data Pendapatan Nasional Negara X (dalam miliar rupiah) berikut:</p><table><thead><tr><th>Komponen Ekonomi</th><th>Nilai (Miliar Rp)</th></tr></thead><tbody><tr><td>Produk Domestik Bruto (PDB)</td><td>4.500</td></tr><tr><td>Pendapatan Faktor Neto Luar Negeri</td><td>-250</td></tr><tr><td>Penyusutan Barang Modal</td><td>150</td></tr><tr><td>Pajak Tidak Langsung</td><td>200</td></tr></tbody></table><p style="text-align: justify;">Tentukan kebenaran setiap pernyataan berikut berdasarkan tabel di atas!</p>',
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
                    promptHtml: '<p style="text-align: justify;">Pasangkan setiap konsep elastisitas permintaan di sebelah kiri dengan koefisien atau karakteristik yang sesuai di sebelah kanan!</p>',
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
                    promptHtml: '<p style="text-align: justify;">Harga jeruk naik dari Rp10.000/kg menjadi Rp12.000/kg, sehingga jumlah permintaan turun dari 50 kg menjadi 40 kg. Hitunglah besarnya koefisien elastisitas harga permintaan ($|E_d|$) secara absolut!</p><p><em>Rumus:</em> $|E_d| = \\left|\\frac{\\Delta Q}{\\Delta P} \\times \\frac{P_1}{Q_1}\\right|$</p>',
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
                    promptHtml: '<p style="text-align: justify;">Wilayah pesisir Kecamatan Batudaa Pantai memiliki potensi besar pada sektor perikanan tangkap dan pariwisata bahari. Analisislah <strong>dua masalah pokok ekonomi modern</strong> (<em>What</em> dan <em>For Whom</em>) yang perlu dipecahkan oleh pelaku UMKM nelayan setempat agar usaha mereka berdaya saing!</p>',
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
                insertQ.run(q.id, q.teacherId, q.subject, q.className, q.type, q.promptHtml, q.chartConfig ? JSON.stringify(q.chartConfig) : null, JSON.stringify(q.options), JSON.stringify(q.correctKeys), JSON.stringify(q.bsStatements), JSON.stringify(q.matchingStatements), q.shortAnswerKey, q.essayKeywords, q.durationSeconds, q.source, ts, ts);
            }
            syncDevSnapshotIfApplicable({ incrementMutation: false });
        }
    }
    else if (snapshotLoaded) {
        db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('initial_seed_done', '1')").run();
    }
    getClassList();
    getSubjectList();
}
export function getClassList() {
    const row = db
        .prepare("SELECT value FROM system_meta WHERE key = 'class_list'")
        .get();
    if (row) {
        try {
            const arr = JSON.parse(row.value);
            if (Array.isArray(arr)) {
                return Array.from(new Set(arr.map((x) => String(x).trim()).filter(Boolean)));
            }
        }
        catch {
            // fall through to re-init
        }
    }
    const initialSet = new Set(DEFAULT_CLASSES);
    const uRows = db.prepare('SELECT classes_json FROM users').all();
    for (const u of uRows) {
        try {
            const clsArr = JSON.parse(u.classes_json || '[]');
            if (Array.isArray(clsArr)) {
                clsArr.forEach((c) => {
                    const t = String(c).trim();
                    if (t)
                        initialSet.add(t);
                });
            }
        }
        catch {
            // ignore
        }
    }
    const qCls = db.prepare('SELECT DISTINCT class_name FROM questions').all();
    for (const r of qCls) {
        const t = String(r.class_name || '').trim();
        if (t)
            initialSet.add(t);
    }
    const tCls = db.prepare('SELECT DISTINCT class_name FROM tokens').all();
    for (const r of tCls) {
        const t = String(r.class_name || '').trim();
        if (t)
            initialSet.add(t);
    }
    const list = Array.from(initialSet);
    saveClassList(list);
    return list;
}
export function saveClassList(classes) {
    const clean = Array.from(new Set(classes.map((c) => String(c).trim()).filter(Boolean)));
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('class_list', ?)").run(JSON.stringify(clean));
    return clean;
}
export function addClassGlobally(name, actor) {
    const cleanName = name.trim();
    if (!cleanName)
        throw new Error('Nama kelas tidak boleh kosong.');
    const list = getClassList();
    if (!list.includes(cleanName)) {
        list.push(cleanName);
        saveClassList(list);
    }
    if (actor && actor.role === 'teacher') {
        const uRow = db.prepare('SELECT classes_json FROM users WHERE id = ?').get(actor.id);
        if (uRow) {
            const existing = JSON.parse(uRow.classes_json || '[]');
            if (!existing.includes(cleanName)) {
                const next = [...existing, cleanName];
                db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), actor.id);
            }
        }
    }
    return getClassList();
}
export function renameClassGlobally(oldName, newName) {
    const oldTrim = oldName.trim();
    const newTrim = newName.trim();
    if (!oldTrim || !newTrim)
        throw new Error('Nama kelas lama dan baru wajib diisi.');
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
        if (!replaced.includes(newTrim))
            replaced.push(newTrim);
        saveClassList(replaced);
        const uRows = db.prepare('SELECT id, classes_json FROM users').all();
        for (const u of uRows) {
            const arr = JSON.parse(u.classes_json || '[]');
            if (arr.includes(oldTrim)) {
                const next = Array.from(new Set(arr.map((c) => (c === oldTrim ? newTrim : c))));
                db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
                updatedUsers++;
            }
        }
        const qRes = db.prepare('UPDATE questions SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);
        updatedQuestions = Number(qRes.changes || 0);
        const oldTokens = db
            .prepare('SELECT id, subject FROM tokens WHERE class_name = ?')
            .all(oldTrim);
        for (const tok of oldTokens) {
            const conflict = db
                .prepare('SELECT id FROM tokens WHERE subject = ? AND class_name = ? AND id != ?')
                .get(tok.subject, newTrim, tok.id);
            if (conflict) {
                db.prepare('DELETE FROM tokens WHERE id = ?').run(tok.id);
            }
            else {
                db.prepare('UPDATE tokens SET class_name = ? WHERE id = ?').run(newTrim, tok.id);
            }
            updatedTokens++;
        }
        db.prepare('UPDATE exam_attempts SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);
        db.prepare('UPDATE cheat_logs SET class_name = ? WHERE class_name = ?').run(newTrim, oldTrim);
        db.exec('COMMIT');
    }
    catch (err) {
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
export function deleteClassGlobally(name) {
    const cleanName = name.trim();
    if (!cleanName)
        throw new Error('Nama kelas wajib diisi.');
    const deletedTokenIds = [];
    const deletedQuestionIds = [];
    db.exec('BEGIN');
    try {
        const current = getClassList();
        saveClassList(current.filter((c) => c !== cleanName));
        const uRows = db.prepare('SELECT id, classes_json FROM users').all();
        for (const u of uRows) {
            const arr = JSON.parse(u.classes_json || '[]');
            if (arr.includes(cleanName)) {
                const next = arr.filter((c) => c !== cleanName);
                db.prepare('UPDATE users SET classes_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
            }
        }
        const tokRows = db.prepare('SELECT id FROM tokens WHERE class_name = ?').all(cleanName);
        for (const r of tokRows)
            deletedTokenIds.push(r.id);
        db.prepare('DELETE FROM tokens WHERE class_name = ?').run(cleanName);
        const qRows = db.prepare('SELECT id FROM questions WHERE class_name = ?').all(cleanName);
        for (const r of qRows)
            deletedQuestionIds.push(r.id);
        db.prepare('DELETE FROM questions WHERE class_name = ?').run(cleanName);
        db.exec('COMMIT');
    }
    catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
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
export function getSubjectList() {
    const row = db
        .prepare("SELECT value FROM system_meta WHERE key = 'subject_list'")
        .get();
    if (row) {
        try {
            const arr = JSON.parse(row.value);
            if (Array.isArray(arr)) {
                return Array.from(new Set(arr.map((x) => String(x).trim()).filter(Boolean)));
            }
        }
        catch {
            // fall through to re-init
        }
    }
    const initialSet = new Set(DEFAULT_SUBJECTS);
    const uRows = db.prepare('SELECT subjects_json FROM users').all();
    for (const u of uRows) {
        try {
            const subjArr = JSON.parse(u.subjects_json || '[]');
            if (Array.isArray(subjArr)) {
                subjArr.forEach((s) => {
                    const t = String(s).trim();
                    if (t)
                        initialSet.add(t);
                });
            }
        }
        catch {
            // ignore
        }
    }
    const qSubj = db.prepare('SELECT DISTINCT subject FROM questions').all();
    for (const r of qSubj) {
        const t = String(r.subject || '').trim();
        if (t)
            initialSet.add(t);
    }
    const tSubj = db.prepare('SELECT DISTINCT subject FROM tokens').all();
    for (const r of tSubj) {
        const t = String(r.subject || '').trim();
        if (t)
            initialSet.add(t);
    }
    const list = Array.from(initialSet);
    saveSubjectList(list);
    return list;
}
export function saveSubjectList(subjects) {
    const clean = Array.from(new Set(subjects.map((s) => String(s).trim()).filter(Boolean)));
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('subject_list', ?)").run(JSON.stringify(clean));
    return clean;
}
export function addSubjectGlobally(name, actor) {
    const cleanName = name.trim();
    if (!cleanName)
        throw new Error('Nama mata pelajaran tidak boleh kosong.');
    const list = getSubjectList();
    if (!list.includes(cleanName)) {
        list.push(cleanName);
        saveSubjectList(list);
    }
    if (actor && actor.role === 'teacher') {
        const uRow = db.prepare('SELECT subjects_json FROM users WHERE id = ?').get(actor.id);
        if (uRow) {
            const existing = JSON.parse(uRow.subjects_json || '[]');
            if (!existing.includes(cleanName)) {
                const next = [...existing, cleanName];
                db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), actor.id);
            }
        }
    }
    return getSubjectList();
}
export function renameSubjectGlobally(oldName, newName) {
    const oldTrim = oldName.trim();
    const newTrim = newName.trim();
    if (!oldTrim || !newTrim)
        throw new Error('Nama mata pelajaran lama dan baru wajib diisi.');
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
        if (!replaced.includes(newTrim))
            replaced.push(newTrim);
        saveSubjectList(replaced);
        const uRows = db.prepare('SELECT id, subjects_json FROM users').all();
        for (const u of uRows) {
            const arr = JSON.parse(u.subjects_json || '[]');
            if (arr.includes(oldTrim)) {
                const next = Array.from(new Set(arr.map((s) => (s === oldTrim ? newTrim : s))));
                db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
                updatedUsers++;
            }
        }
        const qRes = db.prepare('UPDATE questions SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
        updatedQuestions = Number(qRes.changes || 0);
        const oldTokens = db
            .prepare('SELECT id, class_name FROM tokens WHERE subject = ?')
            .all(oldTrim);
        for (const tok of oldTokens) {
            const conflict = db
                .prepare('SELECT id FROM tokens WHERE subject = ? AND class_name = ? AND id != ?')
                .get(newTrim, tok.class_name, tok.id);
            if (conflict) {
                db.prepare('DELETE FROM tokens WHERE id = ?').run(tok.id);
            }
            else {
                db.prepare('UPDATE tokens SET subject = ? WHERE id = ?').run(newTrim, tok.id);
            }
            updatedTokens++;
        }
        db.prepare('UPDATE exam_attempts SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
        db.prepare('UPDATE cheat_logs SET subject = ? WHERE subject = ?').run(newTrim, oldTrim);
        db.exec('COMMIT');
    }
    catch (err) {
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
export function deleteSubjectGlobally(name) {
    const cleanName = name.trim();
    if (!cleanName)
        throw new Error('Nama mata pelajaran wajib diisi.');
    const deletedTokenIds = [];
    const deletedQuestionIds = [];
    db.exec('BEGIN');
    try {
        const current = getSubjectList();
        saveSubjectList(current.filter((s) => s !== cleanName));
        const uRows = db.prepare('SELECT id, subjects_json FROM users').all();
        for (const u of uRows) {
            const arr = JSON.parse(u.subjects_json || '[]');
            if (arr.includes(cleanName)) {
                const next = arr.filter((s) => s !== cleanName);
                db.prepare('UPDATE users SET subjects_json = ? WHERE id = ?').run(JSON.stringify(next), u.id);
            }
        }
        const tokRows = db.prepare('SELECT id FROM tokens WHERE subject = ?').all(cleanName);
        for (const r of tokRows)
            deletedTokenIds.push(r.id);
        db.prepare('DELETE FROM tokens WHERE subject = ?').run(cleanName);
        const qRows = db.prepare('SELECT id FROM questions WHERE subject = ?').all(cleanName);
        for (const r of qRows)
            deletedQuestionIds.push(r.id);
        db.prepare('DELETE FROM questions WHERE subject = ?').run(cleanName);
        db.exec('COMMIT');
    }
    catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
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
export function getDbInstanceMeta() {
    const instRow = db
        .prepare("SELECT value FROM system_meta WHERE key = 'db_instance_id'")
        .get();
    const mutRow = db
        .prepare("SELECT value FROM system_meta WHERE key = 'runtime_mutations'")
        .get();
    return {
        dbInstanceId: instRow?.value || 'unknown',
        runtimeMutations: Number(mutRow?.value || 0),
        isServerless: IS_SERVERLESS,
        hasSessionSecret: Boolean((process.env.SESSION_SECRET || '').trim()),
    };
}
export function getDeletedSeedIds() {
    const row = db
        .prepare("SELECT value FROM system_meta WHERE key = 'deleted_seed_ids'")
        .get();
    if (!row)
        return new Set();
    try {
        const arr = JSON.parse(row.value);
        return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
    }
    catch {
        return new Set();
    }
}
function saveDeletedSeedIds(ids) {
    db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('deleted_seed_ids', ?)").run(JSON.stringify(Array.from(ids)));
}
export function buildPortableSnapshot(scope) {
    const meta = getDbInstanceMeta();
    const isTeacher = scope?.role === 'teacher';
    const allowedSubj = new Set(scope?.subjects || []);
    const allowedCls = new Set(scope?.classes || []);
    const userRows = isTeacher
        ? db.prepare("SELECT * FROM users WHERE role = 'student' ORDER BY created_at ASC").all()
        : db.prepare("SELECT * FROM users WHERE role != 'admin' ORDER BY role ASC, created_at ASC").all();
    const users = userRows.map(rowToUser);
    const tokenRows = db.prepare('SELECT * FROM tokens ORDER BY created_at ASC').all();
    let tokens = tokenRows.map((r) => rowToToken(r));
    if (isTeacher) {
        tokens = tokens.filter((t) => allowedSubj.has(t.subject) && allowedCls.has(t.className));
    }
    const qRows = db.prepare('SELECT * FROM questions ORDER BY created_at ASC').all();
    let questions = qRows.map(rowToQuestion);
    if (isTeacher) {
        questions = questions.filter((q) => allowedSubj.has(q.subject) && allowedCls.has(q.className));
    }
    const attRows = db.prepare('SELECT * FROM exam_attempts ORDER BY started_at ASC').all();
    let examAttempts = attRows.map(rowToAttempt);
    if (isTeacher) {
        examAttempts = examAttempts.filter((a) => allowedSubj.has(a.subject) && allowedCls.has(a.className));
    }
    const cheatRows = db.prepare('SELECT * FROM cheat_logs ORDER BY created_at ASC').all();
    let cheatLogs = cheatRows.map((r) => ({
        id: String(r.id),
        attemptId: String(r.attempt_id),
        studentId: String(r.student_id),
        studentName: String(r.student_name),
        className: String(r.class_name),
        subject: String(r.subject),
        eventType: String(r.event_type),
        detail: String(r.detail),
        questionNumber: Number(r.question_number || 1),
        deviceType: String(r.device_type || 'Desktop'),
        createdAt: String(r.created_at),
    }));
    if (isTeacher) {
        cheatLogs = cheatLogs.filter((c) => allowedSubj.has(c.subject) && allowedCls.has(c.className));
    }
    return {
        formatVersion: 1,
        exportedAt: nowIso(),
        dbInstanceId: meta.dbInstanceId,
        runtimeMutations: meta.runtimeMutations,
        classes: getClassList(),
        subjects: getSubjectList(),
        users,
        tokens,
        questions,
        examAttempts,
        cheatLogs,
        deletedIds: isTeacher ? [] : Array.from(getDeletedSeedIds()),
    };
}
export function mergeSnapshotIntoDb(snapshot, options) {
    const respectLocalDeletes = options?.respectLocalDeletes !== false;
    const allowOverwrite = options?.allowOverwrite === true;
    const deletedSet = respectLocalDeletes ? getDeletedSeedIds() : new Set();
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
                .get();
            if (!existingClassRow) {
                saveClassList(snapshot.classes);
            }
            else if (!respectLocalDeletes) {
                const mergedCls = Array.from(new Set([...getClassList(), ...snapshot.classes.map(String)]));
                saveClassList(mergedCls);
            }
        }
        if (Array.isArray(snapshot.subjects) && snapshot.subjects.length > 0) {
            const existingSubjRow = db
                .prepare("SELECT value FROM system_meta WHERE key = 'subject_list'")
                .get();
            if (!existingSubjRow) {
                saveSubjectList(snapshot.subjects);
            }
            else if (!respectLocalDeletes) {
                const mergedSubj = Array.from(new Set([...getSubjectList(), ...snapshot.subjects.map(String)]));
                saveSubjectList(mergedSubj);
            }
        }
        const rawUsers = Array.isArray(snapshot.users) ? snapshot.users : [];
        for (const u of rawUsers) {
            if (!u || !u.id || !u.username || !u.fullName)
                continue;
            if (u.role !== 'teacher' && u.role !== 'student')
                continue;
            if (isTeacher && u.role !== 'student')
                continue;
            if (deletedSet.has(String(u.id)))
                continue;
            const existing = db.prepare('SELECT id FROM users WHERE id = ? OR lower(username) = lower(?)').get(String(u.id), String(u.username));
            if (!existing) {
                db.prepare(`INSERT INTO users (id, username, password_hash, full_name, role, subjects_json, classes_json, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(u.id), String(u.username), u.role === 'teacher' ? teacherDefaultHash : studentDefaultHash, String(u.fullName), u.role, JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []), JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []), u.isActive === false ? 0 : 1, String(u.createdAt || nowIso()));
                usersAdded++;
            }
            else if (allowOverwrite && existing.id === String(u.id)) {
                db.prepare(`UPDATE users SET full_name = ?, subjects_json = ?, classes_json = ?, is_active = ? WHERE id = ? AND role != 'admin'`).run(String(u.fullName), JSON.stringify(Array.isArray(u.subjects) ? u.subjects.map(String) : []), JSON.stringify(Array.isArray(u.classes) ? u.classes.map(String) : []), u.isActive === false ? 0 : 1, String(u.id));
            }
        }
        const resolveTeacherId = (candidate) => {
            const row = db.prepare('SELECT id FROM users WHERE id = ?').get(candidate);
            if (row)
                return row.id;
            const fb = db.prepare('SELECT id FROM users WHERE id = ?').get(fallbackTeacherId);
            if (fb)
                return fb.id;
            const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
            return admin.id;
        };
        const rawTokens = Array.isArray(snapshot.tokens) ? snapshot.tokens : [];
        for (const t of rawTokens) {
            if (!t || !t.id || !t.token || !t.subject || !t.className)
                continue;
            if (deletedSet.has(String(t.id)))
                continue;
            if (isTeacher && (!allowedSubj.has(String(t.subject)) || !allowedCls.has(String(t.className))))
                continue;
            const existing = db.prepare('SELECT id FROM tokens WHERE id = ? OR token = ?').get(String(t.id), String(t.token));
            if (!existing) {
                db.prepare(`INSERT INTO tokens (id, token, teacher_id, subject, class_name, is_active, duration_minutes, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(t.id), String(t.token), resolveTeacherId(String(t.teacherId || fallbackTeacherId)), String(t.subject), String(t.className), t.isActive === false ? 0 : 1, Math.max(1, Number(t.durationMinutes || 60)), String(t.expiresAt || computeTokenExpiresAt()), String(t.createdAt || nowIso()));
                tokensAdded++;
            }
            else if (allowOverwrite && existing.id === String(t.id)) {
                db.prepare('UPDATE tokens SET is_active = ?, duration_minutes = ?, expires_at = ? WHERE id = ?').run(t.isActive === false ? 0 : 1, Math.max(1, Number(t.durationMinutes || 60)), String(t.expiresAt || computeTokenExpiresAt()), String(t.id));
            }
        }
        const rawQuestions = Array.isArray(snapshot.questions) ? snapshot.questions : [];
        for (const q of rawQuestions) {
            if (!q || !q.id || !q.subject || !q.className || !q.promptHtml)
                continue;
            if (deletedSet.has(String(q.id)))
                continue;
            if (isTeacher && (!allowedSubj.has(String(q.subject)) || !allowedCls.has(String(q.className))))
                continue;
            const existing = db.prepare('SELECT id FROM questions WHERE id = ?').get(String(q.id));
            if (!existing) {
                db.prepare(`INSERT INTO questions (
            id, teacher_id, subject, class_name, type, prompt_html, chart_config_json,
            options_json, correct_keys_json, bs_statements_json, matching_statements_json,
            short_answer_key, essay_keywords, duration_seconds, source, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(q.id), resolveTeacherId(String(q.teacherId || fallbackTeacherId)), String(q.subject), String(q.className), String(q.type || 'PG'), String(q.promptHtml), q.chartConfig ? JSON.stringify(q.chartConfig) : null, JSON.stringify(Array.isArray(q.options) ? q.options : []), JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []), JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []), JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []), String(q.shortAnswerKey || ''), String(q.essayKeywords || ''), Number(q.durationSeconds || 180), q.source === 'word' ? 'word' : 'manual', String(q.createdAt || nowIso()), String(q.updatedAt || nowIso()));
                questionsAdded++;
            }
            else if (allowOverwrite) {
                db.prepare(`UPDATE questions SET
            subject = ?, class_name = ?, type = ?, prompt_html = ?, chart_config_json = ?,
            options_json = ?, correct_keys_json = ?, bs_statements_json = ?, matching_statements_json = ?,
            short_answer_key = ?, essay_keywords = ?, duration_seconds = ?, updated_at = ?
           WHERE id = ?`).run(String(q.subject), String(q.className), String(q.type || 'PG'), String(q.promptHtml), q.chartConfig ? JSON.stringify(q.chartConfig) : null, JSON.stringify(Array.isArray(q.options) ? q.options : []), JSON.stringify(Array.isArray(q.correctKeys) ? q.correctKeys : []), JSON.stringify(Array.isArray(q.bsStatements) ? q.bsStatements : []), JSON.stringify(Array.isArray(q.matchingStatements) ? q.matchingStatements : []), String(q.shortAnswerKey || ''), String(q.essayKeywords || ''), Number(q.durationSeconds || 180), String(q.updatedAt || nowIso()), String(q.id));
            }
        }
        const rawAttempts = Array.isArray(snapshot.examAttempts) ? snapshot.examAttempts : [];
        for (const a of rawAttempts) {
            if (!a || !a.id || !a.studentId || !a.subject || !a.className)
                continue;
            if (deletedSet.has(String(a.id)))
                continue;
            if (isTeacher && (!allowedSubj.has(String(a.subject)) || !allowedCls.has(String(a.className))))
                continue;
            const studentExists = db.prepare('SELECT id FROM users WHERE id = ?').get(String(a.studentId));
            if (!studentExists)
                continue;
            const existing = db.prepare('SELECT id FROM exam_attempts WHERE id = ?').get(String(a.id));
            if (!existing) {
                db.prepare(`INSERT INTO exam_attempts (
            id, student_id, student_username, student_name, class_name, absent_number,
            token_id, token_code, teacher_id, subject, attempt_number, attempt_label,
            status, question_order_json, option_orders_json, current_question_index,
            question_timers_json, test_duration_seconds, remaining_seconds, answers_json, cheat_count, score, device_type,
            started_at, finished_at, last_heartbeat_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(a.id), String(a.studentId), String(a.studentUsername || ''), String(a.studentName || ''), String(a.className), String(a.absentNumber || ''), String(a.tokenId || ''), String(a.tokenCode || ''), resolveTeacherId(String(a.teacherId || fallbackTeacherId)), String(a.subject), Number(a.attemptNumber || 1), String(a.attemptLabel || 'Nilai Murni'), String(a.status || 'completed'), JSON.stringify(Array.isArray(a.questionOrder) ? a.questionOrder : []), JSON.stringify(a.optionOrders && typeof a.optionOrders === 'object' ? a.optionOrders : {}), Number(a.currentQuestionIndex || 0), JSON.stringify(a.questionTimers && typeof a.questionTimers === 'object' ? a.questionTimers : {}), Math.max(60, Number(a.testDurationSeconds || 3600)), Math.max(0, Number(a.remainingSeconds ?? a.testDurationSeconds ?? 3600)), JSON.stringify(a.answers && typeof a.answers === 'object' ? a.answers : {}), Number(a.cheatCount || 0), Number(a.score || 0), String(a.deviceType || 'Desktop'), String(a.startedAt || nowIso()), a.finishedAt ? String(a.finishedAt) : null, String(a.lastHeartbeatAt || nowIso()));
                attemptsAdded++;
            }
        }
        const rawLogs = Array.isArray(snapshot.cheatLogs) ? snapshot.cheatLogs : [];
        for (const c of rawLogs) {
            if (!c || !c.id || !c.attemptId)
                continue;
            if (isTeacher && (!allowedSubj.has(String(c.subject)) || !allowedCls.has(String(c.className))))
                continue;
            const existing = db.prepare('SELECT id FROM cheat_logs WHERE id = ?').get(String(c.id));
            if (!existing) {
                db.prepare(`INSERT INTO cheat_logs (
            id, attempt_id, student_id, student_name, class_name, subject,
            event_type, detail, question_number, device_type, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(String(c.id), String(c.attemptId), String(c.studentId || ''), String(c.studentName || ''), String(c.className || ''), String(c.subject || ''), String(c.eventType || 'TAB_SWITCH'), String(c.detail || ''), Number(c.questionNumber || 1), String(c.deviceType || 'Desktop'), String(c.createdAt || nowIso()));
                cheatLogsAdded++;
            }
        }
        db.exec('COMMIT');
        if (!respectLocalDeletes) {
            const currentDeleted = getDeletedSeedIds();
            let changed = false;
            for (const u of rawUsers)
                if (u?.id && currentDeleted.delete(String(u.id)))
                    changed = true;
            for (const t of rawTokens)
                if (t?.id && currentDeleted.delete(String(t.id)))
                    changed = true;
            for (const q of rawQuestions)
                if (q?.id && currentDeleted.delete(String(q.id)))
                    changed = true;
            for (const a of rawAttempts)
                if (a?.id && currentDeleted.delete(String(a.id)))
                    changed = true;
            if (changed)
                saveDeletedSeedIds(currentDeleted);
        }
    }
    catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
    return { usersAdded, tokensAdded, questionsAdded, attemptsAdded, cheatLogsAdded };
}
function hydrateFromSeedSnapshotIfPresent() {
    const resolvedSnapshotPath = SNAPSHOT_CANDIDATES.find((candidate) => fs.existsSync(candidate));
    if (!resolvedSnapshotPath)
        return false;
    try {
        const raw = fs.readFileSync(resolvedSnapshotPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object')
            return false;
        mergeSnapshotIntoDb(parsed, {
            respectLocalDeletes: true,
            allowOverwrite: false,
            fallbackTeacherId: 'usr_admin_1',
        });
        return true;
    }
    catch (err) {
        console.warn('Gagal membaca seedSnapshot.json:', err);
        return false;
    }
}
export function syncDevSnapshotIfApplicable(options) {
    if (options?.deletedId) {
        const deleted = getDeletedSeedIds();
        deleted.add(options.deletedId);
        saveDeletedSeedIds(deleted);
    }
    if (options?.incrementMutation !== false) {
        const meta = getDbInstanceMeta();
        db.prepare("INSERT OR REPLACE INTO system_meta (key, value) VALUES ('runtime_mutations', ?)").run(String(meta.runtimeMutations + 1));
    }
    // Persist snapshot into server/seedSnapshot.json in Development mode so Deploy/Update includes all inputted data
    if (!IS_SERVERLESS && process.env.NODE_ENV !== 'production') {
        try {
            const snap = buildPortableSnapshot();
            const tmpPath = `${SNAPSHOT_PATH}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(snap, null, 2), 'utf8');
            fs.renameSync(tmpPath, SNAPSHOT_PATH);
        }
        catch {
            // Ignore if filesystem is read-only
        }
    }
}
export function buildLiveMonitorData(onlineStudentIds, filterSubject, filterClass, teacherAllowedSubjects, teacherAllowedClasses) {
    const studentRows = db
        .prepare("SELECT * FROM users WHERE role = 'student' AND is_active = 1 ORDER BY full_name ASC")
        .all();
    const attemptRows = db
        .prepare('SELECT * FROM exam_attempts ORDER BY attempt_number DESC, last_heartbeat_at DESC')
        .all();
    const tokenRows = db
        .prepare('SELECT * FROM tokens WHERE is_active = 1')
        .all();
    const qCountByScope = new Map();
    const qCounts = db
        .prepare('SELECT subject, class_name, COUNT(*) as cnt FROM questions GROUP BY subject, class_name')
        .all();
    for (const r of qCounts) {
        qCountByScope.set(`${r.subject}::${r.class_name}`, r.cnt);
    }
    const activeSubjectForClass = new Map();
    for (const t of tokenRows) {
        const cls = String(t.class_name);
        const subj = String(t.subject);
        if (filterSubject && subj !== filterSubject)
            continue;
        if (!activeSubjectForClass.has(cls))
            activeSubjectForClass.set(cls, subj);
    }
    // Group latest attempt per (studentId, subject) so multi-subject students are never overwritten
    const attemptsByStudent = new Map();
    for (const r of attemptRows) {
        const att = rowToAttempt(r);
        if (filterSubject && att.subject !== filterSubject)
            continue;
        if (filterClass && att.className !== filterClass)
            continue;
        if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(att.subject))
            continue;
        if (teacherAllowedClasses && !teacherAllowedClasses.includes(att.className))
            continue;
        const list = attemptsByStudent.get(att.studentId) || [];
        // Keep highest attemptNumber per subject
        if (!list.some((existing) => existing.subject === att.subject && existing.className === att.className)) {
            list.push(att);
            attemptsByStudent.set(att.studentId, list);
        }
    }
    const monitorList = [];
    for (const sr of studentRows) {
        const user = rowToUser(sr);
        const cls = user.classes[0] || '-';
        if (filterClass && cls !== filterClass)
            continue;
        if (teacherAllowedClasses && !teacherAllowedClasses.includes(cls))
            continue;
        const studentAtts = attemptsByStudent.get(user.id) || [];
        if (studentAtts.length > 0) {
            for (const att of studentAtts) {
                const answeredCount = Object.values(att.answers).filter((a) => (a.selectedKeys && a.selectedKeys.length > 0) ||
                    (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
                    (a.matchingAnswers && Object.keys(a.matchingAnswers).length > 0) ||
                    (a.textAnswer && a.textAnswer.trim().length > 0)).length;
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
                    isOnline: onlineStudentIds.has(user.id),
                });
            }
        }
        else {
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
    const params = [];
    const conds = [];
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
    const rawLogs = db.prepare(cheatLogsSql).all(...params);
    const cheatLogs = rawLogs
        .map((l) => ({
        id: String(l.id),
        attemptId: String(l.attempt_id),
        studentId: String(l.student_id),
        studentName: String(l.student_name),
        className: String(l.class_name),
        subject: String(l.subject),
        eventType: String(l.event_type),
        detail: String(l.detail),
        questionNumber: Number(l.question_number || 1),
        deviceType: String(l.device_type || 'Desktop'),
        createdAt: String(l.created_at),
    }))
        .filter((l) => {
        if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(l.subject))
            return false;
        if (teacherAllowedClasses && !teacherAllowedClasses.includes(l.className))
            return false;
        return true;
    });
    return { students: monitorList, cheatLogs };
}
export function buildQuestionAnalysis(filterSubject, filterClass, teacherAllowedSubjects, teacherAllowedClasses) {
    const qRows = db
        .prepare('SELECT * FROM questions ORDER BY subject ASC, class_name ASC, created_at ASC')
        .all();
    const questions = qRows.map(rowToQuestion).filter((q) => {
        if (filterSubject && q.subject !== filterSubject)
            return false;
        if (filterClass && q.className !== filterClass)
            return false;
        if (teacherAllowedSubjects && !teacherAllowedSubjects.includes(q.subject))
            return false;
        if (teacherAllowedClasses && !teacherAllowedClasses.includes(q.className))
            return false;
        return true;
    });
    const attemptRows = db
        .prepare("SELECT * FROM exam_attempts WHERE status != 'in_progress'")
        .all();
    const attempts = attemptRows.map(rowToAttempt);
    const counterByGroup = new Map();
    return questions.map((q) => {
        const groupKey = `${q.subject}::${q.className}`;
        const num = (counterByGroup.get(groupKey) || 0) + 1;
        counterByGroup.set(groupKey, num);
        let correctCount = 0;
        let wrongCount = 0;
        let unansweredCount = 0;
        for (const att of attempts) {
            if (!att.questionOrder.includes(q.id))
                continue;
            const ans = att.answers[q.id];
            const hasAnswer = ans &&
                ((ans.selectedKeys && ans.selectedKeys.length > 0) ||
                    (ans.bsAnswers && Object.keys(ans.bsAnswers).length > 0) ||
                    (ans.matchingAnswers && Object.keys(ans.matchingAnswers).length > 0) ||
                    (ans.textAnswer && ans.textAnswer.trim().length > 0));
            if (!hasAnswer) {
                unansweredCount++;
            }
            else {
                const ratio = typeof ans.manualScoreRatio === 'number'
                    ? ans.manualScoreRatio
                    : computeAutoScoreRatio(q, ans);
                if (ratio >= 0.7)
                    correctCount++;
                else
                    wrongCount++;
            }
        }
        const total = correctCount + wrongCount + unansweredCount;
        const pct = total > 0 ? Number(((correctCount / total) * 100).toFixed(1)) : 0;
        let difficulty = 'Belum Ada Data';
        if (total > 0) {
            if (pct >= 70)
                difficulty = 'Mudah';
            else if (pct >= 30)
                difficulty = 'Sedang';
            else
                difficulty = 'Sulit';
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
export function buildSyncDiagnostics() {
    const issues = [];
    const teachers = db.prepare("SELECT * FROM users WHERE role = 'teacher'").all().map(rowToUser);
    const students = db.prepare("SELECT * FROM users WHERE role = 'student'").all().map(rowToUser);
    const questions = db.prepare('SELECT * FROM questions').all().map(rowToQuestion);
    const tokens = db.prepare('SELECT * FROM tokens').all();
    for (const t of teachers) {
        if (!t.isActive)
            continue;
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
        if (!s.isActive)
            continue;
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
