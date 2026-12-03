import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  KeyRound,
  LogOut,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import type {
  BSStatement,
  ExamAttempt,
  MatchingStatement,
  QuestionChartConfig,
  QuestionOption,
  QuestionType,
  StudentAnswerRecord,
  UserAccount,
} from '../types';
import { DEFAULT_CLASSES, QUESTION_TYPE_LABELS } from '../types';
import { apiFetch, detectDeviceType, useRealtimeWebSocket } from '../utils/api';
import { downloadStudentResultPdf } from '../utils/exportPdfAndSheet';
import { RichQuestionRenderer } from './RichQuestionRenderer';

interface StudentQuestionView {
  id: string;
  subject: string;
  className: string;
  type: QuestionType;
  promptHtml: string;
  chartConfig: QuestionChartConfig | null;
  options: QuestionOption[];
  bsStatements: Array<Pick<BSStatement, 'id' | 'textHtml'>>;
  matchingStatements: Array<Pick<MatchingStatement, 'id' | 'textHtml'>>;
  durationSeconds: number;
}

interface StudentAssessmentPortalProps {
  token: string;
  currentUser: UserAccount;
  onLogout: () => void;
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function StudentAssessmentPortal({
  token,
  currentUser,
  onLogout,
}: StudentAssessmentPortalProps) {
  const [phase, setPhase] = useState<'loading' | 'entry' | 'exam' | 'result'>('loading');

  // Entry Form State
  const [studentName, setStudentName] = useState(currentUser.fullName);
  const [className, setClassName] = useState(currentUser.classes[0] || DEFAULT_CLASSES[3] || 'XI-IPS-1');
  const [absentNumber, setAbsentNumber] = useState('');
  const [tokenCode, setTokenCode] = useState('');
  const [entryError, setEntryError] = useState('');
  const [submittingEntry, setSubmittingEntry] = useState(false);

  // Active Exam State
  const [attempt, setAttempt] = useState<ExamAttempt | null>(null);
  const [allAttempts, setAllAttempts] = useState<ExamAttempt[]>([]);
  const [questions, setQuestions] = useState<StudentQuestionView[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, StudentAnswerRecord>>({});
  const [questionTimers, setQuestionTimers] = useState<Record<string, number>>({});
  const [cheatCount, setCheatCount] = useState(0);
  const [warningModal, setWarningModal] = useState<{ count: number; message: string } | null>(null);
  const [cheatBanner, setCheatBanner] = useState('');
  const [windowBlurred, setWindowBlurred] = useState(false);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false);

  const deviceType = useMemo(() => detectDeviceType(), []);
  const lastCheatTimestampRef = useRef(0);
  const attemptRef = useRef<ExamAttempt | null>(null);
  const answersRef = useRef(answers);
  const timersRef = useRef(questionTimers);
  const indexRef = useRef(currentIndex);

  attemptRef.current = attempt;
  answersRef.current = answers;
  timersRef.current = questionTimers;
  indexRef.current = currentIndex;

  // Keep WebSocket connected for real-time online presence
  useRealtimeWebSocket(token, () => {});

  const hydrateExamState = useCallback(
    (res: {
      mode: string;
      attempt?: ExamAttempt;
      allAttempts?: ExamAttempt[];
      questions?: StudentQuestionView[];
    }) => {
      if (!res.attempt || !res.questions) {
        setPhase('entry');
        return;
      }
      setAttempt(res.attempt);
      setAllAttempts(res.allAttempts || [res.attempt]);
      setQuestions(res.questions);
      setAnswers(res.attempt.answers || {});
      setQuestionTimers(res.attempt.questionTimers || {});
      setCurrentIndex(res.attempt.currentQuestionIndex || 0);
      setCheatCount(res.attempt.cheatCount || 0);

      if (res.attempt.status === 'in_progress') {
        setPhase('exam');
      } else {
        setPhase('result');
      }
    },
    []
  );

  // Check if student already has an active or completed attempt on mount/refresh
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{
          mode: string;
          attempt?: ExamAttempt;
          allAttempts?: ExamAttempt[];
          questions?: StudentQuestionView[];
        }>('/api/exam/active', token);
        if (!active) return;
        if (res.mode === 'none') {
          setPhase('entry');
        } else {
          hydrateExamState(res);
        }
      } catch {
        if (active) setPhase('entry');
      }
    })();
    return () => {
      active = false;
    };
  }, [token, hydrateExamState]);

  const handleEnterExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setEntryError('');
    setSubmittingEntry(true);
    try {
      const res = await apiFetch<{
        mode: string;
        attempt: ExamAttempt;
        allAttempts: ExamAttempt[];
        questions: StudentQuestionView[];
      }>('/api/exam/enter', token, {
        method: 'POST',
        body: JSON.stringify({
          studentName: studentName.trim(),
          className: className.trim(),
          absentNumber: absentNumber.trim(),
          tokenCode: tokenCode.trim().toUpperCase(),
          deviceType,
        }),
      });
      hydrateExamState(res);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : 'Gagal memulai asesmen.');
    } finally {
      setSubmittingEntry(false);
    }
  };

  const syncProgressToServer = useCallback(
    async (overrideAnswers?: Record<string, StudentAnswerRecord>, overrideIndex?: number) => {
      const att = attemptRef.current;
      if (!att || att.status !== 'in_progress') return;
      try {
        await apiFetch('/api/exam/save-progress', token, {
          method: 'POST',
          body: JSON.stringify({
            attemptId: att.id,
            currentQuestionIndex: overrideIndex ?? indexRef.current,
            questionTimers: timersRef.current,
            answers: overrideAnswers ?? answersRef.current,
            deviceType,
          }),
        });
      } catch {
        // Silent retry on next tick
      }
    },
    [token, deviceType]
  );

  const handleFinishExam = useCallback(
    async (reason = 'Tidak dikerjakan') => {
      const att = attemptRef.current;
      if (!att || submittingExam) return;
      setSubmittingExam(true);
      setConfirmFinishOpen(false);
      try {
        const res = await apiFetch<{
          mode: string;
          attempt: ExamAttempt;
          allAttempts: ExamAttempt[];
          questions: StudentQuestionView[];
        }>('/api/exam/submit', token, {
          method: 'POST',
          body: JSON.stringify({
            attemptId: att.id,
            answers: answersRef.current,
            reason,
          }),
        });
        hydrateExamState(res);
      } finally {
        setSubmittingExam(false);
      }
    },
    [token, submittingExam, hydrateExamState]
  );

  const reportCheatEvent = useCallback(
    async (
      eventType: 'TAB_SWITCH' | 'WINDOW_BLUR' | 'SCREENSHOT_ATTEMPT' | 'COPY_PASTE_ATTEMPT' | 'CONTEXT_MENU' | 'DEVTOOLS_ATTEMPT',
      detail: string
    ) => {
      const att = attemptRef.current;
      if (!att || att.status !== 'in_progress') return;

      const isExitStrike = eventType === 'TAB_SWITCH' || eventType === 'WINDOW_BLUR';
      if (isExitStrike) {
        const now = Date.now();
        if (now - lastCheatTimestampRef.current < 900) return;
        lastCheatTimestampRef.current = now;
      }

      try {
        const res = await apiFetch<{
          cheatCount: number;
          terminated: boolean;
          attempt: ExamAttempt;
        }>('/api/exam/cheat', token, {
          method: 'POST',
          body: JSON.stringify({
            attemptId: att.id,
            eventType,
            detail,
            questionNumber: indexRef.current + 1,
            deviceType,
          }),
        });

        setCheatCount(res.cheatCount);
        if (res.terminated) {
          setWarningModal(null);
          const activeRes = await apiFetch<{
            mode: string;
            attempt?: ExamAttempt;
            allAttempts?: ExamAttempt[];
            questions?: StudentQuestionView[];
          }>('/api/exam/active', token);
          hydrateExamState(activeRes);
        } else if (isExitStrike) {
          setWarningModal({
            count: res.cheatCount,
            message: `Peringatan (${res.cheatCount}/3): Anda terdeteksi keluar dari halaman asesmen. Jika mencapai 3 kali keluar tab/aplikasi, tes otomatis diselesaikan!`,
          });
        } else {
          setCheatBanner(detail);
          window.setTimeout(() => setCheatBanner(''), 3500);
        }
      } catch {
        // ignore network hiccup
      }
    },
    [token, deviceType, hydrateExamState]
  );

  // Per-question Countdown Timer + Auto-Save Heartbeat (every 3s)
  useEffect(() => {
    if (phase !== 'exam' || questions.length === 0) return;

    let tickCount = 0;
    const interval = window.setInterval(() => {
      const currentQ = questions[indexRef.current];
      if (!currentQ) return;

      setQuestionTimers((prev) => {
        const curRem = prev[currentQ.id] ?? currentQ.durationSeconds;
        if (curRem <= 1) {
          const updated = { ...prev, [currentQ.id]: 0 };
          // Mark unanswered if timed out
          setAnswers((prevAns) => {
            const existing = prevAns[currentQ.id];
            const hasAns =
              existing &&
              ((existing.selectedKeys && existing.selectedKeys.length > 0) ||
                (existing.bsAnswers && Object.keys(existing.bsAnswers).length > 0) ||
                (existing.matchingAnswers && Object.keys(existing.matchingAnswers).length > 0) ||
                (existing.textAnswer && existing.textAnswer.trim().length > 0));
            if (hasAns) return prevAns;
            return {
              ...prevAns,
              [currentQ.id]: {
                ...(existing || { questionId: currentQ.id, autoScoreRatio: 0, updatedAt: new Date().toISOString() }),
                timedOut: true,
                unansweredReason: 'Tidak dikerjakan (Habis Waktu)',
                updatedAt: new Date().toISOString(),
              },
            };
          });

          // Find next question that still has time remaining
          const nextIdx = questions.findIndex(
            (q, idx) => idx !== indexRef.current && (updated[q.id] ?? q.durationSeconds) > 0
          );
          if (nextIdx >= 0) {
            setCurrentIndex(nextIdx);
          } else {
            handleFinishExam('Tidak dikerjakan (Habis Waktu)');
          }
          return updated;
        }
        return { ...prev, [currentQ.id]: curRem - 1 };
      });

      tickCount++;
      if (tickCount % 3 === 0) {
        syncProgressToServer();
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [phase, questions, handleFinishExam, syncProgressToServer]);

  // Strict Anti-Cheat Listeners (Tab Switch, Window Blur, Copy/Paste, PrintScreen, Context Menu)
  useEffect(() => {
    if (phase !== 'exam') return;

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        setWindowBlurred(true);
        reportCheatEvent('TAB_SWITCH', 'Siswa berpindah tab atau meminimalkan browser');
      } else {
        setWindowBlurred(false);
      }
    };

    const onWindowBlur = () => {
      setWindowBlurred(true);
      reportCheatEvent('WINDOW_BLUR', 'Siswa keluar dari jendela aplikasi asesmen');
    };

    const onWindowFocus = () => {
      setWindowBlurred(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        e.preventDefault();
        navigator.clipboard?.writeText('').catch(() => {});
        reportCheatEvent('SCREENSHOT_ATTEMPT', 'Terdeteksi menekan tombol PrintScreen (Screenshot)');
        return;
      }
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      if (ctrlOrMeta && e.shiftKey && ['s', 'S', '3', '4', '5', 'i', 'I', 'j', 'J'].includes(e.key)) {
        e.preventDefault();
        reportCheatEvent('SCREENSHOT_ATTEMPT', 'Terdeteksi shortcut Screenshot / Inspect Element');
        return;
      }
      if (ctrlOrMeta && ['c', 'C', 'v', 'V', 'x', 'X', 'a', 'A', 'p', 'P', 'u', 'U'].includes(e.key)) {
        e.preventDefault();
        reportCheatEvent('COPY_PASTE_ATTEMPT', `Shortcut Ctrl+${e.key.toUpperCase()} diblokir saat asesmen`);
        return;
      }
      if (e.key === 'F12') {
        e.preventDefault();
        reportCheatEvent('DEVTOOLS_ATTEMPT', 'Tombol F12 diblokir saat asesmen');
      }
    };

    const onCopyOrPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      reportCheatEvent('COPY_PASTE_ATTEMPT', `Aksi ${e.type} diblokir pada soal/jawaban`);
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      reportCheatEvent('CONTEXT_MENU', 'Klik kanan diblokir saat asesmen');
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('copy', onCopyOrPaste, true);
    document.addEventListener('cut', onCopyOrPaste, true);
    document.addEventListener('paste', onCopyOrPaste, true);
    document.addEventListener('contextmenu', onContextMenu, true);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('copy', onCopyOrPaste, true);
      document.removeEventListener('cut', onCopyOrPaste, true);
      document.removeEventListener('paste', onCopyOrPaste, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [phase, reportCheatEvent]);

  const currentQuestion = questions[currentIndex] || null;
  const currentAnswer = currentQuestion ? answers[currentQuestion.id] : undefined;
  const currentTimerSec = currentQuestion
    ? questionTimers[currentQuestion.id] ?? currentQuestion.durationSeconds
    : 0;
  const totalRemainingSec = Object.values(questionTimers).reduce((a, b) => a + Math.max(0, b), 0);

  const answeredCount = useMemo(() => {
    return questions.filter((q) => {
      const a = answers[q.id];
      return Boolean(
        a &&
          ((a.selectedKeys && a.selectedKeys.length > 0) ||
            (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
            (a.matchingAnswers && Object.keys(a.matchingAnswers).length > 0) ||
            (a.textAnswer && a.textAnswer.trim().length > 0))
      );
    }).length;
  }, [questions, answers]);

  const updateAnswerForCurrent = (patch: Partial<StudentAnswerRecord>) => {
    if (!currentQuestion) return;
    if ((questionTimers[currentQuestion.id] ?? currentQuestion.durationSeconds) <= 0) return;

    const nextAnswers: Record<string, StudentAnswerRecord> = {
      ...answers,
      [currentQuestion.id]: {
        ...(answers[currentQuestion.id] || {
          questionId: currentQuestion.id,
          autoScoreRatio: 0,
          updatedAt: new Date().toISOString(),
        }),
        ...patch,
        questionId: currentQuestion.id,
        unansweredReason: undefined,
        updatedAt: new Date().toISOString(),
      },
    };
    setAnswers(nextAnswers);
    syncProgressToServer(nextAnswers, currentIndex);
  };

  const handleStartRemedial = async () => {
    if (!attempt) return;
    try {
      const res = await apiFetch<{
        mode: string;
        attempt: ExamAttempt;
        allAttempts: ExamAttempt[];
        questions: StudentQuestionView[];
      }>('/api/exam/remedial', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: attempt.subject,
          className: attempt.className,
          deviceType,
        }),
      });
      hydrateExamState(res);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : 'Gagal memulai remedial.');
    }
  };

  if (phase === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm font-medium text-slate-600">Memuat data asesmen siswa...</p>
      </div>
    );
  }

  // ---------- PHASE 1: PENGISIAN DATA & TOKEN ----------
  if (phase === 'entry') {
    const classOptions = Array.from(new Set([...(currentUser.classes || []), ...DEFAULT_CLASSES]));

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-4">
          <div className="max-w-5xl mx-auto flex items-center justify-between gap-6">
            <span className="font-display text-lg font-bold text-slate-900">
              SMAN 1 Batudaa Pantai
            </span>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span>Akun: <strong className="font-mono text-slate-900">{currentUser.username}</strong></span>
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
              >
                <LogOut className="h-3.5 w-3.5" /> Keluar
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-2xl p-8 space-y-6">
            <div>
              <p className="text-xs font-semibold text-sky-700">Portal Peserta Didik · TKA</p>
              <h1 className="font-display text-2xl font-bold text-slate-900 mt-1">
                Pengisian Data &amp; Token Mata Pelajaran
              </h1>
              <p className="text-sm text-slate-500 mt-1">
                Pastikan kelas sesuai dengan token yang diberikan oleh Guru mata pelajaran.
              </p>
            </div>

            {entryError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {entryError}
              </div>
            )}

            <form onSubmit={handleEnterExam} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap</label>
                <input
                  type="text"
                  required
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
                  <select
                    value={className}
                    onChange={(e) => setClassName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm bg-white"
                  >
                    {classOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Nomor Absen</label>
                  <input
                    type="text"
                    required
                    value={absentNumber}
                    onChange={(e) => setAbsentNumber(e.target.value)}
                    placeholder="Contoh: 07"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Token Mata Pelajaran
                </label>
                <div className="relative">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={tokenCode}
                    onChange={(e) => setTokenCode(e.target.value.toUpperCase())}
                    placeholder="Masukkan 6 digit token (cth: EKO101)"
                    className="w-full rounded-lg border border-slate-300 pl-10 pr-4 py-2.5 text-sm font-mono uppercase tracking-widest"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-slate-800">Ketentuan Pelaksanaan Asesmen TKA:</p>
                <p>• Soal dan pilihan jawaban diacak berbeda untuk setiap peserta didik.</p>
                <p>• Dilarang menyalin (copy-paste), mengambil screenshot, atau pindah tab/aplikasi.</p>
                <p>• Batas maksimal keluar tab adalah 3 kali; pelanggaran ke-3 otomatis menyelesaikan tes.</p>
                <p>• Progres jawaban dan sisa waktu tersimpan permanen jika terjadi gangguan jaringan.</p>
              </div>

              <button
                type="submit"
                disabled={submittingEntry}
                className="w-full rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {submittingEntry ? 'Memeriksa Token...' : 'Mulai Mengerjakan Soal TKA'}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  // ---------- PHASE 3: HASIL AKHIR, REMEDIAL & KARTU PDF ----------
  if (phase === 'result' && attempt) {
    const isPassed = attempt.score >= 70;
    const canRemedial = !isPassed && attempt.attemptNumber < 4;
    const sortedAttempts = [...allAttempts].sort((a, b) => a.attemptNumber - b.attemptNumber);

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-4">
          <div className="max-w-4xl mx-auto flex items-center justify-between gap-6">
            <span className="font-display text-lg font-bold text-slate-900">
              SMAN 1 Batudaa Pantai
            </span>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" /> Keluar Portal
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-4xl mx-auto w-full p-6 space-y-6">
          <section className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-4">
            <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 mx-auto">
              <Award className="h-8 w-8" />
            </div>

            <h1 className="font-display text-2xl md:text-3xl font-bold text-slate-900">
              Alhamdulillah, kamu telah selesai mengerjakan soal.
            </h1>

            <p className="text-sm text-slate-600">
              {attempt.studentName} · {attempt.className} (Absen {attempt.absentNumber}) ·{' '}
              <strong>{attempt.subject}</strong> · {attempt.attemptLabel}
            </p>

            {attempt.status === 'terminated_cheat' && (
              <div className="max-w-lg mx-auto rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
                Tes diselesaikan otomatis karena mencapai batas 3x keluar dari halaman/tab asesmen. Soal yang belum dikerjakan ditandai kosong.
              </div>
            )}

            <div className="py-4">
              <p className="text-xs font-semibold text-slate-500">SKOR NILAI AKHIR TES</p>
              <p
                className={`font-mono text-6xl font-bold tabular-nums mt-1 ${
                  isPassed ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {attempt.score.toFixed(1)}
              </p>
              <p className="text-sm font-semibold mt-2 text-slate-800">
                {isPassed
                  ? 'Status: Tuntas (Memenuhi Kriteria Minimal >= 70)'
                  : 'Status: Belum Tuntas (< 70) — Silakan Ikuti Remedial'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() =>
                  downloadStudentResultPdf(
                    attempt.studentName,
                    attempt.studentUsername,
                    attempt.className,
                    attempt.absentNumber,
                    attempt.subject,
                    sortedAttempts
                  )
                }
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800"
              >
                <FileText className="h-4 w-4" /> Unduh Kartu Hasil Pekerjaan (PDF)
              </button>

              {canRemedial && (
                <button
                  type="button"
                  onClick={handleStartRemedial}
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-5 py-3 text-sm font-semibold text-white hover:bg-amber-700"
                >
                  <RotateCcw className="h-4 w-4" /> Kerjakan Remedial (Tahap {attempt.attemptNumber})
                </button>
              )}
            </div>
          </section>

          {/* Riwayat 1 - 3x Pengerjaan */}
          <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="font-display text-base font-bold text-slate-900">
                Riwayat Pengerjaan (Nilai Murni &amp; Remedial 1 - 3)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left">Tahap</th>
                    <th className="px-4 py-3 text-left">Waktu Selesai</th>
                    <th className="px-4 py-3 text-right">Keluar Tab</th>
                    <th className="px-4 py-3 text-right">Skor</th>
                    <th className="px-4 py-3 text-left">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedAttempts.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-3 font-semibold text-slate-900">{a.attemptLabel}</td>
                      <td className="px-4 py-3 text-xs font-mono text-slate-600">
                        {a.finishedAt ? new Date(a.finishedAt).toLocaleString('id-ID') : '-'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                        {a.cheatCount}/3
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                        {a.score.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {a.status === 'terminated_cheat' ? (
                          <span className="text-red-700 font-semibold">Terkunci (3x Keluar Tab)</span>
                        ) : a.score >= 70 ? (
                          <span className="text-emerald-700 font-semibold">Tuntas</span>
                        ) : (
                          <span className="text-amber-700 font-semibold">Perlu Remedial</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      </div>
    );
  }

  // ---------- PHASE 2: TKA EXAM ENGINE ----------
  const isCurrentTimedOut = currentTimerSec <= 0;
  const progressPct =
    questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  return (
    <div
      className={`min-h-screen bg-slate-100 flex flex-col tka-exam-protected ${
        windowBlurred ? 'blur-md' : ''
      }`}
    >
      {/* TKA Exam Header */}
      <header className="bg-slate-900 text-white px-5 py-3.5 sticky top-0 z-30 border-b border-slate-800">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div>
              <p className="font-display text-sm font-bold text-white leading-tight">
                TKA · {attempt?.subject} ({attempt?.className})
              </p>
              <p className="text-xs text-slate-300">
                {attempt?.studentName} · Absen {attempt?.absentNumber} · {attempt?.attemptLabel}
              </p>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="flex-1 max-w-xs hidden md:block">
            <div className="flex items-center justify-between text-[11px] text-slate-300 mb-1">
              <span>Progres Pengerjaan</span>
              <span className="font-mono tabular-nums">
                {answeredCount}/{questions.length} ({progressPct}%)
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right">
              <p className="text-[10px] text-slate-400">Waktu Soal Ini / Total</p>
              <p className="font-mono text-sm font-bold tabular-nums text-amber-300 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                {formatSeconds(currentTimerSec)} <span className="text-slate-500">/</span>{' '}
                <span className="text-slate-200">{formatSeconds(totalRemainingSec)}</span>
              </p>
            </div>

            <div className="text-right">
              <p className="text-[10px] text-slate-400">Keluar Tab</p>
              <p
                className={`font-mono text-sm font-bold tabular-nums ${
                  cheatCount > 0 ? 'text-red-400' : 'text-emerald-400'
                }`}
              >
                {cheatCount}/3
              </p>
            </div>

            <button
              type="button"
              onClick={() => setConfirmFinishOpen(true)}
              className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              Selesaikan Tes
            </button>
          </div>
        </div>
      </header>

      {cheatBanner && (
        <div className="bg-red-700 text-white text-xs font-semibold text-center py-2 px-4">
          {cheatBanner}
        </div>
      )}

      {/* TKA Two-Column Assessment Layout */}
      <main className="flex-1 max-w-7xl mx-auto w-full p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Question Stage */}
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-2xl p-6 md:p-8 space-y-6">
          {currentQuestion && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    SOAL NO. {currentIndex + 1}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-semibold text-sky-800">
                    {QUESTION_TYPE_LABELS[currentQuestion.type]}
                  </span>
                </div>
                <span
                  className={`font-mono text-xs font-semibold tabular-nums ${
                    currentTimerSec <= 20 ? 'text-red-600' : 'text-slate-500'
                  }`}
                >
                  Sisa waktu soal: {formatSeconds(currentTimerSec)}
                </span>
              </div>

              {isCurrentTimedOut && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900">
                  Waktu pengerjaan untuk soal nomor ini telah habis. Jawaban untuk soal ini terkunci.
                </div>
              )}

              {/* Stimulus & Question Text (100% synced with Teacher's Bank Soal) */}
              <RichQuestionRenderer
                html={currentQuestion.promptHtml}
                chartConfig={currentQuestion.chartConfig}
                className="text-base"
              />

              {/* Answer Input Widgets by Question Type */}
              <div className="pt-4 border-t border-slate-100">
                {/* a. Pilihan Ganda (5 options, 1 answer) */}
                {currentQuestion.type === 'PG' && (
                  <div className="space-y-2.5">
                    {currentQuestion.options.map((opt, idx) => {
                      const labelLetter = ['A', 'B', 'C', 'D', 'E'][idx] || opt.id;
                      const selected = currentAnswer?.selectedKeys?.[0] === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isCurrentTimedOut}
                          onClick={() => updateAnswerForCurrent({ selectedKeys: [opt.id] })}
                          className={`w-full text-left rounded-xl border p-4 flex items-start gap-3.5 transition-colors cursor-pointer ${
                            selected
                              ? 'border-sky-600 bg-sky-50 text-slate-900'
                              : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span
                            className={`h-7 w-7 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 ${
                              selected
                                ? 'bg-sky-700 text-white'
                                : 'bg-slate-100 text-slate-700 border border-slate-300'
                            }`}
                          >
                            {labelLetter}
                          </span>
                          <RichQuestionRenderer html={opt.textHtml} className="text-sm pt-0.5" />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* b. Pilihan Ganda Kompleks (5 options, 3 answers) */}
                {currentQuestion.type === 'PGK' && (
                  <div className="space-y-3">
                    <p className="text-xs font-semibold text-slate-600">
                      Pilih tepat 3 jawaban benar (Terpilih:{' '}
                      <span className="font-mono text-slate-900">
                        {currentAnswer?.selectedKeys?.length || 0}/3
                      </span>
                      )
                    </p>
                    {currentQuestion.options.map((opt, idx) => {
                      const labelLetter = ['A', 'B', 'C', 'D', 'E'][idx] || opt.id;
                      const currentKeys = currentAnswer?.selectedKeys || [];
                      const selected = currentKeys.includes(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isCurrentTimedOut}
                          onClick={() => {
                            if (selected) {
                              updateAnswerForCurrent({
                                selectedKeys: currentKeys.filter((k) => k !== opt.id),
                              });
                            } else if (currentKeys.length < 3) {
                              updateAnswerForCurrent({
                                selectedKeys: [...currentKeys, opt.id],
                              });
                            }
                          }}
                          className={`w-full text-left rounded-xl border p-4 flex items-start gap-3.5 transition-colors cursor-pointer ${
                            selected
                              ? 'border-sky-600 bg-sky-50 text-slate-900'
                              : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span
                            className={`h-7 w-7 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 ${
                              selected
                                ? 'bg-sky-700 text-white'
                                : 'bg-slate-100 text-slate-700 border border-slate-300'
                            }`}
                          >
                            {selected ? '✓' : labelLetter}
                          </span>
                          <RichQuestionRenderer html={opt.textHtml} className="text-sm pt-0.5" />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* c. Benar - Salah (3 statements) */}
                {currentQuestion.type === 'BS' && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-xs font-semibold text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="p-3.5 text-left">Pernyataan</th>
                          <th className="p-3.5 text-center w-24">Benar</th>
                          <th className="p-3.5 text-center w-24">Salah</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {currentQuestion.bsStatements.map((st, idx) => {
                          const val = currentAnswer?.bsAnswers?.[st.id];
                          return (
                            <tr key={st.id}>
                              <td className="p-3.5 text-slate-800">
                                <span className="font-mono font-bold text-slate-500 mr-2">
                                  {idx + 1}.
                                </span>
                                {st.textHtml}
                              </td>
                              <td className="p-3.5 text-center">
                                <button
                                  type="button"
                                  disabled={isCurrentTimedOut}
                                  onClick={() =>
                                    updateAnswerForCurrent({
                                      bsAnswers: {
                                        ...(currentAnswer?.bsAnswers || {}),
                                        [st.id]: true,
                                      },
                                    })
                                  }
                                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                                    val === true
                                      ? 'bg-emerald-600 text-white border-emerald-600'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                  }`}
                                >
                                  Benar
                                </button>
                              </td>
                              <td className="p-3.5 text-center">
                                <button
                                  type="button"
                                  disabled={isCurrentTimedOut}
                                  onClick={() =>
                                    updateAnswerForCurrent({
                                      bsAnswers: {
                                        ...(currentAnswer?.bsAnswers || {}),
                                        [st.id]: false,
                                      },
                                    })
                                  }
                                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                                    val === false
                                      ? 'bg-red-600 text-white border-red-600'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                  }`}
                                >
                                  Salah
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* d. Menjodohkan (3 statements, 5 options) */}
                {currentQuestion.type === 'MENJODOHKAN' && (
                  <div className="space-y-4">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1.5">
                      <p className="text-xs font-bold text-slate-700 mb-2">Daftar 5 Opsi Jawaban:</p>
                      {currentQuestion.options.map((opt, idx) => (
                        <div key={opt.id} className="text-xs text-slate-700 flex items-start gap-2">
                          <span className="font-mono font-bold text-slate-900">
                            {['A', 'B', 'C', 'D', 'E'][idx]}.
                          </span>
                          <RichQuestionRenderer html={opt.textHtml} className="text-xs" />
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2.5">
                      {currentQuestion.matchingStatements.map((ms, idx) => {
                        const chosen = currentAnswer?.matchingAnswers?.[ms.id] || '';
                        return (
                          <div
                            key={ms.id}
                            className="rounded-xl border border-slate-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <p className="text-sm text-slate-800">
                              <span className="font-mono font-bold text-slate-500 mr-2">
                                P{idx + 1}.
                              </span>
                              {ms.textHtml}
                            </p>
                            <select
                              disabled={isCurrentTimedOut}
                              value={chosen}
                              onChange={(e) =>
                                updateAnswerForCurrent({
                                  matchingAnswers: {
                                    ...(currentAnswer?.matchingAnswers || {}),
                                    [ms.id]: e.target.value,
                                  },
                                })
                              }
                              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold bg-white sm:w-64 shrink-0"
                            >
                              <option value="">-- Pilih Pasangan --</option>
                              {currentQuestion.options.map((opt, oIdx) => (
                                <option key={opt.id} value={opt.id}>
                                  {['A', 'B', 'C', 'D', 'E'][oIdx]}.{' '}
                                  {opt.textHtml.replace(/<[^>]+>/g, '').slice(0, 60)}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* e. Isian Singkat (Ketik manual saja, anti copy-paste) */}
                {currentQuestion.type === 'ISIAN' && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Ketik Jawaban Singkat Anda (Paste dinonaktifkan):
                    </label>
                    <input
                      type="text"
                      disabled={isCurrentTimedOut}
                      value={currentAnswer?.textAnswer || ''}
                      onChange={(e) => updateAnswerForCurrent({ textAnswer: e.target.value })}
                      onPaste={(e) => {
                        e.preventDefault();
                        reportCheatEvent('COPY_PASTE_ATTEMPT', 'Paste diblokir pada kolom Isian Singkat');
                      }}
                      onCopy={(e) => e.preventDefault()}
                      onCut={(e) => e.preventDefault()}
                      onDrop={(e) => e.preventDefault()}
                      autoComplete="off"
                      placeholder="Ketik langsung jawaban singkat di sini..."
                      className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm select-text focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                )}

                {/* f. Uraian / Essay (Ketik manual saja, anti copy-paste) */}
                {currentQuestion.type === 'URAIAN' && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Ketik Jawaban Uraian / Essay Anda (Paste dinonaktifkan):
                    </label>
                    <textarea
                      rows={6}
                      disabled={isCurrentTimedOut}
                      value={currentAnswer?.textAnswer || ''}
                      onChange={(e) => updateAnswerForCurrent({ textAnswer: e.target.value })}
                      onPaste={(e) => {
                        e.preventDefault();
                        reportCheatEvent('COPY_PASTE_ATTEMPT', 'Paste diblokir pada kolom Uraian/Essay');
                      }}
                      onCopy={(e) => e.preventDefault()}
                      onCut={(e) => e.preventDefault()}
                      onDrop={(e) => e.preventDefault()}
                      autoComplete="off"
                      placeholder="Ketik analisis atau uraian jawaban secara langsung di sini..."
                      className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm select-text focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                )}
              </div>

              {/* Navigation Buttons */}
              <div className="pt-5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => {
                    const prev = Math.max(0, currentIndex - 1);
                    setCurrentIndex(prev);
                    syncProgressToServer(undefined, prev);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" /> Soal Sebelumnya
                </button>

                <button
                  type="button"
                  onClick={() => updateAnswerForCurrent({ isFlagged: !currentAnswer?.isFlagged })}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-4 py-2.5 text-xs font-semibold ${
                    currentAnswer?.isFlagged
                      ? 'border-amber-500 bg-amber-50 text-amber-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Flag className="h-3.5 w-3.5" />{' '}
                  {currentAnswer?.isFlagged ? 'Ditandai Ragu' : 'Ragu-ragu'}
                </button>

                {currentIndex < questions.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.min(questions.length - 1, currentIndex + 1);
                      setCurrentIndex(next);
                      syncProgressToServer(undefined, next);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Simpan &amp; Lanjut <ChevronRight className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmFinishOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-4 w-4" /> Kumpulkan Jawaban
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {/* Right Sidebar: TKA Question Number Grid */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-2xl p-6 space-y-5 sticky top-20">
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900">Daftar Nomor Soal</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Klik nomor untuk berpindah soal. Pekerjaan tersimpan otomatis.
            </p>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const rec = answers[q.id];
              const isAnswered = Boolean(
                rec &&
                  ((rec.selectedKeys && rec.selectedKeys.length > 0) ||
                    (rec.bsAnswers && Object.keys(rec.bsAnswers).length > 0) ||
                    (rec.matchingAnswers && Object.keys(rec.matchingAnswers).length > 0) ||
                    (rec.textAnswer && rec.textAnswer.trim().length > 0))
              );
              const isCurrent = idx === currentIndex;
              const isTimedOut = (questionTimers[q.id] ?? q.durationSeconds) <= 0;

              let cls = 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50';
              if (rec?.isFlagged) cls = 'bg-amber-100 border-amber-400 text-amber-900';
              else if (isAnswered) cls = 'bg-emerald-600 border-emerald-600 text-white';
              else if (isTimedOut) cls = 'bg-red-50 border-red-300 text-red-700';

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    setCurrentIndex(idx);
                    syncProgressToServer(undefined, idx);
                  }}
                  className={`h-10 rounded-lg border font-mono text-xs font-bold transition-all ${cls} ${
                    isCurrent ? 'ring-2 ring-slate-900 ring-offset-2' : ''
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="border-t border-slate-100 pt-4 text-xs text-slate-600 space-y-1.5">
            <div className="flex items-center justify-between">
              <span>Terjawab</span>
              <span className="font-mono font-bold text-emerald-700 tabular-nums">{answeredCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Belum Terjawab</span>
              <span className="font-mono font-bold text-slate-700 tabular-nums">
                {questions.length - answeredCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Perangkat Aktif</span>
              <span className="font-medium text-slate-800">{deviceType}</span>
            </div>
          </div>
        </aside>
      </main>

      {/* 3-STRIKE EXIT TAB WARNING MODAL */}
      {warningModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4">
          <div className="bg-white border border-red-300 rounded-2xl max-w-md w-full p-6 space-y-4 text-center">
            <div className="h-12 w-12 rounded-full bg-red-100 text-red-700 flex items-center justify-center mx-auto">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h3 className="font-display text-lg font-bold text-red-900">
              Peringatan Keluar Tab ({warningModal.count}/3)
            </h3>
            <p className="text-sm text-slate-700">{warningModal.message}</p>
            <button
              type="button"
              onClick={() => setWarningModal(null)}
              className="w-full rounded-lg bg-red-700 py-2.5 text-sm font-semibold text-white hover:bg-red-800"
            >
              Saya Mengerti, Kembali ke Soal
            </button>
          </div>
        </div>
      )}

      {/* CONFIRM FINISH EXAM MODAL */}
      {confirmFinishOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-3">
              <AlertTriangle className="h-6 w-6 text-amber-600 shrink-0" />
              <h3 className="font-display text-lg font-bold text-slate-900">
                Konfirmasi Selesai Asesmen
              </h3>
            </div>
            <p className="text-sm text-slate-600">
              Anda telah menjawab <strong>{answeredCount}</strong> dari{' '}
              <strong>{questions.length}</strong> soal. Soal yang belum diisi akan ditandai kosong. Yakin ingin mengumpulkan sekarang?
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmFinishOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
              >
                Periksa Kembali
              </button>
              <button
                type="button"
                disabled={submittingExam}
                onClick={() => handleFinishExam('Tidak dikerjakan')}
                className="px-5 py-2 rounded-lg bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {submittingExam ? 'Mengumpulkan...' : 'Ya, Selesaikan Tes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
