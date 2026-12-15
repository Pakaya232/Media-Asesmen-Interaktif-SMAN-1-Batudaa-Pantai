import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Wifi,
  X,
} from 'lucide-react';
import type {
  AssessmentSettings,
  BSStatement,
  ExamAttempt,
  MatchingStatement,
  QuestionChartConfig,
  QuestionOption,
  QuestionType,
  RemedialRequest,
  SemesterType,
  StudentAnswerRecord,
  UserAccount,
} from '../types';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_CLASSES,
  DEFAULT_SEMESTER,
  QUESTION_TYPE_LABELS,
  getAssessmentResultTitle,
  getAssessmentShortTitle,
  getAssessmentTitle,
} from '../types';
import { ApiError, apiFetch, detectDeviceType, useRealtimeWebSocket } from '../utils/api';
import {
  computeGradePredicate,
  countAttemptAnswered,
  describeAttemptCompletion,
  downloadStudentResultPdf,
  formatAttemptDurationUsed,
} from '../utils/exportPdfAndSheet';
import { DualLogoMark } from './DualLogoMark';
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

interface CompletedSubjectGroup {
  subject: string;
  className: string;
  semester?: SemesterType;
  academicYear?: string;
  attempts: ExamAttempt[];
}

interface StudentAssessmentPortalProps {
  token: string;
  currentUser: UserAccount;
  assessmentSettings?: AssessmentSettings;
  onSettingsUpdated?: (settings: AssessmentSettings) => void;
  onLogout: () => void;
  onSessionExpired?: (reason?: string) => void;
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
  assessmentSettings,
  onSettingsUpdated,
  onLogout,
  onSessionExpired,
}: StudentAssessmentPortalProps) {
  const [phase, setPhase] = useState<'loading' | 'entry' | 'exam' | 'result'>('loading');
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;
  const onSettingsUpdatedRef = useRef(onSettingsUpdated);
  onSettingsUpdatedRef.current = onSettingsUpdated;

  const activeSemester = assessmentSettings?.activeSemester || DEFAULT_SEMESTER;
  const activeAcademicYear = assessmentSettings?.activeAcademicYear || DEFAULT_ACADEMIC_YEAR;

  // Entry Form State
  const defaultUserClass = currentUser.classes[0] || DEFAULT_CLASSES[0] || 'XA';
  const [studentName, setStudentName] = useState(currentUser.fullName);
  const [className, setClassName] = useState(defaultUserClass);
  const [absentNumber, setAbsentNumber] = useState('');
  const [tokenCode, setTokenCode] = useState('');
  const [entryError, setEntryError] = useState('');
  const [submittingEntry, setSubmittingEntry] = useState(false);

  const [serverClasses, setServerClasses] = useState<string[]>(DEFAULT_CLASSES);
  const [remedialEntryNotice, setRemedialEntryNotice] = useState<{
    subject: string;
    className: string;
    attemptLabel: string;
    score: number;
    nextRemedialNum: number;
  } | null>(null);

  // Active Exam & Result State
  const [attempt, setAttempt] = useState<ExamAttempt | null>(null);
  const [allAttempts, setAllAttempts] = useState<ExamAttempt[]>([]);
  const [completedGroups, setCompletedGroups] = useState<CompletedSubjectGroup[]>([]);
  const [remedialRequests, setRemedialRequests] = useState<RemedialRequest[]>([]);
  const [remedialRequestModalOpen, setRemedialRequestModalOpen] = useState(false);
  const [remedialReasonInput, setRemedialReasonInput] = useState('');
  const [submittingRemedialRequest, setSubmittingRemedialRequest] = useState(false);
  const [refreshingRemedialStatus, setRefreshingRemedialStatus] = useState(false);
  const [remedialFeedbackMsg, setRemedialFeedbackMsg] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [questions, setQuestions] = useState<StudentQuestionView[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, StudentAnswerRecord>>({});

  // Per-Test Timer (configured by Admin & Guru on Token Mapel)
  const [testDurationSec, setTestDurationSec] = useState<number>(3600);
  const [remainingTestSec, setRemainingTestSec] = useState<number>(3600);

  const [cheatCount, setCheatCount] = useState(0);
  const [warningModal, setWarningModal] = useState<{
    count: number;
    title: string;
    message: string;
  } | null>(null);
  const [cheatBanner, setCheatBanner] = useState('');
  const [navigationNotice, setNavigationNotice] = useState('');
  const [questionNavOpen, setQuestionNavOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [windowBlurred, setWindowBlurred] = useState(false);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [hasUnsyncedDraft, setHasUnsyncedDraft] = useState(false);
  const [wifiSetupRemainingSec, setWifiSetupRemainingSec] = useState(0);
  const [wifiSetupUsesCount, setWifiSetupUsesCount] = useState(0);
  const [networkSafeNotice, setNetworkSafeNotice] = useState('');

  const deviceType = useMemo(() => detectDeviceType(), []);
  const lastCheatTimestampRef = useRef(0);
  const attemptRef = useRef<ExamAttempt | null>(null);
  const answersRef = useRef(answers);
  const remainingSecRef = useRef(remainingTestSec);
  const indexRef = useRef(currentIndex);
  const autoTimeoutTriggeredRef = useRef(false);
  const submittingExamRef = useRef(false);
  const isOnlineRef = useRef(isOnline);
  const lastOfflineAtRef = useRef(0);
  const lastNetworkEventAtRef = useRef(0);
  const wifiSetupUntilRef = useRef(0);
  const baselineScreenHeightRef = useRef(
    typeof window !== 'undefined' ? window.innerHeight : 0
  );
  const pendingLeaveRef = useRef<{
    kind: 'TAB_SWITCH' | 'WINDOW_BLUR';
    startedAt: number;
    wasOfflineOrRecent: boolean;
    networkChanged: boolean;
    quickSettingsCandidate: boolean;
    wifiMode: boolean;
    timerId: number | null;
    finalized: boolean;
  } | null>(null);
  const returnCheckTimerRef = useRef<number | null>(null);
  const syncInFlightRef = useRef(false);
  const pendingSyncRef = useRef<{
    answers?: Record<string, StudentAnswerRecord>;
    index?: number;
  } | null>(null);

  attemptRef.current = attempt;
  answersRef.current = answers;
  remainingSecRef.current = remainingTestSec;
  indexRef.current = currentIndex;
  isOnlineRef.current = isOnline;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const refreshStudentRemedialStatus = useCallback(async () => {
    if (phaseRef.current === 'exam') return;
    setRefreshingRemedialStatus(true);
    try {
      const res = await apiFetch<{
        completedGroups?: CompletedSubjectGroup[];
        remedialRequests?: RemedialRequest[];
        settings?: AssessmentSettings;
      }>('/api/exam/active', token);
      if (Array.isArray(res.completedGroups)) {
        setCompletedGroups(res.completedGroups);
      }
      if (Array.isArray(res.remedialRequests)) {
        setRemedialRequests(res.remedialRequests);
      }
      if (res.settings && onSettingsUpdatedRef.current) {
        onSettingsUpdatedRef.current(res.settings);
      }
    } catch {
      // ignore transient error
    } finally {
      setRefreshingRemedialStatus(false);
    }
  }, [token]);

  // Keep WebSocket connected for real-time online presence, remedial approval & period updates
  useRealtimeWebSocket(token, (evt) => {
    if (evt.type === 'sync:updated' && evt.area === 'settings') {
      apiFetch<{ settings: AssessmentSettings }>('/api/settings/public', null)
        .then((res) => {
          if (res.settings && onSettingsUpdatedRef.current) {
            onSettingsUpdatedRef.current(res.settings);
          }
        })
        .catch(() => {
          // ignore
        });
    } else if (evt.type === 'sync:updated' && (evt.area === 'remedial' || evt.area === 'rekap')) {
      void refreshStudentRemedialStatus();
    }
  });

  const saveDraftLocally = useCallback(
    (
      attemptId: string,
      draftAnswers: Record<string, StudentAnswerRecord>,
      draftRemainingSeconds: number,
      draftIndex: number
    ) => {
      try {
        localStorage.setItem(
          `tka_draft_${attemptId}`,
          JSON.stringify({
            answers: draftAnswers,
            remainingSeconds: draftRemainingSeconds,
            currentQuestionIndex: draftIndex,
            savedAt: Date.now(),
          })
        );
      } catch {
        // ignore storage quota errors
      }
    },
    []
  );

  const clearDraftLocally = useCallback((attemptId: string) => {
    try {
      localStorage.removeItem(`tka_draft_${attemptId}`);
    } catch {
      // ignore
    }
  }, []);

  const hydrateExamState = useCallback(
    (res: {
      mode: string;
      attempt?: ExamAttempt;
      allAttempts?: ExamAttempt[];
      completedGroups?: CompletedSubjectGroup[];
      remedialRequests?: RemedialRequest[];
      questions?: StudentQuestionView[];
    }) => {
      // Always clear stale blur/modals whenever transitioning into exam or result state
      setWindowBlurred(false);
      setWarningModal(null);
      setNavigationNotice('');
      setNetworkSafeNotice('');
      setQuestionNavOpen(false);
      setRemedialRequestModalOpen(false);
      wifiSetupUntilRef.current = 0;
      setWifiSetupRemainingSec(0);
      setWifiSetupUsesCount(0);
      autoTimeoutTriggeredRef.current = false;

      if (Array.isArray(res.completedGroups)) {
        setCompletedGroups(res.completedGroups);
      }
      if (Array.isArray(res.remedialRequests)) {
        setRemedialRequests(res.remedialRequests);
      }

      if (!res.attempt || !res.questions) {
        setPhase('entry');
        return;
      }

      let mergedAnswers = res.attempt.answers || {};
      const serverDuration = Math.max(60, res.attempt.testDurationSeconds || 3600);
      let mergedRemaining = Math.max(0, res.attempt.remainingSeconds ?? serverDuration);
      let mergedIndex = Math.max(
        0,
        Math.min(res.questions.length - 1, res.attempt.currentQuestionIndex || 0)
      );

      if (res.attempt.status === 'in_progress') {
        try {
          const rawDraft = localStorage.getItem(`tka_draft_${res.attempt.id}`);
          if (rawDraft) {
            const parsed = JSON.parse(rawDraft) as {
              answers?: Record<string, StudentAnswerRecord>;
              remainingSeconds?: number;
              currentQuestionIndex?: number;
            };
            if (parsed.answers) {
              mergedAnswers = { ...mergedAnswers, ...parsed.answers };
            }
            if (typeof parsed.remainingSeconds === 'number' && !Number.isNaN(parsed.remainingSeconds)) {
              // Preserve the smaller remaining time so timer never resets backward
              mergedRemaining = Math.max(0, Math.min(mergedRemaining, Math.floor(parsed.remainingSeconds)));
            }
            if (typeof parsed.currentQuestionIndex === 'number') {
              mergedIndex = Math.max(
                0,
                Math.min(res.questions.length - 1, parsed.currentQuestionIndex)
              );
            }
          }
        } catch {
          // ignore malformed local draft
        }
      } else {
        clearDraftLocally(res.attempt.id);
      }

      setAttempt(res.attempt);
      setAllAttempts(res.allAttempts || [res.attempt]);
      setQuestions(res.questions);
      setAnswers(mergedAnswers);
      setTestDurationSec(serverDuration);
      setRemainingTestSec(mergedRemaining);
      remainingSecRef.current = mergedRemaining;
      setCurrentIndex(mergedIndex);
      setCheatCount(res.attempt.cheatCount || 0);

      if (res.attempt.status === 'in_progress') {
        setPhase('exam');
      } else {
        setPhase('result');
      }
    },
    [clearDraftLocally]
  );

  // Check if student already has an active or completed attempt on mount/refresh
  const classListKey = currentUser.classes.join(',');
  useEffect(() => {
    setStudentName(currentUser.fullName);
    setClassName(currentUser.classes[0] || DEFAULT_CLASSES[0] || 'XA');
  }, [currentUser.id, currentUser.fullName, classListKey]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [res, clsRes] = await Promise.all([
          apiFetch<{
            mode: string;
            attempt?: ExamAttempt;
            allAttempts?: ExamAttempt[];
            completedGroups?: CompletedSubjectGroup[];
            remedialRequests?: RemedialRequest[];
            questions?: StudentQuestionView[];
            availableClasses?: string[];
            settings?: AssessmentSettings;
          }>('/api/exam/active', token),
          apiFetch<{ classes: string[] }>('/api/classes', token).catch(() => ({
            classes: DEFAULT_CLASSES,
          })),
        ]);
        if (!active) return;
        if (res.settings && onSettingsUpdatedRef.current) {
          onSettingsUpdatedRef.current(res.settings);
        }
        const dynamicClasses =
          clsRes.classes && clsRes.classes.length > 0
            ? clsRes.classes
            : res.availableClasses && res.availableClasses.length > 0
              ? res.availableClasses
              : DEFAULT_CLASSES;
        setServerClasses(dynamicClasses);

        if (Array.isArray(res.completedGroups)) {
          setCompletedGroups(res.completedGroups);
        }
        if (Array.isArray(res.remedialRequests)) {
          setRemedialRequests(res.remedialRequests);
        }

        if (res.mode === 'none') {
          setRemedialEntryNotice(null);
          setWindowBlurred(false);
          setPhase('entry');
        } else {
          setRemedialEntryNotice(null);
          hydrateExamState(res);
        }
      } catch (err) {
        const isUnauthorized =
          (err instanceof ApiError && err.status === 401) ||
          (err instanceof Error && /sesi tidak valid|telah berakhir|\b401\b/i.test(err.message));
        if (isUnauthorized && onSessionExpiredRef.current) {
          try {
            await new Promise((r) => window.setTimeout(r, 450));
            if (!active) return;
            await apiFetch('/api/auth/me', token);
            if (active) {
              setWindowBlurred(false);
              setPhase('entry');
            }
            return;
          } catch (verifyErr) {
            const stillUnauthorized =
              (verifyErr instanceof ApiError && verifyErr.status === 401) ||
              (verifyErr instanceof Error &&
                /sesi tidak valid|telah berakhir|\b401\b/i.test(verifyErr.message));
            if (stillUnauthorized && active) {
              onSessionExpiredRef.current(err instanceof Error ? err.message : undefined);
              return;
            }
          }
        }
        if (active) {
          setWindowBlurred(false);
          setPhase('entry');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [token, currentUser.id, classListKey, hydrateExamState]);

  const handleEnterExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setEntryError('');
    setSubmittingEntry(true);
    setWindowBlurred(false);
    try {
      const res = await apiFetch<{
        mode: string;
        attempt: ExamAttempt;
        allAttempts: ExamAttempt[];
        completedGroups?: CompletedSubjectGroup[];
        remedialRequests?: RemedialRequest[];
        questions: StudentQuestionView[];
      }>('/api/exam/enter', token, {
        method: 'POST',
        body: JSON.stringify({
          studentName: studentName.trim(),
          className: className.trim(),
          absentNumber: absentNumber.trim(),
          tokenCode: tokenCode.replace(/[\s\u200B-\u200D\uFEFF-]+/g, '').toUpperCase(),
          deviceType,
        }),
      });
      setRemedialEntryNotice(null);
      setNavigationNotice('');
      setQuestionNavOpen(false);
      setWindowBlurred(false);
      hydrateExamState(res);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : 'Gagal memulai asesmen.');
    } finally {
      setSubmittingEntry(false);
    }
  };

  const syncProgressToServer = useCallback(
    async (
      overrideAnswers?: Record<string, StudentAnswerRecord>,
      overrideIndex?: number,
      useKeepalive = false
    ) => {
      const att = attemptRef.current;
      if (!att || att.status !== 'in_progress') return;
      const payloadAnswers = overrideAnswers ?? answersRef.current;
      const payloadIndex = overrideIndex ?? indexRef.current;
      const payloadRemaining = Math.max(0, remainingSecRef.current);

      saveDraftLocally(att.id, payloadAnswers, payloadRemaining, payloadIndex);

      if (!useKeepalive && syncInFlightRef.current) {
        pendingSyncRef.current = { answers: payloadAnswers, index: payloadIndex };
        return;
      }

      if (!useKeepalive) {
        syncInFlightRef.current = true;
      }

      try {
        const res = await apiFetch<{
          ok?: boolean;
          finalized?: boolean;
          mode?: string;
          attempt?: ExamAttempt;
          allAttempts?: ExamAttempt[];
          completedGroups?: CompletedSubjectGroup[];
          remedialRequests?: RemedialRequest[];
          questions?: StudentQuestionView[];
        }>('/api/exam/save-progress', token, {
          method: 'POST',
          keepalive: useKeepalive,
          body: JSON.stringify({
            attemptId: att.id,
            currentQuestionIndex: payloadIndex,
            remainingSeconds: payloadRemaining,
            answers: payloadAnswers,
            deviceType,
          }),
        });
        setHasUnsyncedDraft(false);
        if (res.finalized && res.attempt) {
          pendingSyncRef.current = null;
          clearDraftLocally(att.id);
          hydrateExamState({
            mode: res.mode || 'result',
            attempt: res.attempt,
            allAttempts: res.allAttempts,
            completedGroups: res.completedGroups,
            remedialRequests: res.remedialRequests,
            questions: res.questions || questions,
          });
        }
      } catch {
        setHasUnsyncedDraft(true);
      } finally {
        if (!useKeepalive) {
          syncInFlightRef.current = false;
          const queued = pendingSyncRef.current;
          pendingSyncRef.current = null;
          if (queued && attemptRef.current?.status === 'in_progress') {
            void syncProgressToServer(queued.answers, queued.index, false);
          }
        }
      }
    },
    [token, deviceType, saveDraftLocally, clearDraftLocally, hydrateExamState, questions]
  );

  // Sync queued answers automatically whenever internet reconnects, page unloads, or network switches
  useEffect(() => {
    const markNetworkAdjustment = () => {
      lastNetworkEventAtRef.current = Date.now();
      if (pendingLeaveRef.current) {
        pendingLeaveRef.current.networkChanged = true;
        if (pendingLeaveRef.current.timerId !== null) {
          window.clearTimeout(pendingLeaveRef.current.timerId);
          pendingLeaveRef.current.timerId = null;
        }
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      isOnlineRef.current = true;
      markNetworkAdjustment();
      syncProgressToServer();
    };
    const handleOffline = () => {
      setIsOnline(false);
      isOnlineRef.current = false;
      lastOfflineAtRef.current = Date.now();
      markNetworkAdjustment();
    };
    const handleConnectionChange = () => {
      markNetworkAdjustment();
    };
    const handlePageHide = () => {
      syncProgressToServer(undefined, undefined, true);
    };

    type NetworkConnectionLike = {
      addEventListener?: (type: string, cb: () => void) => void;
      removeEventListener?: (type: string, cb: () => void) => void;
    };
    const navConn = (navigator as Navigator & { connection?: NetworkConnectionLike }).connection;

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pagehide', handlePageHide);
    navConn?.addEventListener?.('change', handleConnectionChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pagehide', handlePageHide);
      navConn?.removeEventListener?.('change', handleConnectionChange);
    };
  }, [syncProgressToServer]);

  const handleFinishExam = useCallback(
    async (reason = 'Tidak dikerjakan', autoTimeout = false) => {
      const att = attemptRef.current;
      if (!att || submittingExamRef.current) return;
      submittingExamRef.current = true;
      setSubmittingExam(true);
      setConfirmFinishOpen(false);
      setWindowBlurred(false);
      try {
        const res = await apiFetch<{
          mode: string;
          attempt: ExamAttempt;
          allAttempts: ExamAttempt[];
          completedGroups?: CompletedSubjectGroup[];
          questions: StudentQuestionView[];
        }>('/api/exam/submit', token, {
          method: 'POST',
          body: JSON.stringify({
            attemptId: att.id,
            answers: answersRef.current,
            remainingSeconds: autoTimeout ? 0 : Math.max(0, remainingSecRef.current),
            reason,
            autoTimeout,
          }),
        });
        clearDraftLocally(att.id);
        hydrateExamState(res);
      } catch (err) {
        autoTimeoutTriggeredRef.current = false;
        const msg = err instanceof Error ? err.message : 'Gagal mengumpulkan jawaban.';
        setNavigationNotice(msg);
      } finally {
        submittingExamRef.current = false;
        setSubmittingExam(false);
      }
    },
    [token, hydrateExamState, clearDraftLocally]
  );

  const reportCheatEvent = useCallback(
    async (
      eventType:
        | 'TAB_SWITCH'
        | 'WINDOW_BLUR'
        | 'SCREENSHOT_ATTEMPT'
        | 'COPY_PASTE_ATTEMPT'
        | 'CONTEXT_MENU'
        | 'DEVTOOLS_ATTEMPT',
      detail: string
    ) => {
      const att = attemptRef.current;
      if (!att || att.status !== 'in_progress') return;

      const isStrikeEvent =
        eventType === 'TAB_SWITCH' ||
        eventType === 'WINDOW_BLUR' ||
        eventType === 'SCREENSHOT_ATTEMPT' ||
        eventType === 'COPY_PASTE_ATTEMPT' ||
        eventType === 'DEVTOOLS_ATTEMPT';

      if (isStrikeEvent) {
        const now = Date.now();
        if (now - lastCheatTimestampRef.current < 1000) return;
        lastCheatTimestampRef.current = now;
      }

      const currentQ = questions[indexRef.current];

      try {
        const res = await apiFetch<{
          cheatCount: number;
          terminated: boolean;
          penaltyType?: 'none' | 'deduct_60' | 'cap_45' | 'terminated';
          remainingSeconds?: number;
          attempt: ExamAttempt;
          allAttempts?: ExamAttempt[];
          completedGroups?: CompletedSubjectGroup[];
        }>('/api/exam/cheat', token, {
          method: 'POST',
          body: JSON.stringify({
            attemptId: att.id,
            eventType,
            detail,
            questionNumber: indexRef.current + 1,
            currentQuestionId: currentQ?.id || '',
            remainingSeconds: Math.max(0, remainingSecRef.current),
            deviceType,
          }),
        });

        setCheatCount(res.cheatCount);
        if (typeof res.remainingSeconds === 'number') {
          const safeRem = Math.max(0, res.remainingSeconds);
          remainingSecRef.current = safeRem;
          setRemainingTestSec(safeRem);
          saveDraftLocally(att.id, answersRef.current, safeRem, indexRef.current);
        }

        if (Array.isArray(res.completedGroups)) {
          setCompletedGroups(res.completedGroups);
        }

        if (res.terminated) {
          setWindowBlurred(false);
          setWarningModal(null);
          clearDraftLocally(att.id);
          setAttempt(res.attempt);
          if (Array.isArray(res.allAttempts)) {
            setAllAttempts(res.allAttempts);
          } else {
            setAllAttempts((prev) => {
              const others = prev.filter((a) => a.id !== res.attempt.id);
              return [res.attempt, ...others];
            });
          }
          setPhase('result');
        } else if (isStrikeEvent && res.penaltyType === 'deduct_60') {
          setWarningModal({
            count: res.cheatCount,
            title: `Peringatan Pelanggaran (${res.cheatCount}/3) — Waktu Tes Terpotong 1 Menit`,
            message:
              'Anda terdeteksi keluar dari tab atau melakukan kecurangan. Sisa waktu tes otomatis dipotong 1 menit (60 detik). Pelanggaran ke-2 akan memangkas waktu sisa menjadi 45 detik, dan ke-3 otomatis menyelesaikan tes.',
          });
        } else if (isStrikeEvent && res.penaltyType === 'cap_45') {
          setWarningModal({
            count: res.cheatCount,
            title: `Peringatan Keras (${res.cheatCount}/3) — Sisa Waktu Tes 45 Detik`,
            message:
              'Pelanggaran ke-2 terdeteksi! Sisa waktu tes Anda sekarang tinggal 45 detik. Satu pelanggaran lagi akan otomatis menyelesaikan tes dan menyimpan nilai saat ini.',
          });
        } else {
          setCheatBanner(detail);
          window.setTimeout(() => setCheatBanner(''), 3500);
        }
      } catch {
        // ignore network hiccup
      }
    },
    [token, deviceType, questions, saveDraftLocally, clearDraftLocally]
  );

  // Per-Test Countdown Timer + Auto-Save Heartbeat (every 3s) — clean side effects without nested state updates
  useEffect(() => {
    if (phase !== 'exam' || questions.length === 0) return;

    let tickCount = 0;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());

      const nextRem = Math.max(0, remainingSecRef.current - 1);
      remainingSecRef.current = nextRem;
      setRemainingTestSec(nextRem);

      if (nextRem <= 0 && !autoTimeoutTriggeredRef.current) {
        autoTimeoutTriggeredRef.current = true;
        handleFinishExam('Tidak dikerjakan (Habis Waktu)', true);
        return;
      }

      tickCount++;
      if (tickCount % 3 === 0) {
        syncProgressToServer();
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [phase, questions.length, handleFinishExam, syncProgressToServer]);

  // Countdown for explicit Wi-Fi / Phone Settings grace window
  useEffect(() => {
    if (wifiSetupRemainingSec <= 0) return;
    const id = window.setInterval(() => {
      const rem = Math.max(0, Math.ceil((wifiSetupUntilRef.current - Date.now()) / 1000));
      setWifiSetupRemainingSec(rem);
    }, 500);
    return () => window.clearInterval(id);
  }, [wifiSetupRemainingSec]);

  const showSafeNetworkNotice = useCallback((msg: string) => {
    setNetworkSafeNotice(msg);
    window.setTimeout(() => {
      setNetworkSafeNotice((cur) => (cur === msg ? '' : cur));
    }, 4500);
  }, []);

  const activateWifiSetupMode = useCallback(() => {
    if (!isOnlineRef.current) {
      showSafeNetworkNotice(
        'Koneksi sedang terputus — Anda aman membuka Pengaturan Cepat (Quick Settings) atau Pengaturan Ponsel untuk menyetel Wi-Fi/Data.'
      );
      return;
    }
    if (wifiSetupUsesCount >= 3) {
      setNavigationNotice(
        'Batas fitur Setel Wi-Fi manual (3x) saat terhubung sudah terpakai. Jika koneksi terputus, pengecualian tetap aktif otomatis.'
      );
      return;
    }
    wifiSetupUntilRef.current = Date.now() + 45000;
    setWifiSetupRemainingSec(45);
    setWifiSetupUsesCount((c) => c + 1);
  }, [wifiSetupUsesCount, showSafeNetworkNotice]);

  // Strict Anti-Cheat Listeners (Tab Switch, Window Blur, Copy/Paste, PrintScreen, Context Menu)
  // Exempts Wi-Fi/data disconnect, Quick Settings panel on mobile, and explicit short Phone Settings Wi-Fi adjustment
  useEffect(() => {
    if (phase !== 'exam') {
      setWindowBlurred(false);
      if (pendingLeaveRef.current?.timerId !== null && pendingLeaveRef.current?.timerId !== undefined) {
        window.clearTimeout(pendingLeaveRef.current.timerId);
      }
      pendingLeaveRef.current = null;
      if (returnCheckTimerRef.current !== null) {
        window.clearTimeout(returnCheckTimerRef.current);
        returnCheckTimerRef.current = null;
      }
      return;
    }

    setWindowBlurred(false);
    baselineScreenHeightRef.current = window.innerHeight;

    const isMobileOrTablet =
      deviceType.includes('HP') ||
      deviceType.includes('Tablet') ||
      (('ontouchstart' in window || navigator.maxTouchPoints > 0) && window.innerWidth <= 1024);

    const isSplitScreenNow = () => {
      if (!isMobileOrTablet) return false;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return false;
      const baseH = baselineScreenHeightRef.current;
      return baseH > 400 && window.innerHeight < baseH * 0.72;
    };

    const clearPendingLeave = () => {
      if (pendingLeaveRef.current?.timerId !== null && pendingLeaveRef.current?.timerId !== undefined) {
        window.clearTimeout(pendingLeaveRef.current.timerId);
      }
      pendingLeaveRef.current = null;
    };

    const startOrUpgradeLeave = (kind: 'TAB_SWITCH' | 'WINDOW_BLUR') => {
      const now = Date.now();
      const wasOfflineOrRecent =
        !isOnlineRef.current ||
        now - lastOfflineAtRef.current < 15000 ||
        now - lastNetworkEventAtRef.current < 8000;
      const wifiMode = now < wifiSetupUntilRef.current;
      const quickSettingsCandidate =
        kind === 'WINDOW_BLUR' &&
        isMobileOrTablet &&
        document.visibilityState === 'visible' &&
        !isSplitScreenNow();

      if (returnCheckTimerRef.current !== null) {
        window.clearTimeout(returnCheckTimerRef.current);
        returnCheckTimerRef.current = null;
      }

      if (pendingLeaveRef.current && !pendingLeaveRef.current.finalized) {
        const cur = pendingLeaveRef.current;
        if (kind === 'TAB_SWITCH') {
          cur.kind = 'TAB_SWITCH';
          cur.quickSettingsCandidate = false;
        }
        cur.wasOfflineOrRecent = cur.wasOfflineOrRecent || wasOfflineOrRecent;
        cur.wifiMode = cur.wifiMode || wifiMode;
        if ((cur.wasOfflineOrRecent || cur.networkChanged) && cur.timerId !== null) {
          window.clearTimeout(cur.timerId);
          cur.timerId = null;
        }
        return;
      }

      const pending = {
        kind,
        startedAt: now,
        wasOfflineOrRecent,
        networkChanged: false,
        quickSettingsCandidate,
        wifiMode,
        timerId: null as number | null,
        finalized: false,
      };
      pendingLeaveRef.current = pending;

      if (!wasOfflineOrRecent) {
        const delayMs = wifiMode
          ? Math.max(1500, wifiSetupUntilRef.current - now + 500)
          : quickSettingsCandidate
            ? 15000
            : 2200;

        pending.timerId = window.setTimeout(() => {
          if (pending.finalized || pendingLeaveRef.current !== pending) return;
          const tNow = Date.now();
          const networkAdjustedNow =
            pending.wasOfflineOrRecent ||
            pending.networkChanged ||
            !isOnlineRef.current ||
            tNow - lastNetworkEventAtRef.current < 10000;

          if (networkAdjustedNow) {
            pending.networkChanged = true;
            pending.timerId = null;
            return;
          }

          pending.finalized = true;
          pending.timerId = null;
          reportCheatEvent(
            pending.kind,
            pending.kind === 'TAB_SWITCH'
              ? 'Siswa berpindah tab atau membuka aplikasi lain di luar pengaturan Wi-Fi'
              : 'Siswa keluar dari jendela aplikasi asesmen di luar pengaturan Wi-Fi'
          );
        }, delayMs);
      }
    };

    const evaluateReturnFromLeave = () => {
      setWindowBlurred(false);
      const pending = pendingLeaveRef.current;
      if (!pending) return;

      if (pending.timerId !== null) {
        window.clearTimeout(pending.timerId);
        pending.timerId = null;
      }
      if (pending.finalized) {
        pendingLeaveRef.current = null;
        return;
      }

      if (returnCheckTimerRef.current !== null) {
        window.clearTimeout(returnCheckTimerRef.current);
      }

      returnCheckTimerRef.current = window.setTimeout(() => {
        returnCheckTimerRef.current = null;
        if (pendingLeaveRef.current !== pending || pending.finalized) return;

        const now = Date.now();
        const networkAdjusted =
          pending.wasOfflineOrRecent ||
          pending.networkChanged ||
          !isOnlineRef.current ||
          now - lastNetworkEventAtRef.current < 8000;
        const quickSettingsSafe =
          pending.quickSettingsCandidate && now - pending.startedAt <= 15000;
        const wifiSetupSafe =
          pending.wifiMode && now <= wifiSetupUntilRef.current + 1500;

        pendingLeaveRef.current = null;

        if (networkAdjusted) {
          wifiSetupUntilRef.current = 0;
          setWifiSetupRemainingSec(0);
          showSafeNetworkNotice(
            'Penyesuaian Wi-Fi / gangguan koneksi terdeteksi — tidak dihitung sebagai pelanggaran.'
          );
          return;
        }
        if (quickSettingsSafe) {
          showSafeNetworkNotice(
            'Panel Pengaturan Cepat (Quick Settings) terdeteksi — tidak dihitung sebagai pelanggaran.'
          );
          return;
        }
        if (wifiSetupSafe) {
          wifiSetupUntilRef.current = 0;
          setWifiSetupRemainingSec(0);
          showSafeNetworkNotice(
            'Pengaturan Wi-Fi selesai — tidak dihitung sebagai pelanggaran.'
          );
          return;
        }

        pending.finalized = true;
        reportCheatEvent(
          pending.kind,
          pending.kind === 'TAB_SWITCH'
            ? 'Siswa berpindah tab atau membuka aplikasi lain selain Pengaturan Cepat / Wi-Fi'
            : 'Siswa keluar dari jendela asesmen selain Pengaturan Cepat / Wi-Fi'
        );
      }, 350);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        setWindowBlurred(true);
        syncProgressToServer(undefined, undefined, true);
        startOrUpgradeLeave('TAB_SWITCH');
      } else {
        syncProgressToServer();
        evaluateReturnFromLeave();
      }
    };

    const onWindowBlur = () => {
      setWindowBlurred(true);
      startOrUpgradeLeave('WINDOW_BLUR');
    };

    const onWindowFocus = () => {
      evaluateReturnFromLeave();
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
      setWindowBlurred(false);
      clearPendingLeave();
      if (returnCheckTimerRef.current !== null) {
        window.clearTimeout(returnCheckTimerRef.current);
        returnCheckTimerRef.current = null;
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('copy', onCopyOrPaste, true);
      document.removeEventListener('cut', onCopyOrPaste, true);
      document.removeEventListener('paste', onCopyOrPaste, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [phase, deviceType, reportCheatEvent, syncProgressToServer, showSafeNetworkNotice]);

  const currentQuestion = questions[currentIndex] || null;
  const currentAnswer = currentQuestion ? answers[currentQuestion.id] : undefined;

  const isQuestionAnswered = useCallback(
    (qId: string, ansMap: Record<string, StudentAnswerRecord> = answers): boolean => {
      const a = ansMap[qId];
      return Boolean(
        a &&
          ((a.selectedKeys && a.selectedKeys.length > 0) ||
            (a.bsAnswers && Object.keys(a.bsAnswers).length > 0) ||
            (a.matchingAnswers && Object.values(a.matchingAnswers).some((v) => Boolean(v))) ||
            (a.textAnswer && a.textAnswer.trim().length > 0))
      );
    },
    [answers]
  );

  const answeredCount = useMemo(() => {
    return questions.filter((q) => isQuestionAnswered(q.id, answers)).length;
  }, [questions, answers, isQuestionAnswered]);

  // Wait timer based on Admin/Guru configured test duration (if >= 30m -> 10m wait, else 1/3 duration)
  const minWaitSeconds = useMemo(() => {
    return testDurationSec >= 1800 ? 600 : Math.floor(testDurationSec / 3);
  }, [testDurationSec]);

  const elapsedSeconds = attempt
    ? Math.max(0, Math.floor((nowMs - new Date(attempt.startedAt).getTime()) / 1000))
    : 0;
  const remainingWaitSeconds = Math.max(0, minWaitSeconds - elapsedSeconds);

  const firstUnansweredIndex = useMemo(() => {
    return questions.findIndex((q) => !isQuestionAnswered(q.id, answers));
  }, [questions, answers, isQuestionAnswered]);

  const allQuestionsAnswered = firstUnansweredIndex === -1 && questions.length > 0;
  const isFinishLockedByWaitTimer =
    allQuestionsAnswered && remainingWaitSeconds > 0 && remainingTestSec > 0;

  const navigateToQuestion = useCallback(
    (targetIdx: number) => {
      const clamped = Math.max(0, Math.min(questions.length - 1, targetIdx));
      setCurrentIndex(clamped);
      indexRef.current = clamped;
      syncProgressToServer(undefined, clamped);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [questions.length, syncProgressToServer]
  );

  const attemptFinishFlow = useCallback(() => {
    if (firstUnansweredIndex >= 0) {
      setQuestionNavOpen(false);
      navigateToQuestion(firstUnansweredIndex);
      setNavigationNotice(
        `Soal No. ${firstUnansweredIndex + 1} belum dijawab! Anda diarahkan ke soal tersebut terlebih dahulu sebelum dapat menyelesaikan tes.`
      );
      return;
    }

    if (isFinishLockedByWaitTimer) {
      setNavigationNotice(
        `Seluruh soal telah dijawab. Durasi tes ${Math.round(testDurationSec / 60)} menit — tombol Selesaikan Tes aktif setelah ${formatSeconds(minWaitSeconds)} pengerjaan (tunggu ${formatSeconds(remainingWaitSeconds)} lagi).`
      );
      return;
    }

    setNavigationNotice('');
    setConfirmFinishOpen(true);
  }, [
    firstUnansweredIndex,
    navigateToQuestion,
    isFinishLockedByWaitTimer,
    remainingWaitSeconds,
    testDurationSec,
    minWaitSeconds,
  ]);

  const updateAnswerForCurrent = (patch: Partial<StudentAnswerRecord>) => {
    if (!currentQuestion) return;
    if (remainingTestSec <= 0) return;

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
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
    syncProgressToServer(nextAnswers, currentIndex);
  };

  const handleStartRemedial = async (
    targetSubject?: string,
    targetClass?: string,
    targetSemester?: SemesterType,
    targetAcademicYear?: string
  ) => {
    const subj = targetSubject || attempt?.subject;
    const cls = targetClass || attempt?.className;
    if (!subj || !cls) return;
    setWindowBlurred(false);
    setEntryError('');
    setRemedialFeedbackMsg(null);
    try {
      const res = await apiFetch<{
        mode: string;
        attempt: ExamAttempt;
        allAttempts: ExamAttempt[];
        completedGroups?: CompletedSubjectGroup[];
        remedialRequests?: RemedialRequest[];
        questions: StudentQuestionView[];
      }>('/api/exam/remedial', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: subj,
          className: cls,
          semester: targetSemester || attempt?.semester || activeSemester,
          academicYear: targetAcademicYear || attempt?.academicYear || activeAcademicYear,
          deviceType,
        }),
      });
      hydrateExamState(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memulai remedial.';
      setNavigationNotice(msg);
      setRemedialFeedbackMsg({ type: 'err', text: msg });
    }
  };

  const handleSubmitRemedialRequest = async (targetAttempt: ExamAttempt) => {
    setSubmittingRemedialRequest(true);
    setRemedialFeedbackMsg(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        alreadyPending?: boolean;
        request: RemedialRequest;
        remedialRequests: RemedialRequest[];
      }>('/api/exam/request-remedial', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: targetAttempt.subject,
          className: targetAttempt.className,
          semester: targetAttempt.semester || activeSemester,
          academicYear: targetAttempt.academicYear || activeAcademicYear,
          reason: remedialReasonInput.trim(),
        }),
      });
      if (Array.isArray(res.remedialRequests)) {
        setRemedialRequests(res.remedialRequests);
      }
      setRemedialReasonInput('');
      setRemedialRequestModalOpen(false);
      setRemedialFeedbackMsg({
        type: 'ok',
        text: res.alreadyPending
          ? 'Permintaan remedial Anda sudah tercatat dan sedang menunggu persetujuan Guru Mata Pelajaran.'
          : 'Permintaan remedial berhasil dikirim! Tunggu persetujuan dari Guru Mata Pelajaran sebelum mengerjakan ulang.',
      });
    } catch (err) {
      setRemedialFeedbackMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengirim permintaan remedial.',
      });
    } finally {
      setSubmittingRemedialRequest(false);
    }
  };

  if (phase === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-base font-semibold text-slate-700">Memuat data asesmen siswa...</p>
      </div>
    );
  }

  // ---------- PHASE 1: PENGISIAN DATA & TOKEN ----------
  if (phase === 'entry') {
    const classOptions =
      currentUser.classes && currentUser.classes.length > 0
        ? currentUser.classes
        : serverClasses;
    const dynamicTitle = getAssessmentTitle(activeSemester);

    return (
      <div className="min-h-screen bg-[#F4F7FC] flex flex-col">
        <header className="bg-gradient-to-r from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white border-b-4 border-[#F5B800] px-4 sm:px-6 py-3.5 shadow-sm">
          <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <DualLogoMark size="sm" surface="dark" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-300">
                  Provinsi Gorontalo
                </p>
                <span className="font-display text-lg sm:text-xl font-bold text-white">
                  SMAN 1 Batudaa Pantai
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm text-blue-100">
              <span className="rounded-lg bg-white/10 border border-white/20 px-3 py-1.5 font-semibold text-white">
                Semester {activeSemester} · TA {activeAcademicYear}
              </span>
              <span>
                Akun: <strong className="font-mono text-amber-200">{currentUser.username}</strong>
              </span>
              {completedGroups.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const firstGrp = completedGroups[0];
                    if (firstGrp && firstGrp.attempts.length > 0) {
                      const latestAtt = firstGrp.attempts[firstGrp.attempts.length - 1];
                      setAttempt(latestAtt);
                      setAllAttempts(firstGrp.attempts);
                    }
                    setWindowBlurred(false);
                    setPhase('result');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5B800] px-3.5 py-2 font-bold text-slate-950 hover:bg-amber-300 cursor-pointer"
                >
                  <FileText className="h-4 w-4" /> Lihat Hasil &amp; PDF ({completedGroups.length})
                </button>
              )}
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3.5 py-2 font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                <LogOut className="h-4 w-4" /> Keluar
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-3 sm:p-6 md:p-10">
          <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-8 items-stretch">
            {/* Institutional Brief Card */}
            <section className="lg:col-span-6 bg-gradient-to-br from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white rounded-2xl border-b-4 border-[#F5B800] shadow-lg p-5 sm:p-8 md:p-10 flex flex-col justify-between">
              <div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-7">
                  <DualLogoMark size="lg" surface="dark" />
                  <div>
                    <p className="text-sm font-bold tracking-wide text-amber-300">
                      Provinsi Gorontalo · SMAN 1 Batudaa Pantai
                    </p>
                    <h1 className="font-display text-2xl md:text-3xl font-extrabold tracking-tight text-white mt-0.5 leading-snug">
                      {dynamicTitle}
                    </h1>
                    <p className="text-sm font-semibold text-blue-100 mt-1">
                      Tahun Ajaran {activeAcademicYear}
                    </p>
                  </div>
                </div>

                <p className="text-blue-50 text-base md:text-lg leading-relaxed max-w-xl mb-8">
                  Platform evaluasi akademik terpadu SMAN 1 Batudaa Pantai untuk pelaksanaan {dynamicTitle} dengan pemantauan peserta secara langsung dan rekap hasil nilai permanen.
                </p>

                <div className="border-t border-white/20 pt-6">
                  <div>
                    <p className="text-base font-bold text-amber-300">Peserta Didik</p>
                    <p className="text-sm text-blue-100 mt-1">
                      Soal &amp; opsi acak, lanjut otomatis saat terputus, remedial, &amp; dokumen hasil PDF resmi.
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-8 pt-5 border-t border-white/20 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-blue-100">
                <span>6 Bentuk Soal Asesmen</span>
                <span className="text-amber-300" aria-hidden="true">·</span>
                <span>Anti Copy-Paste &amp; Screenshot</span>
                <span className="text-amber-300" aria-hidden="true">·</span>
                <span>Batas 3x Keluar Tab</span>
                <span className="text-amber-300" aria-hidden="true">·</span>
                <span>Hasil Asesmen Resmi</span>
              </div>
            </section>

            {/* Right Student Data & Token Entry Card */}
            <section className="lg:col-span-6 bg-white border border-blue-200/80 shadow-lg rounded-2xl p-5 sm:p-8 space-y-5 flex flex-col justify-center">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <p className="text-sm font-bold text-[#4A3880]">
                    Portal Peserta Didik · Semester {activeSemester} ({activeAcademicYear})
                  </p>
                  <h2 className="font-display text-2xl font-bold text-[#0B3B8C] mt-1">
                    {remedialEntryNotice
                      ? `Masuk Kembali dengan Token — Status Remedial ${remedialEntryNotice.nextRemedialNum}`
                      : 'Pengisian Data & Token Mata Pelajaran'}
                  </h2>
                  <p className="text-base text-slate-700 mt-1">
                    Masukkan token terbaru yang diberikan Guru atau Admin mata pelajaran.
                  </p>
                </div>
                <DualLogoMark size="sm" surface="light" />
              </div>

              {remedialEntryNotice && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 space-y-1">
                  <p className="font-bold">
                    Rekap {remedialEntryNotice.attemptLabel} ({remedialEntryNotice.subject} · Skor:{' '}
                    {remedialEntryNotice.score.toFixed(1)}) Sudah Tersimpan
                  </p>
                  <p>
                    Masukkan Token Mata Pelajaran terbaru di bawah untuk langsung mengerjakan seluruh soal dengan status{' '}
                    <strong>Remedial {remedialEntryNotice.nextRemedialNum}</strong>.
                  </p>
                </div>
              )}

              {entryError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-base font-medium text-red-900">
                  {entryError}
                </div>
              )}

              <form onSubmit={handleEnterExam} className="space-y-4">
                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">Nama Lengkap</label>
                  <input
                    type="text"
                    required
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    className="w-full rounded-lg border-2 border-slate-300 px-3.5 py-3 text-base font-medium text-slate-900 focus:border-[#0052CC] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Kelas</label>
                    <select
                      value={className}
                      onChange={(e) => setClassName(e.target.value)}
                      className="w-full rounded-lg border-2 border-slate-300 px-3.5 py-3 text-base font-medium text-slate-900 bg-white focus:border-[#0052CC] focus:outline-none"
                    >
                      {classOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Nomor Absen</label>
                    <input
                      type="text"
                      required
                      value={absentNumber}
                      onChange={(e) => setAbsentNumber(e.target.value)}
                      placeholder="Contoh: 07"
                      className="w-full rounded-lg border-2 border-slate-300 px-3.5 py-3 text-base font-mono font-semibold text-slate-900 focus:border-[#0052CC] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-bold text-slate-800 mb-1.5">
                    Token Mata Pelajaran
                  </label>
                  <div className="relative">
                    <KeyRound className="h-5 w-5 text-[#0B3B8C] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={tokenCode}
                      onChange={(e) =>
                        setTokenCode(e.target.value.replace(/[\s\u200B-\u200D\uFEFF-]+/g, '').toUpperCase())
                      }
                      placeholder="Masukkan 6 digit token dari Guru / Admin"
                      className="w-full rounded-lg border-2 border-slate-300 pl-11 pr-4 py-3 text-lg font-mono font-bold uppercase tracking-widest text-slate-900 focus:border-[#0052CC] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="rounded-xl bg-blue-50/60 border border-blue-200 p-4 text-sm text-slate-800 space-y-1.5 leading-relaxed">
                  <p className="font-bold text-[#0B3B8C]">Ketentuan Pelaksanaan {dynamicTitle}:</p>
                  <p>• Soal dan pilihan jawaban diacak berbeda untuk setiap peserta didik.</p>
                  <p>• Durasi waktu tes berlaku untuk keseluruhan soal sesuai pengaturan Guru/Admin.</p>
                  <p>• Menyetel Wi-Fi / data yang terputus lewat Panel Pengaturan Cepat (Quick Settings) atau Pengaturan Ponsel (izin Setel Wi-Fi 45 detik) tidak dianggap pelanggaran.</p>
                  <p>• Membuka tab/aplikasi lain, menyalin (copy-paste), screenshot, atau keluar layar di luar pengaturan Wi-Fi tetap tercatat sebagai pelanggaran (1x: -1 mnt, 2x: sisa 45 dtk, 3x: selesai otomatis).</p>
                  <p>• Progres jawaban dan sisa waktu tersimpan permanen jika terjadi gangguan jaringan.</p>
                </div>

                <button
                  type="submit"
                  disabled={submittingEntry}
                  className="w-full rounded-lg bg-[#0B3B8C] hover:bg-[#0052CC] border-b-2 border-[#F5B800] px-5 py-3.5 text-base font-bold text-white disabled:opacity-60 cursor-pointer transition-colors"
                >
                  {submittingEntry ? 'Memeriksa Token...' : 'Mulai Mengerjakan Soal'}
                </button>
              </form>
            </section>
          </div>
        </main>
      </div>
    );
  }

  // ---------- PHASE 3: HASIL ASESMEN & TRANSKRIP NILAI TERPADU (TERSEDIA SAAT LOGIN KEMBALI) ----------
  if (phase === 'result' && attempt) {
    const activeGroup =
      completedGroups.find(
        (g) =>
          g.subject === attempt.subject &&
          g.className === attempt.className &&
          (g.semester || DEFAULT_SEMESTER) === (attempt.semester || DEFAULT_SEMESTER) &&
          (g.academicYear || DEFAULT_ACADEMIC_YEAR) === (attempt.academicYear || DEFAULT_ACADEMIC_YEAR)
      ) ||
      completedGroups.find(
        (g) => g.subject === attempt.subject && g.className === attempt.className
      ) ||
      null;
    const displayAttempts = activeGroup ? activeGroup.attempts : allAttempts;
    const sortedAttempts = [...displayAttempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
    const latestAttempt = sortedAttempts[sortedAttempts.length - 1] || attempt;

    const resultSemester = latestAttempt.semester || activeSemester;
    const resultAcademicYear = latestAttempt.academicYear || activeAcademicYear;
    const resultTitle = getAssessmentResultTitle(resultSemester);
    const assessmentTitle = getAssessmentTitle(resultSemester);

    const isPassed = latestAttempt.score >= 70;
    const isTerminatedCheat = latestAttempt.status === 'terminated_cheat';
    const canRemedial = isTerminatedCheat && latestAttempt.attemptNumber < 4;
    const predicate = computeGradePredicate(latestAttempt.score);
    const latestCompletion = describeAttemptCompletion(latestAttempt);
    const docPrefix = resultSemester === 'Genap' ? 'ASAT' : 'ASAS';
    const docNumber = `HASIL-${docPrefix}/${resultAcademicYear.replace(/\//g, '-')}/${latestAttempt.id
      .slice(-6)
      .toUpperCase()}`;

    const transcriptGroups: CompletedSubjectGroup[] =
      completedGroups.length > 0
        ? completedGroups
        : [
            {
              subject: latestAttempt.subject,
              className: latestAttempt.className,
              semester: resultSemester,
              academicYear: resultAcademicYear,
              attempts: sortedAttempts,
            },
          ];

    const transcriptStats = transcriptGroups.reduce(
      (acc, grp) => {
        const gSorted = [...grp.attempts].sort((a, b) => a.attemptNumber - b.attemptNumber);
        const gLatest = gSorted[gSorted.length - 1];
        const gScore = gLatest?.score ?? 0;
        acc.sum += gScore;
        if (gScore >= 70) acc.passed += 1;
        return acc;
      },
      { sum: 0, passed: 0 }
    );
    const transcriptAverage =
      transcriptGroups.length > 0 ? transcriptStats.sum / transcriptGroups.length : 0;

    return (
      <div className="min-h-screen bg-[#F4F7FC] flex flex-col">
        <header className="bg-gradient-to-r from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white border-b-4 border-[#F5B800] px-3 sm:px-6 py-3 sm:py-3.5 sticky top-0 z-20 shadow-sm">
          <div className="max-w-5xl mx-auto flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <DualLogoMark size="sm" surface="dark" />
              <div className="min-w-0">
                <span className="font-display text-base sm:text-xl font-bold text-white block leading-snug">
                  {isTerminatedCheat
                    ? 'SMAN 1 Batudaa Pantai — Status Remedial Asesmen'
                    : `SMAN 1 Batudaa Pantai — ${resultTitle}`}
                </span>
                <p className="text-xs sm:text-sm font-semibold text-amber-200">
                  Tahun Ajaran {resultAcademicYear}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
              {!isTerminatedCheat && (
                <button
                  type="button"
                  onClick={() =>
                    downloadStudentResultPdf(
                      latestAttempt.studentName,
                      latestAttempt.studentUsername,
                      latestAttempt.className,
                      latestAttempt.absentNumber,
                      latestAttempt.subject,
                      sortedAttempts,
                      transcriptGroups,
                      { semester: resultSemester, academicYear: resultAcademicYear }
                    )
                  }
                  className="w-full sm:w-auto justify-center inline-flex items-center gap-1.5 rounded-lg bg-[#F5B800] px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300 cursor-pointer"
                >
                  <FileText className="h-4 w-4" /> Unduh Hasil Asesmen (PDF)
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setAbsentNumber(latestAttempt.absentNumber || '');
                  setClassName(latestAttempt.className || defaultUserClass);
                  setTokenCode('');
                  setRemedialEntryNotice(null);
                  setWindowBlurred(false);
                  setPhase('entry');
                }}
                className="flex-1 sm:flex-initial justify-center inline-flex items-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                <KeyRound className="h-4 w-4" /> Masuk Token
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="flex-1 sm:flex-initial justify-center inline-flex items-center gap-1.5 rounded-lg border border-white/30 bg-white/10 px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                <LogOut className="h-4 w-4" /> Keluar
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-5xl mx-auto w-full p-3 sm:p-6 space-y-5">
          {/* Subject switcher if student has finished multiple subjects */}
          {completedGroups.length > 1 && (
            <div className="bg-white border border-blue-200 rounded-xl p-3.5 flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-[#0B3B8C] px-1">Fokus Mapel Hasil Asesmen:</span>
              {completedGroups.map((grp) => {
                const latestGrpAtt = grp.attempts[grp.attempts.length - 1];
                const grpSem = grp.semester || latestGrpAtt?.semester || DEFAULT_SEMESTER;
                const grpYear = grp.academicYear || latestGrpAtt?.academicYear || DEFAULT_ACADEMIC_YEAR;
                const isSelected =
                  grp.subject === latestAttempt.subject &&
                  grp.className === latestAttempt.className &&
                  grpSem === resultSemester &&
                  grpYear === resultAcademicYear;
                return (
                  <button
                    key={`${grp.subject}::${grp.className}::${grpSem}::${grpYear}`}
                    type="button"
                    onClick={() => {
                      if (latestGrpAtt) {
                        setAttempt(latestGrpAtt);
                        setAllAttempts(grp.attempts);
                      }
                    }}
                    className={`rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0B3B8C] text-white border-[#0B3B8C]'
                        : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-blue-50'
                    }`}
                  >
                    {grp.subject} ({grp.className}) · Sem {grpSem} ·{' '}
                    <span className="font-mono">{latestGrpAtt?.score.toFixed(1)}</span>
                  </button>
                );
              })}
            </div>
          )}

          {navigationNotice && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">
              {navigationNotice}
            </div>
          )}

          {/* TERMINATED CHEAT / REMEDIAL LOCK SCREEN */}
          {isTerminatedCheat ? (
            <section className="bg-white border-2 border-red-300 rounded-2xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col items-center text-center space-y-2 border-b border-red-100 pb-6">
                <div className="h-14 w-14 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center">
                  <ShieldAlert className="h-7 w-7" />
                </div>
                <p className="text-sm font-bold tracking-wider text-red-700 uppercase">
                  Asesmen Dihentikan Paksa · Dokumen Hasil Tidak Diterbitkan
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
                  {latestCompletion.label}
                </h1>
                <p className="text-base text-slate-700 max-w-2xl leading-relaxed">
                  {latestCompletion.detail} Sesuai aturan sekolah, peserta didik yang dihentikan karena kecurangan tidak menerima dokumen hasil asesmen dan wajib mengikuti ujian ulang (Remedial).
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-slate-600 font-medium">Peserta &amp; Kelas</p>
                  <p className="font-bold text-slate-900 mt-1 text-base">
                    {latestAttempt.studentName} ({latestAttempt.className})
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-slate-600 font-medium">Mata Pelajaran &amp; Tahap</p>
                  <p className="font-bold text-slate-900 mt-1 text-base">
                    {latestAttempt.subject} · {latestAttempt.attemptLabel}
                  </p>
                </div>
                <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                  <p className="text-red-800 font-medium">Pelanggaran Tercatat</p>
                  <p className="font-mono font-bold text-red-900 mt-1 text-base">
                    {latestAttempt.cheatCount}/3 · Terjawab {countAttemptAnswered(latestAttempt)}/{latestAttempt.questionOrder.length}
                  </p>
                </div>
              </div>

              {canRemedial ? (
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => handleStartRemedial(latestAttempt.subject, latestAttempt.className)}
                    className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-6 py-3.5 text-base font-bold text-white hover:bg-amber-700 cursor-pointer"
                  >
                    <RotateCcw className="h-5 w-5" /> Kerjakan Remedial Sekarang (Tahap {latestAttempt.attemptNumber})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAbsentNumber(latestAttempt.absentNumber || '');
                      setClassName(latestAttempt.className);
                      setTokenCode('');
                      setWindowBlurred(false);
                      setRemedialEntryNotice({
                        subject: latestAttempt.subject,
                        className: latestAttempt.className,
                        attemptLabel: latestAttempt.attemptLabel,
                        score: latestAttempt.score,
                        nextRemedialNum: latestAttempt.attemptNumber,
                      });
                      setPhase('entry');
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3.5 text-base font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    <KeyRound className="h-5 w-5" /> Atau Masuk dengan Token Baru
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-center text-sm font-bold text-red-900">
                  Batas maksimal Remedial 1, 2, dan 3 telah tercapai. Hubungi Guru mata pelajaran atau Admin sekolah.
                </div>
              )}
            </section>
          ) : (
          /* OFFICIAL ASSESSMENT RESULT & TRANSCRIPT DOCUMENT */
          <article className="bg-white border-2 border-[#0B3B8C] rounded-2xl p-2 shadow-sm">
            <div className="border-2 border-[#F5B800] rounded-xl overflow-hidden">
              {/* Institutional Assessment Result Masthead */}
              <div className="bg-gradient-to-r from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white px-6 py-6 text-center space-y-2 border-b-4 border-[#F5B800]">
                <div className="flex justify-center mb-1">
                  <DualLogoMark size="lg" surface="dark" />
                </div>
                <p className="text-xs sm:text-sm font-bold tracking-widest text-amber-300 uppercase">
                  Pemerintah Provinsi Gorontalo · Dinas Pendidikan dan Kebudayaan
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                  SMAN 1 BATUDAA PANTAI
                </h1>
                <p className="text-base sm:text-lg font-bold text-blue-50 tracking-wide uppercase">
                  {resultTitle}
                </p>
                <p className="text-xs sm:text-sm font-mono text-amber-200">
                  Tahun Ajaran {resultAcademicYear} · Nomor Dokumen: {docNumber}
                </p>
              </div>

              <div className="p-4 sm:p-6 md:p-8 space-y-6 sm:space-y-7">
                {/* Assessment Citation & Identity Grid */}
                <div className="space-y-4">
                  <p className="text-center text-sm sm:text-base italic text-slate-700">
                    Laporan resmi capaian hasil dan transkrip akademik ini diberikan kepada peserta didik di bawah ini atas penyelesaian {assessmentTitle} Tahun Ajaran {resultAcademicYear}:
                  </p>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                    {/* Student Identity */}
                    <div className="lg:col-span-7 rounded-xl border border-blue-200 bg-slate-50 p-5 grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-sm">
                      <div>
                        <p className="text-slate-600 font-medium">Nama Lengkap Peserta</p>
                        <p className="font-display text-lg font-bold text-slate-900 mt-0.5">
                          {latestAttempt.studentName}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-600 font-medium">Username / ID Peserta</p>
                        <p className="font-mono text-base font-bold text-slate-900 mt-0.5">
                          {latestAttempt.studentUsername}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-600 font-medium">Kelas &amp; Nomor Absen</p>
                        <p className="font-bold text-slate-900 mt-0.5">
                          {latestAttempt.className} · Absen {latestAttempt.absentNumber}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-600 font-medium">Mata Pelajaran Fokus</p>
                        <p className="font-bold text-slate-900 mt-0.5">
                          {latestAttempt.subject} ({latestAttempt.attemptLabel})
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-600 font-medium">Periode Semester &amp; TA</p>
                        <p className="font-bold text-[#0B3B8C] mt-0.5">
                          Semester {resultSemester} · TA {resultAcademicYear}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-600 font-medium">Status Penyelesaian</p>
                        <p
                          className={`font-bold mt-0.5 ${
                            latestCompletion.tone === 'emerald'
                              ? 'text-emerald-800'
                              : latestCompletion.tone === 'red'
                                ? 'text-red-700'
                                : 'text-amber-800'
                          }`}
                        >
                          {latestCompletion.label}
                        </p>
                      </div>
                      <div className="sm:col-span-2">
                        <p className="text-slate-600 font-medium">Tanggal Penerbitan</p>
                        <p className="font-semibold text-slate-900 mt-0.5">
                          {new Date().toLocaleDateString('id-ID', { dateStyle: 'long' })}
                        </p>
                      </div>
                    </div>

                    {/* Score & Predicate Seal */}
                    <div
                      className={`lg:col-span-5 rounded-xl border p-5 flex flex-col justify-between text-center ${
                        isPassed
                          ? 'border-emerald-300 bg-emerald-50/70'
                          : 'border-amber-300 bg-amber-50/70'
                      }`}
                    >
                      <p className="text-xs sm:text-sm font-bold tracking-wider text-slate-700 uppercase">
                        Capaian Kompetensi ({latestAttempt.subject})
                      </p>
                      <div className="my-2">
                        <p
                          className={`font-mono text-5xl font-bold tabular-nums ${
                            isPassed ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {latestAttempt.score.toFixed(1)}
                        </p>
                        <p className="text-sm font-bold text-slate-900 mt-1">
                          Predikat: {predicate.letter} — {predicate.label}
                        </p>
                      </div>
                      <p
                        className={`text-sm font-bold ${
                          isPassed ? 'text-emerald-900' : 'text-amber-900'
                        }`}
                      >
                        {isPassed
                          ? 'Dinyatakan TUNTAS (KKM >= 70)'
                          : 'Selesai Dikerjakan (< 70)'}
                      </p>
                    </div>
                  </div>

                  {/* PDF & Navigation Action Bar */}
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        downloadStudentResultPdf(
                          latestAttempt.studentName,
                          latestAttempt.studentUsername,
                          latestAttempt.className,
                          latestAttempt.absentNumber,
                          latestAttempt.subject,
                          sortedAttempts,
                          transcriptGroups,
                          { semester: resultSemester, academicYear: resultAcademicYear }
                        )
                      }
                      className="inline-flex items-center gap-2 rounded-lg bg-[#0B3B8C] hover:bg-[#0052CC] border-b-2 border-[#F5B800] px-5 py-3 text-sm font-bold text-white cursor-pointer"
                    >
                      <FileText className="h-4 w-4" /> Unduh Hasil Asesmen &amp; Transkrip Nilai (PDF)
                    </button>
                    <button
                      type="button"
                      onClick={onLogout}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
                    >
                      <LogOut className="h-4 w-4" /> Kembali ke Halaman Login
                    </button>
                  </div>

                  {/* PERMINTAAN & PERSETUJUAN REMEDIAL (WAJIB DISETUJUI GURU MAPEL, BUKAN ADMIN) */}
                  {(() => {
                    const matchedReq =
                      remedialRequests.find((r) => r.attemptId === latestAttempt.id) || null;
                    const nextRemNumber = latestAttempt.attemptNumber;
                    const canStillRemedial = latestAttempt.attemptNumber < 4;

                    return (
                      <div className="rounded-xl border-2 border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="font-display text-base sm:text-lg font-bold text-[#0B3B8C]">
                              Pengajuan Remedial Mata Pelajaran ({latestAttempt.subject})
                            </h3>
                            <p className="text-sm text-slate-700 mt-0.5">
                              Siswa yang telah menyelesaikan soal sampai akhir dapat mengajukan remedial. Remedial hanya dapat dikerjakan jika disetujui oleh <strong>Guru Mata Pelajaran</strong> (bukan Admin).
                            </p>
                          </div>
                          {canStillRemedial && (
                            <button
                              type="button"
                              disabled={refreshingRemedialStatus}
                              onClick={() => void refreshStudentRemedialStatus()}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                            >
                              <RefreshCw className={`h-4 w-4 ${refreshingRemedialStatus ? 'animate-spin' : ''}`} />
                              Periksa Status
                            </button>
                          )}
                        </div>

                        {remedialFeedbackMsg && (
                          <div
                            className={`rounded-lg border px-4 py-3 text-sm font-semibold ${
                              remedialFeedbackMsg.type === 'ok'
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                                : 'border-red-300 bg-red-50 text-red-950'
                            }`}
                          >
                            {remedialFeedbackMsg.text}
                          </div>
                        )}

                        {!canStillRemedial ? (
                          <div className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700">
                            Batas maksimal kesempatan Remedial (Remedial 1, 2, dan 3) untuk mata pelajaran ini telah tercapai.
                          </div>
                        ) : matchedReq?.status === 'approved' ? (
                          <div className="rounded-xl border-2 border-emerald-400 bg-emerald-50 p-4 space-y-3">
                            <div className="flex items-start gap-3">
                              <CheckCircle2 className="h-6 w-6 text-emerald-700 shrink-0 mt-0.5" />
                              <div className="space-y-1">
                                <p className="text-base font-bold text-emerald-950">
                                  Permintaan {matchedReq.nextAttemptLabel} Disetujui oleh Guru Mata Pelajaran
                                </p>
                                <p className="text-sm text-emerald-900">
                                  Disetujui oleh: <strong>{matchedReq.reviewedByTeacherName || 'Guru Mata Pelajaran'}</strong>
                                  {matchedReq.reviewedAt
                                    ? ` · ${new Date(matchedReq.reviewedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}`
                                    : ''}
                                </p>
                                {matchedReq.reviewNote && (
                                  <p className="text-sm text-emerald-950 bg-white/70 border border-emerald-200 rounded-lg px-3 py-2 mt-1">
                                    Catatan Guru: {matchedReq.reviewNote}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleStartRemedial(
                                    latestAttempt.subject,
                                    latestAttempt.className,
                                    resultSemester,
                                    resultAcademicYear
                                  )
                                }
                                className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 px-5 py-3 text-sm sm:text-base font-bold text-white cursor-pointer shadow-xs"
                              >
                                <RotateCcw className="h-5 w-5" /> Mulai Kerjakan Remedial {nextRemNumber} Sekarang
                              </button>
                            </div>
                          </div>
                        ) : matchedReq?.status === 'pending' ? (
                          <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <Clock className="h-6 w-6 text-amber-700 shrink-0 mt-0.5" />
                              <div className="space-y-1">
                                <p className="text-base font-bold text-amber-950">
                                  Menunggu Persetujuan Guru Mata Pelajaran ({matchedReq.nextAttemptLabel})
                                </p>
                                <p className="text-sm text-amber-900">
                                  Diajukan pada{' '}
                                  {new Date(matchedReq.requestedAt).toLocaleString('id-ID', {
                                    dateStyle: 'short',
                                    timeStyle: 'short',
                                  })}
                                  {matchedReq.reason ? ` · Alasan: "${matchedReq.reason}"` : ''}
                                </p>
                              </div>
                            </div>
                            <span className="inline-flex items-center rounded-lg bg-amber-200/80 border border-amber-400 px-3 py-1.5 text-xs sm:text-sm font-bold text-amber-950 shrink-0">
                              Status: Menunggu Guru Mapel
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {matchedReq?.status === 'rejected' && (
                              <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-950 space-y-1">
                                <p className="font-bold">
                                  Permintaan {matchedReq.nextAttemptLabel} Sebelumnya Ditolak oleh Guru Mata Pelajaran (
                                  {matchedReq.reviewedByTeacherName || 'Guru Mapel'})
                                </p>
                                {matchedReq.reviewNote && (
                                  <p>Catatan Guru: {matchedReq.reviewNote}</p>
                                )}
                              </div>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <p className="text-sm text-slate-700">
                                Status saat ini: <strong>{latestAttempt.attemptLabel}</strong> (Skor:{' '}
                                <span className="font-mono font-bold">{latestAttempt.score.toFixed(1)}</span>) · Kesempatan berikutnya:{' '}
                                <strong>Remedial {nextRemNumber}</strong>
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setRemedialFeedbackMsg(null);
                                  setRemedialReasonInput('');
                                  setRemedialRequestModalOpen(true);
                                }}
                                className="inline-flex items-center gap-2 rounded-lg bg-amber-600 hover:bg-amber-700 px-5 py-2.5 text-sm sm:text-base font-bold text-white cursor-pointer"
                              >
                                <Send className="h-4 w-4" /> Ajukan Permintaan Remedial {nextRemNumber}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* SECTION A: MULTI-SUBJECT ACADEMIC TRANSCRIPT */}
                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                    <h2 className="font-display text-base sm:text-lg font-bold text-[#0B3B8C]">
                      A. Transkrip Nilai Akademik Seluruh Mata Pelajaran
                    </h2>
                    <span className="text-sm font-mono font-bold text-slate-700">
                      Rata-Rata Transkrip: {transcriptAverage.toFixed(2)} · Tuntas:{' '}
                      {transcriptStats.passed}/{transcriptGroups.length} Mapel
                    </span>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-sm">
                      <thead className="bg-[#0B3B8C] text-white text-sm font-semibold">
                        <tr>
                          <th className="px-3 py-3 text-left">No</th>
                          <th className="px-3 py-3 text-left">Mata Pelajaran</th>
                          <th className="px-3 py-3 text-left">Kelas</th>
                          <th className="px-3 py-3 text-right">Murni</th>
                          <th className="px-3 py-3 text-right">Rem 1</th>
                          <th className="px-3 py-3 text-right">Rem 2</th>
                          <th className="px-3 py-3 text-right">Rem 3</th>
                          <th className="px-3 py-3 text-right">Skor Akhir</th>
                          <th className="px-3 py-3 text-center">Predikat</th>
                          <th className="px-3 py-3 text-left">Ketuntasan &amp; Penyelesaian</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {transcriptGroups.map((grp, idx) => {
                          const gSorted = [...grp.attempts].sort(
                            (a, b) => a.attemptNumber - b.attemptNumber
                          );
                          const murni = gSorted.find((a) => a.attemptNumber === 1);
                          const rem1 = gSorted.find((a) => a.attemptNumber === 2);
                          const rem2 = gSorted.find((a) => a.attemptNumber === 3);
                          const rem3 = gSorted.find((a) => a.attemptNumber === 4);
                          const gLatest = gSorted[gSorted.length - 1];
                          const gScore = gLatest?.score ?? 0;
                          const gPred = computeGradePredicate(gScore);
                          const gComp = gLatest ? describeAttemptCompletion(gLatest) : null;
                          const gSem = grp.semester || gLatest?.semester || DEFAULT_SEMESTER;
                          const gYear = grp.academicYear || gLatest?.academicYear || DEFAULT_ACADEMIC_YEAR;
                          return (
                            <tr key={`${grp.subject}::${grp.className}::${gSem}::${gYear}`} className="hover:bg-slate-50">
                              <td className="px-3 py-3 font-mono text-slate-700">{idx + 1}</td>
                              <td className="px-3 py-3 font-bold text-slate-900">
                                <p>{grp.subject}</p>
                                <p className="text-xs font-normal text-slate-600">
                                  Sem {gSem} · {gYear}
                                </p>
                              </td>
                              <td className="px-3 py-3 text-slate-800">{grp.className}</td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums">
                                {murni ? murni.score.toFixed(1) : '-'}
                              </td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                                {rem1 ? rem1.score.toFixed(1) : '-'}
                              </td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                                {rem2 ? rem2.score.toFixed(1) : '-'}
                              </td>
                              <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                                {rem3 ? rem3.score.toFixed(1) : '-'}
                              </td>
                              <td className="px-3 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                                {gScore.toFixed(1)}
                              </td>
                              <td className="px-3 py-3 text-center font-mono font-bold text-slate-900">
                                {gPred.letter}
                              </td>
                              <td className="px-3 py-3 text-sm">
                                <p
                                  className={`font-bold ${
                                    gScore >= 70 ? 'text-emerald-800' : 'text-amber-800'
                                  }`}
                                >
                                  {gScore >= 70 ? 'Tuntas (>=70)' : 'Selesai (<70)'}
                                </p>
                                {gComp && (
                                  <p className="text-xs sm:text-sm text-slate-600">{gComp.shortLabel}</p>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* SECTION B: ATTEMPT HISTORY & COMPLETION MODE */}
                <section className="space-y-2.5">
                  <div className="border-b border-slate-200 pb-2">
                    <h2 className="font-display text-base sm:text-lg font-bold text-[#4A3880]">
                      B. Riwayat Pengerjaan &amp; Keterangan Penyelesaian — {latestAttempt.subject}
                    </h2>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-sm font-bold text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-3 text-left">Tahap</th>
                          <th className="px-3 py-3 text-left">Waktu Selesai &amp; Durasi</th>
                          <th className="px-3 py-3 text-right">Terjawab</th>
                          <th className="px-3 py-3 text-right">Keluar Tab</th>
                          <th className="px-3 py-3 text-right">Skor</th>
                          <th className="px-3 py-3 text-left">Status Penyelesaian</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {sortedAttempts.map((a) => {
                          const comp = describeAttemptCompletion(a);
                          return (
                            <tr key={a.id}>
                              <td className="px-3 py-3 font-bold text-slate-900">
                                {a.attemptLabel}
                              </td>
                              <td className="px-3 py-3 text-sm font-mono text-slate-700">
                                {a.finishedAt
                                  ? new Date(a.finishedAt).toLocaleString('id-ID', {
                                      dateStyle: 'short',
                                      timeStyle: 'short',
                                    })
                                  : 'Berlangsung'}{' '}
                                · {formatAttemptDurationUsed(a)}
                              </td>
                              <td className="px-3 py-3 text-right font-mono text-sm tabular-nums">
                                {countAttemptAnswered(a)}/{a.questionOrder.length}
                              </td>
                              <td className="px-3 py-3 text-right font-mono text-sm tabular-nums">
                                {a.cheatCount}/3
                              </td>
                              <td className="px-3 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                                {a.score.toFixed(2)}
                              </td>
                              <td className="px-3 py-3 text-sm">
                                <span
                                  className={`font-bold ${
                                    comp.tone === 'emerald'
                                      ? 'text-emerald-800'
                                      : comp.tone === 'red'
                                        ? 'text-red-700'
                                        : comp.tone === 'amber'
                                          ? 'text-amber-800'
                                          : 'text-sky-800'
                                  }`}
                                >
                                  {comp.label}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* SECTION C: QUESTION MASTERY SUMMARY + OFFICIAL SIGNATURE */}
                <section className="space-y-4">
                  <div className="border-b border-slate-200 pb-2">
                    <h2 className="font-display text-base sm:text-lg font-bold text-[#0B3B8C]">
                      C. Rincian Ketuntasan Butir Soal ({latestAttempt.attemptLabel})
                    </h2>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {latestAttempt.questionOrder.map((qId, idx) => {
                      const rec = latestAttempt.answers[qId];
                      const ratio =
                        typeof rec?.manualScoreRatio === 'number'
                          ? rec.manualScoreRatio
                          : rec?.autoScoreRatio ?? 0;
                      const pct = Math.round(ratio * 100);
                      const isUnanswered = Boolean(rec?.unansweredReason);
                      return (
                        <div
                          key={qId}
                          className={`rounded-lg border px-3 py-2.5 text-sm flex items-center justify-between ${
                            isUnanswered
                              ? 'border-slate-200 bg-slate-50 text-slate-600'
                              : pct >= 70
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                                : pct > 0
                                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                                  : 'border-red-200 bg-red-50 text-red-900'
                          }`}
                        >
                          <span className="font-mono font-bold">No. {idx + 1}</span>
                          <span className="font-mono font-bold tabular-nums">
                            {isUnanswered ? 'Kosong' : `${pct}%`}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Institutional Validation Signature Block */}
                  <div className="pt-6 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-4 text-sm text-slate-700">
                    <div className="space-y-1">
                      <p className="font-bold text-slate-900">
                        Dokumen {resultTitle} Digital Sah
                      </p>
                      <p>
                        Dicetak melalui Sistem Asesmen SMAN 1 Batudaa Pantai · No. {docNumber}
                      </p>
                    </div>
                    <div className="sm:text-right space-y-1">
                      <p>
                        Batudaa Pantai,{' '}
                        {new Date().toLocaleDateString('id-ID', { dateStyle: 'long' })}
                      </p>
                      <p>Kepala Sekolah / Guru Pengampu Asesmen,</p>
                      <p className="pt-6 font-bold text-slate-900">SMAN 1 Batudaa Pantai</p>
                    </div>
                  </div>
                </section>
              </div>
            </div>
          </article>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1 pb-4">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
            >
              <LogOut className="h-4 w-4" /> Kembali ke Halaman Login
            </button>
          </div>
        </main>

        {/* MODAL AJUKAN PERMINTAAN REMEDIAL KE GURU MATA PELAJARAN */}
        {remedialRequestModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-xl">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-lg sm:text-xl font-bold text-[#0B3B8C]">
                    Ajukan Permintaan Remedial {latestAttempt.attemptNumber}
                  </h3>
                  <p className="text-sm text-slate-700 mt-1">
                    {latestAttempt.subject} · Kelas {latestAttempt.className} · Skor Saat Ini:{' '}
                    <strong className="font-mono">{latestAttempt.score.toFixed(1)}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={submittingRemedialRequest}
                  onClick={() => setRemedialRequestModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="rounded-xl bg-blue-50 border border-blue-200 p-3.5 text-sm text-blue-950 leading-relaxed">
                Permintaan ini hanya dapat disetujui oleh <strong>Guru Mata Pelajaran {latestAttempt.subject}</strong> (bukan Admin). Setelah disetujui Guru, tombol <strong>Mulai Kerjakan Remedial</strong> akan langsung terbuka.
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-800 mb-1.5">
                  Alasan / Catatan untuk Guru Mata Pelajaran (Opsional)
                </label>
                <textarea
                  rows={3}
                  value={remedialReasonInput}
                  onChange={(e) => setRemedialReasonInput(e.target.value)}
                  maxLength={400}
                  placeholder="Contoh: Ingin memperbaiki nilai karena kurang teliti saat mengerjakan soal..."
                  className="w-full rounded-lg border-2 border-slate-300 px-3.5 py-2.5 text-sm sm:text-base text-slate-900 focus:border-[#0B3B8C] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={submittingRemedialRequest}
                  onClick={() => setRemedialRequestModalOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-60"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={submittingRemedialRequest}
                  onClick={() => void handleSubmitRemedialRequest(latestAttempt)}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B3B8C] hover:bg-[#0052CC] px-5 py-2.5 text-sm font-bold text-white cursor-pointer disabled:opacity-60"
                >
                  <Send className="h-4 w-4" />
                  {submittingRemedialRequest ? 'Mengirim...' : 'Kirim Permintaan ke Guru Mapel'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------- PHASE 2: ASSESSMENT EXAM ENGINE ----------
  const progressPct =
    questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  return (
    <div
      className={`min-h-screen bg-[#F4F7FC] flex flex-col tka-exam-protected ${
        windowBlurred && phase === 'exam' ? 'blur-md' : ''
      }`}
    >
      {/* Exam Header (Per-Test Timer & Integrated Question Navigator — Zero Overlap on All Devices) */}
      <header className="bg-gradient-to-r from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white px-3 sm:px-5 py-2.5 sm:py-3 sticky top-0 z-30 border-b-4 border-[#F5B800] shadow-sm">
        <div className="max-w-7xl mx-auto space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-4">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
              <DualLogoMark size="xs" surface="dark" />
              <div className="min-w-0">
                <p className="font-display text-sm sm:text-base font-bold text-white leading-tight truncate">
                  {getAssessmentShortTitle(attempt?.semester || activeSemester)} · {attempt?.subject} ({attempt?.className})
                </p>
                <p className="text-xs sm:text-sm text-blue-100 truncate">
                  {attempt?.studentName} · Absen {attempt?.absentNumber} · {attempt?.attemptLabel}
                </p>
              </div>
            </div>

            {/* Desktop Progress Bar */}
            <div className="flex-1 max-w-xs hidden lg:block">
              <div className="flex items-center justify-between text-xs sm:text-sm text-slate-200 mb-1">
                <span>Progres Pengerjaan</span>
                <span className="font-mono font-semibold tabular-nums">
                  {answeredCount}/{questions.length} ({progressPct}%)
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-sky-400 transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Timer + Tab Counter + Action Controls */}
            <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto">
              <div className="flex items-center gap-3 sm:gap-4">
                <div className="text-left sm:text-right">
                  <p className="text-xs text-blue-100 leading-none">Sisa Waktu</p>
                  <p
                    className={`font-mono text-base sm:text-lg font-bold tabular-nums flex items-center gap-1 mt-0.5 ${
                      remainingTestSec <= 60 ? 'text-red-300' : 'text-amber-300'
                    }`}
                  >
                    <Clock className="h-4 w-4 shrink-0" />
                    {formatSeconds(remainingTestSec)}
                  </p>
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-xs text-blue-100 leading-none">Keluar Tab</p>
                  <p
                    className={`font-mono text-base sm:text-lg font-bold tabular-nums mt-0.5 ${
                      cheatCount > 0 ? 'text-red-300' : 'text-emerald-300'
                    }`}
                  >
                    {cheatCount}/3
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setQuestionNavOpen(true)}
                  title="Buka Daftar Nomor Soal"
                  className="rounded-lg bg-white text-slate-900 hover:bg-blue-50 px-2.5 sm:px-3 py-2 min-h-[40px] text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <LayoutGrid className="h-4 w-4 text-[#0B3B8C] shrink-0" />
                  <span>
                    Soal {currentIndex + 1}/{questions.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={activateWifiSetupMode}
                  title="Aktifkan izin sementara untuk menyetel Wi-Fi / Data melalui Pengaturan Cepat atau Pengaturan Ponsel"
                  className={`rounded-lg px-2.5 sm:px-3 py-2 min-h-[40px] text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 border cursor-pointer ${
                    wifiSetupRemainingSec > 0
                      ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                      : 'border-slate-500 bg-slate-800/90 text-slate-100 hover:bg-slate-700'
                  }`}
                >
                  <Wifi className="h-4 w-4 shrink-0" />
                  <span>{wifiSetupRemainingSec > 0 ? `Wi-Fi (${wifiSetupRemainingSec}d)` : 'Wi-Fi'}</span>
                </button>

                <button
                  type="button"
                  disabled={isFinishLockedByWaitTimer}
                  onClick={attemptFinishFlow}
                  className={`rounded-lg px-3 sm:px-4 py-2 min-h-[40px] text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                    isFinishLockedByWaitTimer
                      ? 'bg-slate-700 text-slate-200 cursor-not-allowed'
                      : 'bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer'
                  }`}
                >
                  {isFinishLockedByWaitTimer ? (
                    <>
                      <Lock className="h-4 w-4 shrink-0" /> Tunggu {formatSeconds(remainingWaitSeconds)}
                    </>
                  ) : (
                    'Selesaikan Tes'
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Slim Mobile & Tablet Progress Bar */}
          <div className="lg:hidden flex items-center gap-2.5 pt-0.5">
            <div className="flex-1 h-2 rounded-full bg-slate-900/60 overflow-hidden">
              <div
                className="h-full bg-[#F5B800] transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="text-xs font-mono font-semibold text-blue-100 tabular-nums shrink-0">
              {answeredCount}/{questions.length} terjawab ({progressPct}%)
            </span>
          </div>
        </div>
      </header>

      {(!isOnline || hasUnsyncedDraft) && (
        <div className="bg-amber-600 text-white text-sm font-semibold text-center py-2.5 px-4">
          Gangguan koneksi terdeteksi — Anda bebas menyetel Wi-Fi / Data melalui Pengaturan Cepat atau Pengaturan Ponsel tanpa dianggap pelanggaran. Jawaban &amp; sisa waktu tetap tersimpan aman di perangkat.
        </div>
      )}

      {wifiSetupRemainingSec > 0 && (
        <div className="bg-sky-700 text-white text-sm font-medium py-2.5 px-4">
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Mode Setel Wi-Fi Aktif ({wifiSetupRemainingSec} detik):</strong> Silakan buka Panel Pengaturan Cepat (Quick Settings) atau Pengaturan Ponsel untuk menyetel Wi-Fi/Data. Membuka aplikasi lain tetap dianggap pelanggaran.
            </span>
            <button
              type="button"
              onClick={() => {
                wifiSetupUntilRef.current = 0;
                setWifiSetupRemainingSec(0);
              }}
              className="underline text-sm font-bold shrink-0 cursor-pointer"
            >
              Selesai
            </button>
          </div>
        </div>
      )}

      {networkSafeNotice && (
        <div className="bg-emerald-700 text-white text-sm font-semibold text-center py-2.5 px-4">
          {networkSafeNotice}
        </div>
      )}

      {cheatBanner && (
        <div className="bg-red-700 text-white text-sm font-semibold text-center py-2.5 px-4">
          {cheatBanner}
        </div>
      )}

      {navigationNotice && (
        <div className="bg-amber-100 border-b border-amber-300 text-amber-950 text-sm font-semibold py-2.5 px-4">
          <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
            <span>{navigationNotice}</span>
            <button
              type="button"
              onClick={() => setNavigationNotice('')}
              className="underline text-sm font-bold shrink-0 cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {isFinishLockedByWaitTimer && (
        <div className="bg-sky-50 border-b border-sky-200 text-sky-950 text-sm py-2.5 px-4">
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span>
              Semua soal terjawab. Durasi tes:{' '}
              <strong>{Math.round(testDurationSec / 60)} menit</strong> — tombol Selesaikan Tes aktif setelah{' '}
              <strong>{formatSeconds(minWaitSeconds)}</strong> waktu pengerjaan.
            </span>
            <span className="font-mono font-bold text-sky-900">
              Aktif dalam: {formatSeconds(remainingWaitSeconds)}
            </span>
          </div>
        </div>
      )}

      {/* TKA Full-Width Question Stage */}
      <main className="flex-1 max-w-5xl mx-auto w-full p-2.5 sm:p-4 md:p-6">
        <section className="bg-white border border-slate-200 rounded-xl sm:rounded-2xl p-4 sm:p-6 md:p-8 space-y-5 sm:space-y-6 shadow-xs">
          {currentQuestion && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-mono font-bold text-slate-900 text-base">
                    SOAL NO. {currentIndex + 1} DARI {questions.length}
                  </span>
                  <span className="text-slate-400" aria-hidden="true">
                    ·
                  </span>
                  {currentQuestion.type === 'PGK' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-300 bg-indigo-50 px-3 py-1 text-sm font-bold text-indigo-900">
                      PILIHAN GANDA KOMPLEKS · LEBIH DARI 1 JAWABAN (3 OPSI)
                    </span>
                  ) : currentQuestion.type === 'PG' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-3 py-1 text-sm font-bold text-sky-900">
                      PILIHAN GANDA BIASA · PILIH 1 JAWABAN
                    </span>
                  ) : (
                    <span className="font-bold text-sky-900">
                      {QUESTION_TYPE_LABELS[currentQuestion.type]}
                    </span>
                  )}
                </div>
                <span className="font-mono text-sm text-slate-700 tabular-nums">
                  Sisa waktu tes: <strong className="text-slate-900">{formatSeconds(remainingTestSec)}</strong>
                </span>
              </div>

              {/* Stimulus & Question Text (100% synced with Teacher's Bank Soal) */}
              <RichQuestionRenderer
                html={currentQuestion.promptHtml}
                chartConfig={currentQuestion.chartConfig}
                className="text-base sm:text-lg"
              />

              {/* Answer Input Widgets by Question Type */}
              <div className="pt-4 border-t border-slate-100">
                {/* a. Pilihan Ganda (5 options, 1 answer — Radio style) */}
                {currentQuestion.type === 'PG' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-sm text-slate-700 pb-1">
                      <span className="font-bold text-sky-900">
                        Pilih <strong>1 jawaban</strong> yang paling benar:
                      </span>
                      <span className="font-mono text-slate-700">
                        Pilihan Anda:{' '}
                        <strong className="text-slate-900">
                          {currentAnswer?.selectedKeys?.[0]
                            ? ['A', 'B', 'C', 'D', 'E'][
                                currentQuestion.options.findIndex(
                                  (o) => o.id === currentAnswer.selectedKeys?.[0]
                                )
                              ] || currentAnswer.selectedKeys[0]
                            : 'Belum dipilih'}
                        </strong>
                      </span>
                    </div>
                    {currentQuestion.options.map((opt, idx) => {
                      const labelLetter = ['A', 'B', 'C', 'D', 'E'][idx] || opt.id;
                      const selected = currentAnswer?.selectedKeys?.[0] === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateAnswerForCurrent({ selectedKeys: [opt.id] })}
                          className={`w-full text-left rounded-xl border p-3.5 sm:p-4 flex items-start gap-3 sm:gap-3.5 transition-colors cursor-pointer min-w-0 ${
                            selected
                              ? 'border-sky-600 bg-sky-50 text-slate-900'
                              : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-900'
                          }`}
                        >
                          <span
                            className={`h-8 w-8 rounded-full font-mono text-sm font-bold flex items-center justify-center shrink-0 border-2 ${
                              selected
                                ? 'bg-sky-700 border-sky-700 text-white'
                                : 'bg-white border-slate-400 text-slate-800'
                            }`}
                          >
                            {labelLetter}
                          </span>
                          <div className="min-w-0 flex-1 pt-0.5">
                            <RichQuestionRenderer html={opt.textHtml} className="text-base" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* b. Pilihan Ganda Kompleks (5 options, 3 answers — Distinct Checkbox Card & Multi-Select Banner) */}
                {currentQuestion.type === 'PGK' && (() => {
                  const currentKeys = currentAnswer?.selectedKeys || [];
                  const reachedMax = currentKeys.length >= 3;
                  return (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="text-sm text-indigo-950">
                          <p className="font-bold">
                            PILIHAN GANDA KOMPLEKS (Lebih dari 1 Jawaban)
                          </p>
                          <p className="text-indigo-900 mt-0.5">
                            Centang <strong>tepat 3 opsi jawaban</strong> yang benar di bawah ini.
                            {reachedMax
                              ? ' (Maksimal 3 opsi tercapai — klik opsi tercentang untuk mengganti)'
                              : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {[0, 1, 2].map((slot) => (
                            <span
                              key={slot}
                              className={`h-7 px-2.5 rounded border text-xs font-mono font-bold flex items-center justify-center ${
                                slot < currentKeys.length
                                  ? 'bg-indigo-700 border-indigo-700 text-white'
                                  : 'bg-white border-indigo-300 text-indigo-500'
                              }`}
                            >
                              {slot < currentKeys.length ? '✓' : slot + 1}
                            </span>
                          ))}
                          <span className="ml-1 font-mono text-sm font-bold text-indigo-950">
                            {currentKeys.length}/3
                          </span>
                        </div>
                      </div>

                      {currentQuestion.options.map((opt, idx) => {
                        const labelLetter = ['A', 'B', 'C', 'D', 'E'][idx] || opt.id;
                        const selected = currentKeys.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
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
                            className={`w-full text-left rounded-xl border-2 p-3.5 sm:p-4 flex items-start gap-3 sm:gap-3.5 transition-colors cursor-pointer min-w-0 ${
                              selected
                                ? 'border-indigo-600 bg-indigo-50/70 text-slate-900'
                                : reachedMax
                                  ? 'border-slate-200 bg-slate-50/60 text-slate-600 hover:bg-slate-50'
                                  : 'border-slate-300 bg-white hover:border-indigo-300 hover:bg-indigo-50/20 text-slate-900'
                            }`}
                          >
                            <span
                              className={`h-8 w-8 rounded-md font-mono text-sm font-bold flex items-center justify-center shrink-0 border-2 ${
                                selected
                                  ? 'bg-indigo-700 border-indigo-700 text-white'
                                  : 'bg-white border-indigo-400 text-indigo-800'
                              }`}
                            >
                              {selected ? <Check className="h-4 w-4" /> : labelLetter}
                            </span>
                            <div className="min-w-0 flex-1 pt-0.5">
                              <RichQuestionRenderer html={opt.textHtml} className="text-base" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}

                {/* c. Benar - Salah (3 statements — stacked cards on mobile, structured table on tablet/desktop) */}
                {currentQuestion.type === 'BS' && (
                  <>
                    {/* Mobile Cards (< md) */}
                    <div className="md:hidden space-y-3">
                      {currentQuestion.bsStatements.map((st, idx) => {
                        const val = currentAnswer?.bsAnswers?.[st.id];
                        return (
                          <div
                            key={st.id}
                            className="rounded-xl border border-slate-300 bg-white p-4 space-y-3"
                          >
                            <div className="flex items-start gap-2.5 text-slate-900 min-w-0">
                              <span className="font-mono font-bold text-[#0B3B8C] shrink-0">
                                {idx + 1}.
                              </span>
                              <div className="min-w-0 flex-1">
                                <RichQuestionRenderer html={st.textHtml} className="text-base" />
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  updateAnswerForCurrent({
                                    bsAnswers: {
                                      ...(currentAnswer?.bsAnswers || {}),
                                      [st.id]: true,
                                    },
                                  })
                                }
                                className={`min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-bold border cursor-pointer transition-colors ${
                                  val === true
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                Benar
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateAnswerForCurrent({
                                    bsAnswers: {
                                      ...(currentAnswer?.bsAnswers || {}),
                                      [st.id]: false,
                                    },
                                  })
                                }
                                className={`min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-bold border cursor-pointer transition-colors ${
                                  val === false
                                    ? 'bg-red-600 text-white border-red-600'
                                    : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                Salah
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Tablet & Desktop Table (md+) */}
                    <div className="hidden md:block border border-slate-300 rounded-xl overflow-x-auto bg-white">
                      <table className="w-full text-base">
                        <thead className="bg-slate-50 text-sm font-bold text-slate-800 border-b border-slate-200">
                          <tr>
                            <th className="p-4 text-left">Pernyataan</th>
                            <th className="p-4 text-center w-28">Benar</th>
                            <th className="p-4 text-center w-28">Salah</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {currentQuestion.bsStatements.map((st, idx) => {
                            const val = currentAnswer?.bsAnswers?.[st.id];
                            return (
                              <tr key={st.id}>
                                <td className="p-4 text-slate-900">
                                  <div className="flex items-start gap-2.5 min-w-0">
                                    <span className="font-mono font-bold text-slate-700 shrink-0">
                                      {idx + 1}.
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <RichQuestionRenderer html={st.textHtml} className="text-base" />
                                    </div>
                                  </div>
                                </td>
                                <td className="p-4 text-center">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateAnswerForCurrent({
                                        bsAnswers: {
                                          ...(currentAnswer?.bsAnswers || {}),
                                          [st.id]: true,
                                        },
                                      })
                                    }
                                    className={`px-4 py-2 rounded-lg text-sm font-bold border cursor-pointer ${
                                      val === true
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                                    }`}
                                  >
                                    Benar
                                  </button>
                                </td>
                                <td className="p-4 text-center">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateAnswerForCurrent({
                                        bsAnswers: {
                                          ...(currentAnswer?.bsAnswers || {}),
                                          [st.id]: false,
                                        },
                                      })
                                    }
                                    className={`px-4 py-2 rounded-lg text-sm font-bold border cursor-pointer ${
                                      val === false
                                        ? 'bg-red-600 text-white border-red-600'
                                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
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
                  </>
                )}

                {/* d. Menjodohkan (3 statements, 5 options — 1-to-1 unique option lock) */}
                {currentQuestion.type === 'MENJODOHKAN' && (() => {
                  const chosenMap = currentAnswer?.matchingAnswers || {};
                  const optionOwnerIndex = new Map<string, number>();
                  currentQuestion.matchingStatements.forEach((item, sIdx) => {
                    const pairedOpt = chosenMap[item.id];
                    if (pairedOpt && !optionOwnerIndex.has(pairedOpt)) {
                      optionOwnerIndex.set(pairedOpt, sIdx);
                    }
                  });

                  return (
                    <div className="space-y-4">
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                          <p className="text-sm font-bold text-slate-800">
                            Daftar 5 Opsi Jawaban (Setiap opsi hanya dapat dijodohkan ke 1 pernyataan):
                          </p>
                        </div>
                        {currentQuestion.options.map((opt, idx) => {
                          const ownerIdx = optionOwnerIndex.get(opt.id);
                          const letter = ['A', 'B', 'C', 'D', 'E'][idx] || opt.id;
                          return (
                            <div
                              key={opt.id}
                              className={`text-sm sm:text-base flex items-start justify-between gap-2 rounded-lg px-3 py-2 ${
                                ownerIdx !== undefined
                                  ? 'bg-sky-50 text-sky-950 border border-sky-200'
                                  : 'text-slate-800'
                              }`}
                            >
                              <div className="flex items-start gap-2 min-w-0 flex-1">
                                <span className="font-mono font-bold text-slate-900 shrink-0">
                                  {letter}.
                                </span>
                                <div className="min-w-0 flex-1">
                                  <RichQuestionRenderer html={opt.textHtml} className="text-sm sm:text-base" />
                                </div>
                              </div>
                              {ownerIdx !== undefined && (
                                <span className="font-mono text-xs sm:text-sm font-bold text-sky-800 shrink-0">
                                  Dipasangkan ke P{ownerIdx + 1}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <div className="space-y-3">
                        {currentQuestion.matchingStatements.map((ms, idx) => {
                          const chosen = chosenMap[ms.id] || '';
                          return (
                            <div
                              key={ms.id}
                              className="rounded-xl border border-slate-300 p-3.5 sm:p-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                            >
                              <div className="text-base text-slate-900 flex items-start gap-2 min-w-0 flex-1">
                                <span className="font-mono font-bold text-slate-700 shrink-0">
                                  P{idx + 1}.
                                </span>
                                <div className="min-w-0 flex-1">
                                  <RichQuestionRenderer html={ms.textHtml} className="text-base" />
                                </div>
                              </div>
                              <select
                                value={chosen}
                                onChange={(e) => {
                                  const nextOptId = e.target.value;
                                  const nextMap: Record<string, string> = { ...chosenMap };
                                  if (!nextOptId) {
                                    delete nextMap[ms.id];
                                  } else {
                                    // Safety check: prevent duplicate selection across statements
                                    const takenIdx = optionOwnerIndex.get(nextOptId);
                                    if (takenIdx !== undefined && takenIdx !== idx) {
                                      return;
                                    }
                                    nextMap[ms.id] = nextOptId;
                                  }
                                  updateAnswerForCurrent({ matchingAnswers: nextMap });
                                }}
                                className="rounded-lg border border-slate-300 px-3.5 py-2.5 min-h-[44px] text-sm sm:text-base font-semibold bg-white w-full md:w-80 lg:w-96 shrink-0 text-slate-900"
                              >
                                <option value="">
                                  {chosen ? '-- Kosongkan / Lepas Pasangan --' : '-- Pilih Pasangan --'}
                                </option>
                                {currentQuestion.options.map((opt, oIdx) => {
                                  const ownerIdx = optionOwnerIndex.get(opt.id);
                                  const isTakenElsewhere =
                                    ownerIdx !== undefined && ownerIdx !== idx;
                                  const letter = ['A', 'B', 'C', 'D', 'E'][oIdx] || opt.id;
                                  const plainPreview = opt.textHtml
                                    .replace(/<[^>]+>/g, ' ')
                                    .replace(/\s+/g, ' ')
                                    .trim()
                                    .slice(0, 50);
                                  return (
                                    <option
                                      key={opt.id}
                                      value={opt.id}
                                      disabled={isTakenElsewhere}
                                    >
                                      {letter}. {plainPreview}
                                      {isTakenElsewhere
                                        ? ` (Sudah dipakai di P${ownerIdx + 1})`
                                        : ''}
                                    </option>
                                  );
                                })}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* e. Isian Singkat (Ketik manual saja, anti copy-paste) */}
                {currentQuestion.type === 'ISIAN' && (
                  <div className="space-y-2">
                    <label className="block text-sm font-bold text-slate-800">
                      Ketik Jawaban Singkat Anda (Paste dinonaktifkan):
                    </label>
                    <input
                      type="text"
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
                      className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-base font-medium text-slate-900 select-text focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                )}

                {/* f. Uraian / Essay (Ketik manual saja, anti copy-paste) */}
                {currentQuestion.type === 'URAIAN' && (
                  <div className="space-y-2">
                    <label className="block text-sm font-bold text-slate-800">
                      Ketik Jawaban Uraian / Essay Anda (Paste dinonaktifkan):
                    </label>
                    <textarea
                      rows={6}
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
                      className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-base font-medium text-slate-900 leading-relaxed select-text focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                )}
              </div>

              {/* Navigation Buttons */}
              <div className="pt-5 border-t border-slate-200 grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-3">
                <button
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => navigateToQuestion(currentIndex - 1)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 sm:px-4 py-3 min-h-[46px] text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4 shrink-0" />
                  <span>Sebelumnya</span>
                </button>

                <button
                  type="button"
                  onClick={() => updateAnswerForCurrent({ isFlagged: !currentAnswer?.isFlagged })}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3.5 sm:px-4 py-3 min-h-[46px] text-sm font-semibold cursor-pointer ${
                    currentAnswer?.isFlagged
                      ? 'border-amber-500 bg-amber-50 text-amber-900'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <Flag className="h-4 w-4 shrink-0" />
                  <span>{currentAnswer?.isFlagged ? 'Ditandai Ragu' : 'Ragu-ragu'}</span>
                </button>

                {currentIndex < questions.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setNavigationNotice('');
                      navigateToQuestion(currentIndex + 1);
                    }}
                    className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-5 py-3 min-h-[46px] text-sm sm:text-base font-bold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <span>Simpan &amp; Lanjut</span>
                    <ChevronRight className="h-4 w-4 shrink-0" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isFinishLockedByWaitTimer}
                    onClick={attemptFinishFlow}
                    className={`col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-5 py-3 min-h-[46px] text-sm sm:text-base font-bold ${
                      isFinishLockedByWaitTimer
                        ? 'bg-slate-300 text-slate-700 cursor-not-allowed'
                        : 'bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer'
                    }`}
                  >
                    {isFinishLockedByWaitTimer ? (
                      <>
                        <Lock className="h-4 w-4 shrink-0" /> Selesai Aktif dalam{' '}
                        {formatSeconds(remainingWaitSeconds)}
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4 shrink-0" /> Kumpulkan Jawaban
                      </>
                    )}
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </main>

      {/* POPUP DAFTAR NOMOR SOAL (MINIMIZED TOP-RIGHT TRIGGER) */}
      {questionNavOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 flex items-start justify-end p-4 pt-20 sm:p-6 sm:pt-20"
          onClick={() => setQuestionNavOpen(false)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-xl max-h-[82vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">Daftar Nomor Soal</h2>
                <p className="text-sm text-slate-600 mt-0.5">
                  Klik nomor untuk berpindah soal. Pekerjaan tersimpan otomatis.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuestionNavOpen(false)}
                className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {questions.map((q, idx) => {
                const rec = answers[q.id];
                const isAnswered = isQuestionAnswered(q.id, answers);
                const isCurrent = idx === currentIndex;

                let cls = 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50';
                if (rec?.isFlagged) cls = 'bg-amber-100 border-amber-400 text-amber-950';
                else if (isAnswered) cls = 'bg-emerald-600 border-emerald-600 text-white';

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setQuestionNavOpen(false);
                      navigateToQuestion(idx);
                    }}
                    className={`h-11 rounded-lg border font-mono text-sm font-bold transition-all cursor-pointer ${cls} ${
                      isCurrent ? 'ring-2 ring-slate-900 ring-offset-2' : ''
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <div className="border-t border-slate-100 pt-3 text-sm text-slate-700 space-y-1.5">
              <div className="flex items-center justify-between">
                <span>Terjawab</span>
                <span className="font-mono font-bold text-emerald-800 tabular-nums">
                  {answeredCount}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Belum Terjawab</span>
                <span className="font-mono font-bold text-slate-800 tabular-nums">
                  {questions.length - answeredCount}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Syarat Min. Selesai</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatSeconds(minWaitSeconds)} ({formatSeconds(elapsedSeconds)} berlalu)
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Perangkat Aktif</span>
                <span className="font-semibold text-slate-900">{deviceType}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3-STRIKE EXIT TAB / CHEAT WARNING MODAL */}
      {warningModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4">
          <div className="bg-white border border-red-300 rounded-2xl max-w-md w-full p-6 space-y-4 text-center">
            <div className="h-12 w-12 rounded-full bg-red-100 text-red-700 flex items-center justify-center mx-auto">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h3 className="font-display text-xl font-bold text-red-900">
              {warningModal.title}
            </h3>
            <p className="text-base text-slate-800 leading-relaxed">{warningModal.message}</p>
            <button
              type="button"
              onClick={() => {
                setWindowBlurred(false);
                setWarningModal(null);
              }}
              className="w-full rounded-lg bg-red-700 py-3 text-base font-semibold text-white hover:bg-red-800 cursor-pointer"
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
              <h3 className="font-display text-xl font-bold text-slate-900">
                Konfirmasi Selesai Asesmen
              </h3>
            </div>
            <p className="text-base text-slate-700 leading-relaxed">
              Anda telah menjawab <strong className="text-slate-900">{answeredCount}</strong> dari{' '}
              <strong className="text-slate-900">{questions.length}</strong> soal. Yakin ingin mengumpulkan seluruh jawaban sekarang?
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmFinishOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800"
              >
                Periksa Kembali
              </button>
              <button
                type="button"
                disabled={submittingExam}
                onClick={() => handleFinishExam('Tidak dikerjakan', false)}
                className="px-5 py-2 rounded-lg bg-emerald-600 text-sm sm:text-base font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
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
