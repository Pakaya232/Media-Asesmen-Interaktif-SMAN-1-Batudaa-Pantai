export type UserRole = 'admin' | 'teacher' | 'student';

export type SemesterType = 'Ganjil' | 'Genap';

export interface AssessmentSettings {
  activeSemester: SemesterType;
  activeAcademicYear: string;
  academicYears: string[];
}

export type QuestionType = 'PG' | 'PGK' | 'BS' | 'MENJODOHKAN' | 'ISIAN' | 'URAIAN';

export type DifficultyCategory = 'Mudah' | 'Sedang' | 'Sulit' | 'Belum Ada Data';

export interface ChartDataPoint {
  label: string;
  value: number;
  value2?: number;
}

export interface QuestionChartConfig {
  type: 'bar' | 'line' | 'supply_demand';
  title: string;
  xLabel: string;
  yLabel: string;
  seriesLabel1: string;
  seriesLabel2?: string;
  points: ChartDataPoint[];
}

export interface QuestionOption {
  id: string; // e.g., 'A', 'B', 'C', 'D', 'E' or 'opt_1'
  textHtml: string;
}

export interface BSStatement {
  id: string;
  textHtml: string;
  correct: boolean; // true = Benar, false = Salah
}

export interface MatchingStatement {
  id: string;
  textHtml: string;
  correctOptionId: string;
}

export interface Question {
  id: string;
  teacherId: string;
  teacherName?: string;
  subject: string;
  className: string;
  targetClasses?: string[];
  semester?: SemesterType;
  academicYear?: string;
  type: QuestionType;
  promptHtml: string;
  chartConfig?: QuestionChartConfig | null;
  options: QuestionOption[]; // Used for PG (5), PGK (5), MENJODOHKAN (5)
  correctKeys: string[]; // PG: [1 key], PGK: [3 keys]
  bsStatements: BSStatement[]; // BS: 3 statements
  matchingStatements: MatchingStatement[]; // MENJODOHKAN: 3 statements
  shortAnswerKey: string; // ISIAN: accepted answers separated by |
  essayKeywords: string; // URAIAN: rubric keywords separated by ,
  durationSeconds: number; // Default: 180s (PG,PGK,BS,MENJODOHKAN,URAIAN), 90s (ISIAN)
  source: 'manual' | 'word';
  createdAt: string;
  updatedAt: string;
}

export interface UserAccount {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  subjects: string[]; // For teachers (>1 allowed)
  classes: string[]; // For teachers (>1 allowed), for students [single class]
  isActive: boolean;
  createdAt: string;
}

export interface SubjectToken {
  id: string;
  token: string;
  teacherId: string;
  teacherName?: string;
  subject: string;
  className: string;
  targetClasses?: string[];
  semester?: SemesterType;
  academicYear?: string;
  isActive: boolean;
  durationMinutes: number;
  expiresAt: string;
  remainingSeconds?: number;
  createdAt: string;
  questionCount?: number;
}

export type AttemptStatus = 'in_progress' | 'completed' | 'terminated_cheat';

export interface StudentAnswerRecord {
  questionId: string;
  selectedKeys?: string[]; // PG / PGK
  bsAnswers?: Record<string, boolean>; // BS statementId -> boolean
  matchingAnswers?: Record<string, string>; // MENJODOHKAN statementId -> optionId
  textAnswer?: string; // ISIAN / URAIAN
  isFlagged?: boolean; // Ragu-ragu
  timedOut?: boolean;
  unansweredReason?: string;
  autoScoreRatio: number; // 0..1
  manualScoreRatio?: number | null; // Teacher override for URAIAN/ISIAN (0..1)
  updatedAt: string;
}

export interface ExamAttempt {
  id: string;
  studentId: string;
  studentUsername: string;
  studentName: string;
  className: string;
  absentNumber: string;
  tokenId: string;
  tokenCode: string;
  teacherId: string;
  subject: string;
  semester?: SemesterType;
  academicYear?: string;
  attemptNumber: number; // 1 = Murni, 2 = Remedial 1, 3 = Remedial 2, 4 = Remedial 3
  attemptLabel: string; // "Nilai Murni" | "Remedial 1" | "Remedial 2" | "Remedial 3"
  status: AttemptStatus;
  questionOrder: string[];
  optionOrders: Record<string, string[]>; // questionId -> shuffled option ids
  currentQuestionIndex: number;
  questionTimers: Record<string, number>; // legacy/optional per-question map
  testDurationSeconds: number; // Per-test duration configured by Admin/Guru
  remainingSeconds: number; // Live remaining seconds for the whole test
  answers: Record<string, StudentAnswerRecord>;
  cheatCount: number;
  score: number; // 0..100
  deviceType: string;
  startedAt: string;
  finishedAt: string | null;
  lastHeartbeatAt: string;
  completionReason?: 'normal' | 'timeout' | 'teacher_finish' | 'cheat' | 'teacher_kick';
}

export type RemedialRequestStatus = 'pending' | 'approved' | 'rejected' | 'consumed';

export interface RemedialRequest {
  id: string;
  attemptId: string;
  studentId: string;
  studentUsername: string;
  studentName: string;
  className: string;
  absentNumber: string;
  teacherId: string;
  subject: string;
  semester: SemesterType;
  academicYear: string;
  nextAttemptNumber: number;
  nextAttemptLabel: string;
  latestScore: number;
  reason: string;
  status: RemedialRequestStatus;
  reviewedByTeacherId?: string | null;
  reviewedByTeacherName?: string | null;
  reviewNote?: string;
  requestedAt: string;
  reviewedAt?: string | null;
  consumedAttemptId?: string | null;
}

export interface CheatLogEntry {
  id: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  className: string;
  subject: string;
  eventType:
    | 'TAB_SWITCH'
    | 'WINDOW_BLUR'
    | 'SCREENSHOT_ATTEMPT'
    | 'COPY_PASTE_ATTEMPT'
    | 'CONTEXT_MENU'
    | 'DEVTOOLS_ATTEMPT'
    | 'TEACHER_KICK';
  detail: string;
  questionNumber: number;
  deviceType: string;
  createdAt: string;
}

export interface LiveMonitorStudent {
  studentId: string;
  username: string;
  fullName: string;
  className: string;
  absentNumber?: string;
  subject: string;
  status: 'not_started' | 'in_progress' | 'completed' | 'terminated_cheat';
  attemptId?: string;
  attemptLabel?: string;
  currentQuestionIndex: number;
  answeredCount: number;
  totalQuestions: number;
  remainingSeconds: number;
  cheatCount: number;
  score: number;
  deviceType: string;
  lastHeartbeatAt?: string;
  isOnline: boolean;
}

export interface QuestionAnalysisItem {
  questionId: string;
  number: number;
  type: QuestionType;
  subject: string;
  className: string;
  semester?: SemesterType;
  academicYear?: string;
  promptSnippet: string;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  totalAnswered: number;
  correctPercentage: number;
  difficulty: DifficultyCategory;
}

export interface SyncDiagnosticIssue {
  id: string;
  severity: 'error' | 'warning';
  area: 'Admin > Guru' | 'Guru > Token' | 'Guru > Bank Soal' | 'Guru > Siswa';
  message: string;
  fixAction?: string;
}

export interface DbInstanceMeta {
  dbInstanceId: string;
  runtimeMutations: number;
  isServerless?: boolean;
  hasSessionSecret?: boolean;
  hasPersistentStorage?: boolean;
  remoteSyncRev?: number;
}

export interface PortableDatabaseSnapshot {
  formatVersion: 1;
  exportedAt: string;
  dbInstanceId: string;
  runtimeMutations: number;
  classes?: string[];
  subjects?: string[];
  settings?: AssessmentSettings;
  users: UserAccount[];
  tokens: SubjectToken[];
  questions: Question[];
  examAttempts: ExamAttempt[];
  cheatLogs: CheatLogEntry[];
  remedialRequests?: RemedialRequest[];
  deletedIds?: string[];
}

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  PG: 'Pilihan Ganda (5 Opsi, 1 Benar)',
  PGK: 'Pilihan Ganda Kompleks (5 Opsi, 3 Benar)',
  BS: 'Benar - Salah (3 Pernyataan)',
  MENJODOHKAN: 'Menjodohkan (3 Pernyataan, 5 Opsi)',
  ISIAN: 'Isian Singkat',
  URAIAN: 'Uraian / Essay',
};

export const DEFAULT_QUESTION_DURATION: Record<QuestionType, number> = {
  PG: 180,
  PGK: 180,
  BS: 180,
  MENJODOHKAN: 180,
  ISIAN: 90,
  URAIAN: 180,
};

export const DEFAULT_SUBJECTS = [
  'Pendidikan Agama Islam',
  'Ekonomi',
];

export const DEFAULT_CLASSES = [
  'XA',
  'XB',
  'XI',
  'XII',
];

export const DEFAULT_SEMESTER: SemesterType = 'Ganjil';
export const DEFAULT_ACADEMIC_YEAR = '2026/2027';
export const DEFAULT_ACADEMIC_YEARS = ['2025/2026', '2026/2027', '2027/2028'];

export const LOGO_PROVINSI_URL = '/assets/aistudio/Logo_Provinsi_Gorontalo_-__agus91___9fbd2794.png';
export const LOGO_SMA_URL = '/assets/aistudio/Desain_tanpa_judul_d0ec0178.png';

export function normalizeSemester(val: unknown): SemesterType {
  return String(val || '').trim().toLowerCase() === 'genap' ? 'Genap' : 'Ganjil';
}

export function getAssessmentTitle(semester?: SemesterType | string | null): string {
  return normalizeSemester(semester) === 'Genap'
    ? 'Asesmen Sumatif Akhir Tahun (Semester Genap)'
    : 'Asesmen Sumatif Akhir Semester (Semester Ganjil)';
}

export function getAssessmentResultTitle(semester?: SemesterType | string | null): string {
  return normalizeSemester(semester) === 'Genap'
    ? 'Hasil Asesmen Sumatif Akhir Tahun (Semester Genap)'
    : 'Hasil Asesmen Sumatif Akhir Semester (Semester Ganjil)';
}

export function getAssessmentShortTitle(semester?: SemesterType | string | null): string {
  return normalizeSemester(semester) === 'Genap'
    ? 'Asesmen Sumatif Akhir Tahun'
    : 'Asesmen Sumatif Akhir Semester';
}
