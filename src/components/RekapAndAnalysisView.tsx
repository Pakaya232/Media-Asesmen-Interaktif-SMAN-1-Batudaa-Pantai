import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Save,
  Search,
  Send,
  ShieldAlert,
  TableProperties,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AssessmentSettings,
  CheatLogEntry,
  ExamAttempt,
  Question,
  QuestionAnalysisItem,
  RemedialRequest,
  SemesterType,
  SubjectToken,
  UserAccount,
} from '../types';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_ACADEMIC_YEARS,
  DEFAULT_SEMESTER,
  QUESTION_TYPE_LABELS,
  normalizeSemester,
} from '../types';
import { apiFetch } from '../utils/api';
import {
  countAttemptAnswered,
  describeAttemptCompletion,
  downloadStudentResultPdf,
  exportCanvaSheetWorkbook,
  formatAttemptDurationUsed,
  type RekapSummaryRow,
} from '../utils/exportPdfAndSheet';
import { RichQuestionRenderer } from './RichQuestionRenderer';

interface RekapAndAnalysisViewProps {
  token: string;
  currentUserRole: 'admin' | 'teacher';
  summaries: RekapSummaryRow[];
  attempts: ExamAttempt[];
  questionAnalysis: QuestionAnalysisItem[];
  questions: Question[];
  teachers: UserAccount[];
  students: UserAccount[];
  tokens: SubjectToken[];
  cheatLogs: CheatLogEntry[];
  remedialRequests?: RemedialRequest[];
  subjects: string[];
  classes: string[];
  filterSubject: string;
  filterClass: string;
  onFilterSubjectChange: (v: string) => void;
  onFilterClassChange: (v: string) => void;
  filterSemester?: '' | SemesterType;
  filterAcademicYear?: string;
  onFilterSemesterChange?: (v: '' | SemesterType) => void;
  onFilterAcademicYearChange?: (v: string) => void;
  assessmentSettings?: AssessmentSettings;
  requestedSubTab?: {
    tab: 'scores' | 'history' | 'remedial' | 'items' | 'cheats' | 'sheet';
    seq: number;
  } | null;
  onRefresh: () => Promise<void>;
  onDeletedIds?: (ids: string[]) => void;
  onNotify?: (type: 'ok' | 'err', text: string) => void;
}

export function RekapAndAnalysisView({
  token,
  currentUserRole,
  summaries,
  attempts,
  questionAnalysis,
  questions,
  teachers,
  students,
  tokens,
  cheatLogs,
  remedialRequests = [],
  subjects,
  classes,
  filterSubject,
  filterClass,
  onFilterSubjectChange,
  onFilterClassChange,
  filterSemester = '',
  filterAcademicYear = '',
  onFilterSemesterChange,
  onFilterAcademicYearChange,
  assessmentSettings,
  requestedSubTab,
  onRefresh,
  onDeletedIds,
  onNotify,
}: RekapAndAnalysisViewProps) {
  const [subTab, setSubTab] = useState<'scores' | 'history' | 'remedial' | 'items' | 'cheats' | 'sheet'>('scores');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'normal' | 'forced' | 'in_progress'>('all');
  const [remedialStatusFilter, setRemedialStatusFilter] = useState<
    'all' | 'pending' | 'approved' | 'rejected' | 'consumed'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<
    'name_asc' | 'name_desc' | 'score_desc' | 'score_asc' | 'class' | 'recent'
  >('name_asc');
  const [selectedStudentSummary, setSelectedStudentSummary] = useState<RekapSummaryRow | null>(null);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>('');
  const [gradingSaving, setGradingSaving] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    title: string;
    subtitle: string;
    attemptIds: string[];
    closeModalOnDelete?: boolean;
  } | null>(null);
  const [deletingAttempts, setDeletingAttempts] = useState(false);
  const [reviewModal, setReviewModal] = useState<{
    req: RemedialRequest;
    decision: 'approve' | 'reject';
  } | null>(null);
  const [reviewNoteInput, setReviewNoteInput] = useState('');
  const [reviewingRequest, setReviewingRequest] = useState(false);

  useEffect(() => {
    if (requestedSubTab?.tab) {
      setSubTab(requestedSubTab.tab);
    }
  }, [requestedSubTab]);

  const questionMap = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

  const availableYears = useMemo(() => {
    const set = new Set<string>(assessmentSettings?.academicYears || DEFAULT_ACADEMIC_YEARS);
    if (assessmentSettings?.activeAcademicYear) set.add(assessmentSettings.activeAcademicYear);
    for (const a of attempts) if (a.academicYear) set.add(a.academicYear);
    for (const q of questions) if (q.academicYear) set.add(q.academicYear);
    return Array.from(set).filter(Boolean);
  }, [assessmentSettings, attempts, questions]);

  const filteredSummaries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summaries.filter((s) => {
      const sSem = normalizeSemester(s.semester || s.attempts[0]?.semester || DEFAULT_SEMESTER);
      const sYear = s.academicYear || s.attempts[0]?.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (filterSemester && sSem !== filterSemester) return false;
      if (filterAcademicYear && sYear !== filterAcademicYear) return false;
      if (!q) return true;
      return `${s.studentName} ${s.studentUsername} ${s.className} ${s.subject} ${sSem} ${sYear}`
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'name_desc') return b.studentName.localeCompare(a.studentName, 'id');
      if (sortBy === 'score_desc') return b.finalScore - a.finalScore || a.studentName.localeCompare(b.studentName, 'id');
      if (sortBy === 'score_asc') return a.finalScore - b.finalScore || a.studentName.localeCompare(b.studentName, 'id');
      if (sortBy === 'class') {
        const cmp = a.className.localeCompare(b.className, 'id');
        return cmp !== 0 ? cmp : a.studentName.localeCompare(b.studentName, 'id');
      }
      return a.studentName.localeCompare(b.studentName, 'id');
    });
  }, [summaries, searchQuery, sortBy, filterSemester, filterAcademicYear]);

  const sortedHistoryAttempts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = attempts.filter((att) => {
      const aSem = normalizeSemester(att.semester || DEFAULT_SEMESTER);
      const aYear = att.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (filterSubject && att.subject !== filterSubject) return false;
      if (filterClass && att.className !== filterClass) return false;
      if (filterSemester && aSem !== filterSemester) return false;
      if (filterAcademicYear && aYear !== filterAcademicYear) return false;
      if (q) {
        const hay = `${att.studentName} ${att.studentUsername} ${att.className} ${att.subject} ${att.attemptLabel} ${aSem} ${aYear}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name_asc') return a.studentName.localeCompare(b.studentName, 'id');
      if (sortBy === 'name_desc') return b.studentName.localeCompare(a.studentName, 'id');
      if (sortBy === 'score_desc') return b.score - a.score;
      if (sortBy === 'score_asc') return a.score - b.score;
      if (sortBy === 'class') return a.className.localeCompare(b.className, 'id');
      const tA = new Date(a.finishedAt || a.startedAt).getTime();
      const tB = new Date(b.finishedAt || b.startedAt).getTime();
      return tB - tA;
    });
  }, [attempts, filterSubject, filterClass, filterSemester, filterAcademicYear, searchQuery, sortBy]);

  const historyStats = useMemo(() => {
    let normal = 0;
    let forced = 0;
    let inProgress = 0;
    for (const att of sortedHistoryAttempts) {
      const code = describeAttemptCompletion(att).code;
      if (code === 'normal' || code === 'teacher_finish') normal += 1;
      else if (code === 'in_progress') inProgress += 1;
      else forced += 1;
    }
    return { total: sortedHistoryAttempts.length, normal, forced, inProgress };
  }, [sortedHistoryAttempts]);

  const filteredHistoryAttempts = useMemo(() => {
    if (historyFilter === 'all') return sortedHistoryAttempts;
    return sortedHistoryAttempts.filter((att) => {
      const code = describeAttemptCompletion(att).code;
      if (historyFilter === 'normal') return code === 'normal' || code === 'teacher_finish';
      if (historyFilter === 'in_progress') return code === 'in_progress';
      return code === 'timeout' || code === 'cheat' || code === 'teacher_kick';
    });
  }, [sortedHistoryAttempts, historyFilter]);

  const filteredRemedialRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = remedialRequests.filter((r) => {
      const rSem = normalizeSemester(r.semester || DEFAULT_SEMESTER);
      const rYear = r.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (filterSubject && r.subject !== filterSubject) return false;
      if (filterClass && r.className !== filterClass) return false;
      if (filterSemester && rSem !== filterSemester) return false;
      if (filterAcademicYear && rYear !== filterAcademicYear) return false;
      if (q) {
        const hay = `${r.studentName} ${r.studentUsername} ${r.className} ${r.subject} ${r.nextAttemptLabel} ${r.reason} ${rSem} ${rYear}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const statusOrder: Record<string, number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
      consumed: 3,
    };
    return [...list].sort((a, b) => {
      const pa = statusOrder[a.status] ?? 9;
      const pb = statusOrder[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      return b.requestedAt.localeCompare(a.requestedAt);
    });
  }, [remedialRequests, filterSubject, filterClass, filterSemester, filterAcademicYear, searchQuery]);

  const remedialStats = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let consumed = 0;
    for (const r of filteredRemedialRequests) {
      if (r.status === 'pending') pending += 1;
      else if (r.status === 'approved') approved += 1;
      else if (r.status === 'rejected') rejected += 1;
      else if (r.status === 'consumed') consumed += 1;
    }
    return {
      total: filteredRemedialRequests.length,
      pending,
      approved,
      rejected,
      consumed,
    };
  }, [filteredRemedialRequests]);

  const visibleRemedialRequests = useMemo(() => {
    if (remedialStatusFilter === 'all') return filteredRemedialRequests;
    return filteredRemedialRequests.filter((r) => r.status === remedialStatusFilter);
  }, [filteredRemedialRequests, remedialStatusFilter]);

  const pendingRemedialTotal = useMemo(
    () => remedialRequests.filter((r) => r.status === 'pending').length,
    [remedialRequests]
  );

  const filteredQuestionAnalysis = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = questionAnalysis.filter((qa) => {
      const qSem = normalizeSemester(qa.semester || DEFAULT_SEMESTER);
      const qYear = qa.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (filterSubject && qa.subject !== filterSubject) return false;
      if (filterSemester && qSem !== filterSemester) return false;
      if (filterAcademicYear && qYear !== filterAcademicYear) return false;
      if (
        filterClass &&
        !qa.className
          .split(',')
          .map((c) => c.trim())
          .includes(filterClass)
      ) {
        return false;
      }
      if (q) {
        const hay = `${qa.subject} ${qa.className} ${qa.type} ${qa.promptSnippet} ${qa.difficulty} ${qSem} ${qYear}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'score_desc') return b.correctPercentage - a.correctPercentage;
      if (sortBy === 'score_asc') return a.correctPercentage - b.correctPercentage;
      if (sortBy === 'class') return a.className.localeCompare(b.className, 'id') || a.number - b.number;
      return a.number - b.number;
    });
  }, [questionAnalysis, filterSubject, filterClass, filterSemester, filterAcademicYear, searchQuery, sortBy]);

  // Group cheat logs PER STUDENT (Requirement #15)
  const studentCheatGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<
      string,
      {
        studentId: string;
        studentName: string;
        className: string;
        subjects: Set<string>;
        logs: CheatLogEntry[];
        latestAt: string;
      }
    >();

    for (const cl of cheatLogs) {
      if (filterSubject && cl.subject !== filterSubject) continue;
      if (filterClass && cl.className !== filterClass) continue;
      if (q) {
        const hay = `${cl.studentName} ${cl.className} ${cl.subject} ${cl.eventType} ${cl.detail}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const key = cl.studentId || `${cl.studentName}::${cl.className}`;
      const cur = map.get(key) || {
        studentId: key,
        studentName: cl.studentName,
        className: cl.className,
        subjects: new Set<string>(),
        logs: [],
        latestAt: cl.createdAt,
      };
      cur.subjects.add(cl.subject);
      cur.logs.push(cl);
      if (cl.createdAt > cur.latestAt) cur.latestAt = cl.createdAt;
      map.set(key, cur);
    }

    const groups = Array.from(map.values()).map((grp) => ({
      ...grp,
      logs: [...grp.logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    }));

    return groups.sort((a, b) => {
      if (sortBy === 'name_desc') return b.studentName.localeCompare(a.studentName, 'id');
      if (sortBy === 'name_asc') return a.studentName.localeCompare(b.studentName, 'id');
      if (sortBy === 'class') return a.className.localeCompare(b.className, 'id');
      if (sortBy === 'score_desc') return b.logs.length - a.logs.length;
      return b.latestAt.localeCompare(a.latestAt);
    });
  }, [cheatLogs, filterSubject, filterClass, searchQuery, sortBy]);

  const classAverages = useMemo(() => {
    const map = new Map<string, { subject: string; className: string; count: number; sum: number; passed: number }>();
    for (const s of filteredSummaries) {
      const key = `${s.subject}::${s.className}`;
      const cur = map.get(key) || { subject: s.subject, className: s.className, count: 0, sum: 0, passed: 0 };
      cur.count += 1;
      cur.sum += s.finalScore;
      if (s.isPassed) cur.passed += 1;
      map.set(key, cur);
    }
    return Array.from(map.values());
  }, [filteredSummaries]);

  const liveSelectedSummary = useMemo(() => {
    if (!selectedStudentSummary) return null;
    const selSem = normalizeSemester(selectedStudentSummary.semester || DEFAULT_SEMESTER);
    const selYear = selectedStudentSummary.academicYear || DEFAULT_ACADEMIC_YEAR;
    return (
      summaries.find(
        (s) =>
          s.studentId === selectedStudentSummary.studentId &&
          s.subject === selectedStudentSummary.subject &&
          s.className === selectedStudentSummary.className &&
          normalizeSemester(s.semester || DEFAULT_SEMESTER) === selSem &&
          (s.academicYear || DEFAULT_ACADEMIC_YEAR) === selYear
      ) || selectedStudentSummary
    );
  }, [selectedStudentSummary, summaries]);

  const activeInspectionAttempt = useMemo(() => {
    if (!liveSelectedSummary) return null;
    return (
      liveSelectedSummary.attempts.find((a) => a.id === selectedAttemptId) ||
      liveSelectedSummary.attempts[liveSelectedSummary.attempts.length - 1] ||
      null
    );
  }, [liveSelectedSummary, selectedAttemptId]);

  const handleManualGrade = async (attemptId: string, questionId: string, pct: number) => {
    setGradingSaving(questionId);
    try {
      await apiFetch('/api/rekap/grade-question', token, {
        method: 'POST',
        body: JSON.stringify({
          attemptId,
          questionId,
          manualScoreRatio: Math.max(0, Math.min(1, pct / 100)),
        }),
      });
      await onRefresh();
    } finally {
      setGradingSaving(null);
    }
  };

  const handleConfirmDeleteAttempts = async () => {
    if (!deleteConfirm || deleteConfirm.attemptIds.length === 0) return;
    setDeletingAttempts(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        deletedCount: number;
        deletedIds: string[];
      }>('/api/rekap/delete-attempts', token, {
        method: 'POST',
        body: JSON.stringify({ attemptIds: deleteConfirm.attemptIds }),
      });

      const deletedIds = res.deletedIds?.length ? res.deletedIds : deleteConfirm.attemptIds;
      onDeletedIds?.(deletedIds);

      const deletedSet = new Set(deletedIds);
      if (deleteConfirm.closeModalOnDelete) {
        setSelectedStudentSummary(null);
        setSelectedAttemptId('');
      } else if (selectedStudentSummary) {
        const remaining = selectedStudentSummary.attempts.filter((a) => !deletedSet.has(a.id));
        if (remaining.length === 0) {
          setSelectedStudentSummary(null);
          setSelectedAttemptId('');
        } else if (deletedSet.has(selectedAttemptId)) {
          setSelectedAttemptId(remaining[remaining.length - 1]?.id || '');
        }
      }

      setDeleteConfirm(null);
      onNotify?.(
        'ok',
        `${res.deletedCount} riwayat hasil asesmen siswa berhasil dihapus permanen.`
      );
      await onRefresh();
    } catch (err) {
      onNotify?.(
        'err',
        err instanceof Error ? err.message : 'Gagal menghapus data rekapan siswa.'
      );
    } finally {
      setDeletingAttempts(false);
    }
  };

  const handleConfirmReview = async () => {
    if (!reviewModal || reviewingRequest) return;
    setReviewingRequest(true);
    try {
      await apiFetch(`/api/remedial-requests/${reviewModal.req.id}/review`, token, {
        method: 'POST',
        body: JSON.stringify({
          decision: reviewModal.decision,
          reviewNote: reviewNoteInput.trim(),
        }),
      });
      onNotify?.(
        'ok',
        reviewModal.decision === 'approve'
          ? `Permintaan ${reviewModal.req.nextAttemptLabel} untuk ${reviewModal.req.studentName} (${reviewModal.req.subject}) DISETUJUI. Murid kini dapat mengerjakan tes remedial.`
          : `Permintaan ${reviewModal.req.nextAttemptLabel} untuk ${reviewModal.req.studentName} (${reviewModal.req.subject}) ditolak.`
      );
      setReviewModal(null);
      setReviewNoteInput('');
      await onRefresh();
    } catch (err) {
      onNotify?.(
        'err',
        err instanceof Error ? err.message : 'Gagal memproses persetujuan remedial.'
      );
    } finally {
      setReviewingRequest(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Search, Filter, Sort & Export Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
          <div className="relative w-full sm:min-w-[200px] sm:flex-1 sm:max-w-xs">
            <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari siswa, kelas, mapel..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
            />
          </div>

          <select
            value={filterSubject}
            onChange={(e) => onFilterSubjectChange(e.target.value)}
            className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
          >
            <option value="">Semua Mata Pelajaran</option>
            {subjects.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            value={filterClass}
            onChange={(e) => onFilterClassChange(e.target.value)}
            className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
          >
            <option value="">Semua Kelas</option>
            {classes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {onFilterSemesterChange && (
            <select
              value={filterSemester}
              onChange={(e) => onFilterSemesterChange(e.target.value as '' | SemesterType)}
              className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
            >
              <option value="">Semua Semester</option>
              <option value="Ganjil">Semester Ganjil</option>
              <option value="Genap">Semester Genap</option>
            </select>
          )}

          {onFilterAcademicYearChange && (
            <select
              value={filterAcademicYear}
              onChange={(e) => onFilterAcademicYearChange(e.target.value)}
              className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
            >
              <option value="">Semua Tahun Ajaran</option>
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  TA {y}
                </option>
              ))}
            </select>
          )}

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
          >
            <option value="name_asc">Urut: Nama A–Z</option>
            <option value="name_desc">Urut: Nama Z–A</option>
            <option value="score_desc">Urut: Skor Tertinggi</option>
            <option value="score_asc">Urut: Skor Terendah</option>
            <option value="class">Urut: Kelas</option>
            <option value="recent">Urut: Terbaru</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              exportCanvaSheetWorkbook({
                summaries,
                attempts,
                questionAnalysis,
                questions,
                teachers,
                students,
                tokens,
                cheatLogs,
                format: 'csv',
              })
            }
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" /> Unduh CSV
          </button>
          <button
            type="button"
            onClick={() =>
              exportCanvaSheetWorkbook({
                summaries,
                attempts,
                questionAnalysis,
                questions,
                teachers,
                students,
                tokens,
                cheatLogs,
                format: 'xlsx',
              })
            }
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-4 w-4" /> Ekspor Canva Sheet (.xlsx)
          </button>
        </div>
      </div>

      {/* Sub-navigation Segmented Tabs */}
      <div className="flex flex-wrap sm:inline-flex items-center gap-1.5 p-1.5 bg-slate-200/80 rounded-xl w-full sm:w-auto">
        <button
          type="button"
          onClick={() => setSubTab('scores')}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'scores' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          Rekap Nilai (Murni & Remedial)
        </button>
        <button
          type="button"
          onClick={() => setSubTab('history')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          <History className="h-4 w-4" /> Riwayat Pengerjaan ({attempts.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('remedial')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'remedial' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          <Send className="h-4 w-4" />
          <span>Permintaan Remedial ({remedialRequests.length})</span>
          {pendingRemedialTotal > 0 && (
            <span className="inline-flex items-center justify-center rounded-md bg-amber-600 px-2 py-0.5 text-xs font-mono font-bold text-white">
              {pendingRemedialTotal} Baru
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('items')}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'items' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          Analisis Butir Soal
        </button>
        <button
          type="button"
          onClick={() => setSubTab('cheats')}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'cheats' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          Rekam Jejak Kecurangan ({cheatLogs.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('sheet')}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'sheet' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-700 hover:text-slate-900'
          }`}
        >
          Canva Sheet Permanen
        </button>
      </div>

      {/* TAB 1: SCORES RECAP */}
      {subTab === 'scores' && (
        <div className="space-y-6">
          {/* Class Summary Strip */}
          {classAverages.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {classAverages.map((ca) => (
                <div
                  key={`${ca.subject}::${ca.className}`}
                  className="bg-white border border-slate-200 rounded-xl p-4"
                >
                  <p className="text-sm font-medium text-slate-700">
                    {ca.subject} · {ca.className}
                  </p>
                  <p className="font-mono text-3xl font-bold text-slate-900 mt-1 tabular-nums">
                    {(ca.sum / ca.count).toFixed(1)}
                  </p>
                  <p className="text-sm text-slate-700 mt-1">
                    {ca.passed}/{ca.count} siswa tuntas (KKM 70)
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Rekapitulasi Skor Individu &amp; Kelas
                </h3>
                <p className="text-sm text-slate-700 mt-0.5">
                  Nilai Murni (1x pengerjaan, tuntas &ge; 70) serta nilai Remedial 1, 2, dan 3 (&lt; 70).
                </p>
              </div>
              <span className="text-sm font-medium text-slate-700">{filteredSummaries.length} data siswa</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm sm:text-base">
                <thead className="bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3.5 text-left">Nama Siswa</th>
                    <th className="px-4 py-3.5 text-left">Kelas / Absen</th>
                    <th className="px-4 py-3.5 text-left">Mapel</th>
                    <th className="px-4 py-3.5 text-right">Nilai Murni</th>
                    <th className="px-4 py-3.5 text-right">Rem 1</th>
                    <th className="px-4 py-3.5 text-right">Rem 2</th>
                    <th className="px-4 py-3.5 text-right">Rem 3</th>
                    <th className="px-4 py-3.5 text-right">Skor Akhir</th>
                    <th className="px-4 py-3.5 text-left">Ketuntasan &amp; Penyelesaian</th>
                    <th className="px-4 py-3.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSummaries.map((s) => {
                    const latestAtt = s.attempts[s.attempts.length - 1];
                    const completionInfo = latestAtt ? describeAttemptCompletion(latestAtt) : null;
                    const isTerminatedCheat = latestAtt?.status === 'terminated_cheat';
                    const rowSem = normalizeSemester(s.semester || latestAtt?.semester || DEFAULT_SEMESTER);
                    const rowYear = s.academicYear || latestAtt?.academicYear || DEFAULT_ACADEMIC_YEAR;
                    const studentGroups = summaries
                      .filter(
                        (row) =>
                          row.studentId === s.studentId &&
                          normalizeSemester(row.semester || row.attempts[0]?.semester || DEFAULT_SEMESTER) === rowSem &&
                          (row.academicYear || row.attempts[0]?.academicYear || DEFAULT_ACADEMIC_YEAR) === rowYear
                      )
                      .map((row) => ({
                        subject: row.subject,
                        className: row.className,
                        semester: rowSem,
                        academicYear: rowYear,
                        attempts: row.attempts,
                      }));
                    return (
                      <tr key={`${s.studentId}-${s.subject}-${s.className}-${rowSem}-${rowYear}`} className="hover:bg-slate-50">
                        <td className="px-4 py-3.5">
                          <p className="font-semibold text-slate-900">{s.studentName}</p>
                          <p className="text-xs sm:text-sm font-mono text-slate-600">{s.studentUsername}</p>
                        </td>
                        <td className="px-4 py-3.5 text-slate-800">
                          {s.className} · No. {s.absentNumber}
                        </td>
                        <td className="px-4 py-3.5 text-slate-800">
                          <p className="font-semibold text-slate-900">{s.subject}</p>
                          <p className="text-xs sm:text-sm text-slate-600">
                            Sem {rowSem} · {rowYear}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-900">
                          {s.murni ? s.murni.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                          {s.remedial1 ? s.remedial1.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                          {s.remedial2 ? s.remedial2.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-700">
                          {s.remedial3 ? s.remedial3.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono font-bold tabular-nums text-slate-900">
                          {s.finalScore.toFixed(1)}
                        </td>
                        <td className="px-4 py-3.5 space-y-1">
                          <div>
                            {isTerminatedCheat ? (
                              <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-red-700">
                                <AlertTriangle className="h-4 w-4" /> Wajib Remedial (Curang)
                              </span>
                            ) : s.isPassed ? (
                              <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-emerald-800">
                                <CheckCircle2 className="h-4 w-4" /> Tuntas
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-amber-800">
                                <CheckCircle2 className="h-4 w-4" /> Selesai (&lt;70)
                              </span>
                            )}
                          </div>
                          {completionInfo && (
                            <p
                              className={`text-xs sm:text-sm font-medium ${
                                completionInfo.tone === 'emerald'
                                  ? 'text-emerald-800'
                                  : completionInfo.tone === 'red'
                                    ? 'text-red-700'
                                    : completionInfo.tone === 'amber'
                                      ? 'text-amber-800'
                                      : 'text-sky-800'
                              }`}
                            >
                              {completionInfo.label}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStudentSummary(s);
                                setSelectedAttemptId(s.attempts[s.attempts.length - 1]?.id || '');
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                            >
                              <Eye className="h-4 w-4" /> Riwayat &amp; Detail
                            </button>
                            {!isTerminatedCheat && (
                              <button
                                type="button"
                                onClick={() =>
                                  downloadStudentResultPdf(
                                    s.studentName,
                                    s.studentUsername,
                                    s.className,
                                    s.absentNumber,
                                    s.subject,
                                    s.attempts,
                                    studentGroups,
                                    { semester: rowSem, academicYear: rowYear }
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                              >
                                <FileText className="h-4 w-4" /> PDF
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteConfirm({
                                  title: `Hapus Rekapan Nilai: ${s.studentName}`,
                                  subtitle: `${s.subject} · ${s.className} · Sem ${rowSem} (${rowYear}) — ${s.attempts.length} sesi pengerjaan`,
                                  attemptIds: s.attempts.map((a) => a.id),
                                  closeModalOnDelete: true,
                                })
                              }
                              title="Hapus hasil rekapan siswa ini"
                              className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-3 py-1.5 text-xs sm:text-sm font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" /> Hapus
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredSummaries.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-4 py-10 text-center text-base text-slate-600">
                        Belum ada data pengerjaan tes yang selesai atau tersimpan untuk filter ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1B: STUDENT ATTEMPT HISTORY & COMPLETION REASON */}
      {subTab === 'history' && (
        <div className="space-y-4">
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm font-medium text-slate-700">Total Riwayat Pengerjaan</p>
              <p className="font-mono text-3xl font-bold text-slate-900 mt-1 tabular-nums">
                {historyStats.total}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm text-emerald-800 font-semibold">Selesai Sampai Akhir</p>
              <p className="font-mono text-3xl font-bold text-emerald-800 mt-1 tabular-nums">
                {historyStats.normal}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm text-red-700 font-semibold">Diselesaikan (Waktu / 3x Tab)</p>
              <p className="font-mono text-3xl font-bold text-red-700 mt-1 tabular-nums">
                {historyStats.forced}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm text-sky-800 font-semibold">Sedang Mengerjakan</p>
              <p className="font-mono text-3xl font-bold text-sky-800 mt-1 tabular-nums">
                {historyStats.inProgress}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Riwayat Pengerjaan Soal &amp; Cara Penyelesaian
                </h3>
                <p className="text-sm text-slate-700 mt-0.5">
                  Menampilkan setiap sesi pengerjaan siswa serta apakah selesai dikumpulkan hingga akhir atau diselesaikan otomatis oleh sistem.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all' as const, label: `Semua (${historyStats.total})` },
                  { id: 'normal' as const, label: `Selesai Sampai Akhir (${historyStats.normal})` },
                  { id: 'forced' as const, label: `Diselesaikan Otomatis / 3x Tab (${historyStats.forced})` },
                  { id: 'in_progress' as const, label: `Sedang Mengerjakan (${historyStats.inProgress})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHistoryFilter(f.id)}
                    className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold border transition-colors cursor-pointer ${
                      historyFilter === f.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm sm:text-base">
                <thead className="bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3.5 text-left">Siswa</th>
                    <th className="px-4 py-3.5 text-left">Kelas &amp; Mapel</th>
                    <th className="px-4 py-3.5 text-left">Tahap</th>
                    <th className="px-4 py-3.5 text-left">Waktu Mulai &amp; Selesai</th>
                    <th className="px-4 py-3.5 text-right">Terjawab</th>
                    <th className="px-4 py-3.5 text-right">Tab</th>
                    <th className="px-4 py-3.5 text-right">Skor</th>
                    <th className="px-4 py-3.5 text-left">Status Penyelesaian</th>
                    <th className="px-4 py-3.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistoryAttempts.map((att) => {
                    const comp = describeAttemptCompletion(att);
                    const answered = countAttemptAnswered(att);
                    const totalQ = att.questionOrder.length;
                    const attSem = normalizeSemester(att.semester || DEFAULT_SEMESTER);
                    const attYear = att.academicYear || DEFAULT_ACADEMIC_YEAR;
                    const matchedSummary = summaries.find(
                      (s) =>
                        s.studentId === att.studentId &&
                        s.subject === att.subject &&
                        s.className === att.className &&
                        normalizeSemester(s.semester || DEFAULT_SEMESTER) === attSem &&
                        (s.academicYear || DEFAULT_ACADEMIC_YEAR) === attYear
                    );
                    return (
                      <tr key={att.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3.5">
                          <p className="font-semibold text-slate-900">{att.studentName}</p>
                          <p className="text-xs sm:text-sm font-mono text-slate-600">
                            {att.studentUsername} · Absen {att.absentNumber}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 text-sm text-slate-800">
                          <p className="font-semibold text-slate-900">{att.subject}</p>
                          <p className="text-slate-600">
                            {att.className} · Sem {attSem} ({attYear})
                          </p>
                        </td>
                        <td className="px-4 py-3.5 text-sm font-semibold text-slate-900">
                          {att.attemptLabel}
                        </td>
                        <td className="px-4 py-3.5 text-xs sm:text-sm font-mono text-slate-700">
                          <p>Mulai: {new Date(att.startedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</p>
                          <p>
                            {att.finishedAt
                              ? `Selesai: ${new Date(att.finishedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}`
                              : 'Masih aktif'}{' '}
                            · {formatAttemptDurationUsed(att)}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-sm tabular-nums font-semibold text-slate-900">
                          {answered}/{totalQ}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-sm tabular-nums">
                          <span className={att.cheatCount >= 3 ? 'text-red-700 font-bold' : 'text-slate-800'}>
                            {att.cheatCount}/3
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono font-bold tabular-nums text-slate-900">
                          {att.score.toFixed(1)}
                        </td>
                        <td className="px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs sm:text-sm font-semibold ${
                              comp.tone === 'emerald'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : comp.tone === 'red'
                                  ? 'border-red-200 bg-red-50 text-red-800'
                                  : comp.tone === 'amber'
                                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                                    : 'border-sky-200 bg-sky-50 text-sky-900'
                            }`}
                          >
                            {comp.tone === 'emerald' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                            {comp.tone === 'red' && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
                            {comp.tone === 'amber' && <Clock className="h-3.5 w-3.5 shrink-0" />}
                            {comp.tone === 'sky' && <Clock className="h-3.5 w-3.5 shrink-0" />}
                            {comp.label}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {matchedSummary && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedStudentSummary(matchedSummary);
                                  setSelectedAttemptId(att.id);
                                }}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                              >
                                <Eye className="h-4 w-4" /> Detail
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteConfirm({
                                  title: `Hapus Riwayat Sesi: ${att.studentName}`,
                                  subtitle: `${att.attemptLabel} · ${att.subject} · ${att.className} (Sem ${attSem} ${attYear})`,
                                  attemptIds: [att.id],
                                })
                              }
                              title="Hapus riwayat sesi pengerjaan ini"
                              className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-3 py-1.5 text-xs sm:text-sm font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                            >
                              <Trash2 className="h-4 w-4" /> Hapus
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredHistoryAttempts.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-base text-slate-600">
                        Belum ada riwayat pengerjaan siswa pada filter ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1C: PERMINTAAN REMEDIAL SISWA (KHUSUS PERSETUJUAN GURU MAPEL) */}
      {subTab === 'remedial' && (
        <div className="space-y-4">
          {currentUserRole === 'admin' ? (
            <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 flex items-start gap-3">
              <ShieldAlert className="h-6 w-6 text-amber-800 shrink-0 mt-0.5" />
              <div className="space-y-1 text-sm sm:text-base text-amber-950">
                <p className="font-bold">
                  Mode Pantau Saja (Khusus Guru Mata Pelajaran)
                </p>
                <p>
                  Admin hanya dapat melihat daftar pengajuan remedial siswa. Murid dapat mengerjakan remedial kembali{' '}
                  <strong>jika dan hanya jika Guru Mata Pelajaran yang mengampu menyetujui</strong> permintaan tersebut.
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border-2 border-[#0B3B8C]/25 bg-blue-50 p-4 flex items-start gap-3">
              <Send className="h-6 w-6 text-[#0B3B8C] shrink-0 mt-0.5" />
              <div className="space-y-1 text-sm sm:text-base text-slate-900">
                <p className="font-bold text-[#0B3B8C]">
                  Persetujuan Remedial Guru Mata Pelajaran
                </p>
                <p className="text-slate-800">
                  Siswa yang telah menyelesaikan soal sampai akhir dapat mengajukan permintaan remedial. Klik{' '}
                  <strong>Setujui</strong> agar siswa bisa membuka &amp; mengerjakan tes remedial pada mata pelajaran Anda.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm font-semibold text-amber-800">Menunggu Persetujuan</p>
              <p className="font-mono text-3xl font-bold text-amber-800 mt-1 tabular-nums">
                {remedialStats.pending}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm font-semibold text-emerald-800">Disetujui (Siap Dikerjakan)</p>
              <p className="font-mono text-3xl font-bold text-emerald-800 mt-1 tabular-nums">
                {remedialStats.approved}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm font-semibold text-red-700">Ditolak</p>
              <p className="font-mono text-3xl font-bold text-red-700 mt-1 tabular-nums">
                {remedialStats.rejected}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-sm font-semibold text-sky-800">Sudah Dikerjakan</p>
              <p className="font-mono text-3xl font-bold text-sky-800 mt-1 tabular-nums">
                {remedialStats.consumed}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Daftar Pengajuan Remedial Siswa
                </h3>
                <p className="text-sm text-slate-700 mt-0.5">
                  Menampilkan pengajuan remedial dari siswa yang telah menyelesaikan asesmen hingga akhir.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all' as const, label: `Semua (${remedialStats.total})` },
                  { id: 'pending' as const, label: `Menunggu (${remedialStats.pending})` },
                  { id: 'approved' as const, label: `Disetujui (${remedialStats.approved})` },
                  { id: 'rejected' as const, label: `Ditolak (${remedialStats.rejected})` },
                  { id: 'consumed' as const, label: `Sudah Dipakai (${remedialStats.consumed})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setRemedialStatusFilter(f.id)}
                    className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold border transition-colors cursor-pointer ${
                      remedialStatusFilter === f.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm sm:text-base">
                <thead className="bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3.5 text-left">Siswa &amp; Kelas</th>
                    <th className="px-4 py-3.5 text-left">Mata Pelajaran</th>
                    <th className="px-4 py-3.5 text-left">Tahap &amp; Nilai Terakhir</th>
                    <th className="px-4 py-3.5 text-left">Alasan / Catatan Siswa</th>
                    <th className="px-4 py-3.5 text-left">Status Persetujuan</th>
                    <th className="px-4 py-3.5 text-right">Keputusan Guru Mapel</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleRemedialRequests.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 align-top">
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-900">{r.studentName}</p>
                        <p className="text-xs sm:text-sm font-mono text-slate-600">
                          {r.studentUsername} · {r.className} (Absen {r.absentNumber})
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-900">{r.subject}</p>
                        <p className="text-xs sm:text-sm text-slate-600">
                          Sem {normalizeSemester(r.semester)} · {r.academicYear}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-900">{r.nextAttemptLabel}</p>
                        <p className="text-xs sm:text-sm font-mono text-slate-700">
                          Nilai sebelumnya: <strong>{r.latestScore.toFixed(1)}</strong>
                        </p>
                      </td>
                      <td className="px-4 py-3.5 max-w-xs">
                        <p className="text-sm text-slate-800 whitespace-pre-wrap">
                          {r.reason || 'Mengajukan perbaikan nilai melalui remedial.'}
                        </p>
                        <p className="text-xs text-slate-600 font-mono mt-1">
                          Diajukan: {new Date(r.requestedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 space-y-1">
                        {r.status === 'pending' && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs sm:text-sm font-bold text-amber-900">
                            <Clock className="h-3.5 w-3.5" /> Menunggu Guru Mapel
                          </span>
                        )}
                        {r.status === 'approved' && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs sm:text-sm font-bold text-emerald-900">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Disetujui Guru
                          </span>
                        )}
                        {r.status === 'rejected' && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs sm:text-sm font-bold text-red-900">
                            <Ban className="h-3.5 w-3.5" /> Ditolak Guru
                          </span>
                        )}
                        {r.status === 'consumed' && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-300 bg-sky-50 px-2.5 py-1 text-xs sm:text-sm font-bold text-sky-900">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Sudah Dikerjakan
                          </span>
                        )}
                        {r.reviewedByTeacherName && (
                          <p className="text-xs text-slate-700">
                            Oleh: <strong>{r.reviewedByTeacherName}</strong>
                          </p>
                        )}
                        {r.reviewNote && (
                          <p className="text-xs text-slate-700 italic">
                            Catatan: &ldquo;{r.reviewNote}&rdquo;
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        {currentUserRole === 'admin' ? (
                          <span className="inline-block rounded-md border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                            Khusus Guru Mapel
                          </span>
                        ) : r.status === 'consumed' ? (
                          <span className="text-xs sm:text-sm font-medium text-slate-600">
                            Selesai digunakan
                          </span>
                        ) : (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {(r.status === 'pending' || r.status === 'rejected') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewNoteInput(r.reviewNote || '');
                                  setReviewModal({ req: r, decision: 'approve' });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
                              >
                                <CheckCircle2 className="h-4 w-4" />
                                {r.status === 'rejected' ? 'Setujui Ulang' : 'Setujui'}
                              </button>
                            )}
                            {(r.status === 'pending' || r.status === 'approved') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewNoteInput(r.reviewNote || '');
                                  setReviewModal({ req: r, decision: 'reject' });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs sm:text-sm font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                              >
                                <Ban className="h-4 w-4" />
                                {r.status === 'approved' ? 'Batalkan' : 'Tolak'}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {visibleRemedialRequests.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-base text-slate-600">
                        Belum ada permintaan remedial siswa pada filter ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ITEM DIFFICULTY ANALYSIS */}
      {subTab === 'items' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-lg font-bold text-slate-900">
              Analisis Butir Soal Per Nomor &amp; Tingkat Kesukaran
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Kategori otomatis berdasarkan persentase benar: Mudah (&ge; 70%), Sedang (30%–69%), Sulit (&lt; 30%).
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm sm:text-base">
              <thead className="bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5 text-left">No.</th>
                  <th className="px-4 py-3.5 text-left">Mapel &amp; Kelas</th>
                  <th className="px-4 py-3.5 text-left">Bentuk Soal</th>
                  <th className="px-4 py-3.5 text-left">Cuplikan Soal</th>
                  <th className="px-4 py-3.5 text-right">Benar</th>
                  <th className="px-4 py-3.5 text-right">Salah</th>
                  <th className="px-4 py-3.5 text-right">Kosong</th>
                  <th className="px-4 py-3.5 text-right">% Benar</th>
                  <th className="px-4 py-3.5 text-left">Kategori</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredQuestionAnalysis.map((qa) => (
                  <tr key={qa.questionId} className="hover:bg-slate-50">
                    <td className="px-4 py-3.5 font-mono font-bold text-slate-900">{qa.number}</td>
                    <td className="px-4 py-3.5 text-sm text-slate-800">
                      {qa.subject} · {qa.className}
                    </td>
                    <td className="px-4 py-3.5 text-sm font-medium text-slate-800">{qa.type}</td>
                    <td className="px-4 py-3.5 text-sm text-slate-700 max-w-xs truncate">
                      {qa.promptSnippet}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-emerald-800 font-semibold tabular-nums">
                      {qa.correctCount}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-red-700 font-semibold tabular-nums">
                      {qa.wrongCount}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-600 tabular-nums">
                      {qa.unansweredCount}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono font-bold tabular-nums text-slate-900">
                      {qa.correctPercentage.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3.5 text-sm font-semibold">
                      {qa.difficulty === 'Mudah' && (
                        <span className="text-emerald-800">● Mudah</span>
                      )}
                      {qa.difficulty === 'Sedang' && (
                        <span className="text-amber-800">▲ Sedang</span>
                      )}
                      {qa.difficulty === 'Sulit' && (
                        <span className="text-red-700">■ Sulit</span>
                      )}
                      {qa.difficulty === 'Belum Ada Data' && (
                        <span className="text-slate-600">Belum Ada Data</span>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredQuestionAnalysis.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-base text-slate-600">
                      Belum ada butir soal untuk filter yang dipilih.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: CHEAT LOGS GROUPED PER STUDENT (Requirement #15) */}
      {subTab === 'cheats' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                Rekam Jejak Pelanggaran &amp; Kecurangan Per Murid
              </h3>
              <p className="text-sm text-slate-700 mt-0.5">
                Setiap murid tercatat tersendiri sesuai pelanggaran pindah tab, keluar aplikasi, screenshot, copy-paste, atau dikeluarkan guru.
              </p>
            </div>
            <span className="text-sm font-medium text-slate-700">
              {studentCheatGroups.length} murid terdampak
            </span>
          </div>
          <div className="p-4 space-y-4">
            {studentCheatGroups.map((grp) => (
              <div key={grp.studentId} className="rounded-xl border border-red-200 overflow-hidden">
                <div className="px-4 py-3.5 bg-red-50 border-b border-red-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-base font-bold text-slate-900">{grp.studentName}</p>
                    <p className="text-sm text-slate-700">
                      Kelas {grp.className} · Mapel: {Array.from(grp.subjects).join(', ')}
                    </p>
                  </div>
                  <span className="rounded-md bg-red-700 px-3 py-1 text-sm font-mono font-bold text-white">
                    {grp.logs.length} Kejadian
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Waktu</th>
                        <th className="px-4 py-2.5 text-left">Mapel</th>
                        <th className="px-4 py-2.5 text-left">Jenis Kejadian</th>
                        <th className="px-4 py-2.5 text-left">Keterangan</th>
                        <th className="px-4 py-2.5 text-right">Soal #</th>
                        <th className="px-4 py-2.5 text-left">Perangkat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {grp.logs.map((cl) => (
                        <tr key={cl.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-mono text-slate-700 tabular-nums">
                            {new Date(cl.createdAt).toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-2.5 text-slate-800">{cl.subject}</td>
                          <td className="px-4 py-2.5 font-mono font-semibold text-red-700">
                            {cl.eventType}
                          </td>
                          <td className="px-4 py-2.5 text-slate-800">{cl.detail}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                            {cl.questionNumber}
                          </td>
                          <td className="px-4 py-2.5 text-slate-700">{cl.deviceType}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            {studentCheatGroups.length === 0 && (
              <p className="py-10 text-center text-base text-slate-600">
                Tidak ada pelanggaran kecurangan tercatat per murid untuk filter ini.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CANVA SHEET PERMANENT SPREADSHEET VIEW */}
      {subTab === 'sheet' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <TableProperties className="h-5 w-5 text-emerald-700" />
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Sheet Data Permanen (Admin, Guru, Siswa &amp; Jawaban)
                </h3>
                <p className="text-sm text-slate-700 mt-0.5">
                  Seluruh data tersimpan permanen di server dan siap diunduh ke format Canva Sheets / Excel (.xlsx).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                exportCanvaSheetWorkbook({
                  summaries,
                  attempts,
                  questionAnalysis,
                  questions,
                  teachers,
                  students,
                  tokens,
                  cheatLogs,
                  format: 'xlsx',
                })
              }
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              <Download className="h-4 w-4" /> Unduh Workbook Canva Sheet (.xlsx)
            </button>
          </div>

          <div className="overflow-x-auto max-h-[520px]">
            <table className="w-full text-sm border-collapse">
              <thead className="bg-slate-100 sticky top-0 text-slate-800 font-semibold">
                <tr>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Siswa</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Kelas</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Mapel</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Tahap</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">No. Soal</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Tipe</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-left">Jawaban Tersimpan</th>
                  <th className="border border-slate-200 px-3 py-2.5 text-right">Skor Soal</th>
                </tr>
              </thead>
              <tbody>
                {attempts.flatMap((att) =>
                  att.questionOrder.map((qId, qIdx) => {
                    const q = questionMap.get(qId);
                    const rec = att.answers[qId];
                    const ansText = rec?.selectedKeys?.length
                      ? rec.selectedKeys.join(', ')
                      : rec?.bsAnswers
                        ? Object.entries(rec.bsAnswers)
                            .map(([k, v]) => `${k}:${v ? 'Benar' : 'Salah'}`)
                            .join(' | ')
                        : rec?.matchingAnswers
                          ? Object.entries(rec.matchingAnswers)
                              .map(([k, v]) => `${k}->${v}`)
                              .join(' | ')
                          : rec?.textAnswer || rec?.unansweredReason || 'Kosong';
                    const ratio =
                      typeof rec?.manualScoreRatio === 'number'
                        ? rec.manualScoreRatio
                        : rec?.autoScoreRatio ?? 0;

                    return (
                      <tr key={`${att.id}-${qId}`} className="hover:bg-slate-50">
                        <td className="border border-slate-200 px-3 py-2 font-medium text-slate-900">
                          {att.studentName}
                        </td>
                        <td className="border border-slate-200 px-3 py-2 text-slate-800">{att.className}</td>
                        <td className="border border-slate-200 px-3 py-2 text-slate-800">{att.subject}</td>
                        <td className="border border-slate-200 px-3 py-2 text-slate-800">{att.attemptLabel}</td>
                        <td className="border border-slate-200 px-3 py-2 font-mono text-slate-900">
                          #{qIdx + 1}
                        </td>
                        <td className="border border-slate-200 px-3 py-2 font-mono text-slate-800">
                          {q?.type || '-'}
                        </td>
                        <td className="border border-slate-200 px-3 py-2 max-w-sm truncate text-slate-800">
                          {ansText}
                        </td>
                        <td className="border border-slate-200 px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {Math.round(ratio * 100)}%
                        </td>
                      </tr>
                    );
                  })
                )}
                {attempts.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-base text-slate-600">
                      Belum ada jawaban siswa yang terekam pada Sheet Permanen.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PER-STUDENT ANSWER INSPECTION & MANUAL ESSAY GRADING MODAL */}
      {liveSelectedSummary && activeInspectionAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900 truncate">
                  Analisis Jawaban: {liveSelectedSummary.studentName}
                </h3>
                <p className="text-sm sm:text-base text-slate-700 mt-0.5">
                  {liveSelectedSummary.className} · {liveSelectedSummary.subject} · Skor:{' '}
                  <span className="font-mono font-bold text-slate-900">
                    {activeInspectionAttempt.score.toFixed(2)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudentSummary(null)}
                className="p-2 rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-900 shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-4 sm:px-6 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2 bg-white">
              {liveSelectedSummary.attempts.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => setSelectedAttemptId(att.id)}
                  className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold border cursor-pointer ${
                    activeInspectionAttempt.id === att.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {att.attemptLabel} ({att.score.toFixed(1)})
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  setDeleteConfirm({
                    title: `Hapus Sesi: ${liveSelectedSummary.studentName}`,
                    subtitle: `${activeInspectionAttempt.attemptLabel} · ${liveSelectedSummary.subject} · ${liveSelectedSummary.className}`,
                    attemptIds: [activeInspectionAttempt.id],
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-1.5 text-sm font-semibold text-red-800 hover:bg-red-100 cursor-pointer ml-auto"
              >
                <Trash2 className="h-4 w-4" /> Hapus Sesi Ini
              </button>
            </div>

            {/* Attempt Completion Context Banner */}
            {(() => {
              const comp = describeAttemptCompletion(activeInspectionAttempt);
              return (
                <div className="px-4 sm:px-6 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div>
                    <span className="font-semibold text-slate-800">Cara Penyelesaian: </span>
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
                    <span className="text-slate-700"> — {comp.detail}</span>
                  </div>
                  <div className="font-mono text-slate-700 tabular-nums">
                    Terjawab: {countAttemptAnswered(activeInspectionAttempt)}/{activeInspectionAttempt.questionOrder.length} · Durasi: {formatAttemptDurationUsed(activeInspectionAttempt)} · Tab: {activeInspectionAttempt.cheatCount}/3
                  </div>
                </div>
              );
            })()}

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
              {activeInspectionAttempt.questionOrder.map((qId, idx) => {
                const q = questionMap.get(qId);
                const rec = activeInspectionAttempt.answers[qId];
                const effectivePct = Math.round(
                  (typeof rec?.manualScoreRatio === 'number'
                    ? rec.manualScoreRatio
                    : rec?.autoScoreRatio ?? 0) * 100
                );

                return (
                  <div key={qId} className="rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                      <span className="text-sm sm:text-base font-bold text-slate-900">
                        Soal #{idx + 1} · {q ? QUESTION_TYPE_LABELS[q.type] : 'Soal'}
                      </span>
                      <span
                        className={`text-sm sm:text-base font-mono font-bold ${
                          effectivePct >= 70
                            ? 'text-emerald-800'
                            : effectivePct > 0
                              ? 'text-amber-800'
                              : 'text-red-700'
                        }`}
                      >
                        Skor Soal: {effectivePct}%
                      </span>
                    </div>

                    {q && (
                      <RichQuestionRenderer
                        html={q.promptHtml}
                        chartConfig={q.chartConfig}
                        className="text-base text-slate-900"
                      />
                    )}

                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 text-sm sm:text-base space-y-1.5">
                      <p className="font-bold text-slate-800">Jawaban Siswa:</p>
                      <p className="text-slate-900 whitespace-pre-wrap leading-relaxed">
                        {rec?.selectedKeys?.length
                          ? rec.selectedKeys
                              .map((key) => {
                                const matchedOpt = q?.options.find((o) => o.id === key);
                                const plainOpt = matchedOpt?.textHtml
                                  ? matchedOpt.textHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                                  : '';
                                return plainOpt ? `${key}. ${plainOpt}` : key;
                              })
                              .join('\n')
                          : rec?.bsAnswers
                            ? Object.entries(rec.bsAnswers)
                                .map(([k, v], sIdx) => `P${sIdx + 1} (${k}): ${v ? 'Benar' : 'Salah'}`)
                                .join(' | ')
                            : rec?.matchingAnswers
                              ? Object.entries(rec.matchingAnswers)
                                  .map(([k, v]) => {
                                    const prem = q?.matchingStatements.find((m) => m.id === k);
                                    const opt = q?.options.find((o) => o.id === v);
                                    const premText = prem?.textHtml
                                      ? prem.textHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                                      : k;
                                    const optText = opt?.textHtml
                                      ? opt.textHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                                      : v;
                                    return `${premText} → ${optText}`;
                                  })
                                  .join('\n')
                              : rec?.textAnswer || rec?.unansweredReason || '(Kosong)'}
                      </p>
                    </div>

                    {q && (
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3.5 text-sm sm:text-base space-y-2">
                        <p className="font-bold text-emerald-950">
                          {q.type === 'URAIAN'
                            ? 'Jawaban Benar / Kunci Pedoman Uraian:'
                            : 'Jawaban Benar Soal:'}
                        </p>

                        {(q.type === 'PG' || q.type === 'PGK') && (
                          <div className="space-y-1.5 text-emerald-950">
                            {q.correctKeys.length > 0 ? (
                              q.correctKeys.map((key) => {
                                const opt = q.options.find((o) => o.id === key);
                                return (
                                  <div key={key} className="flex items-start gap-2 min-w-0">
                                    <span className="font-mono font-bold shrink-0">{key}.</span>
                                    {opt ? (
                                      <div className="min-w-0 flex-1">
                                        <RichQuestionRenderer html={opt.textHtml} className="text-sm sm:text-base text-emerald-950" />
                                      </div>
                                    ) : (
                                      <span>{key}</span>
                                    )}
                                  </div>
                                );
                              })
                            ) : (
                              <p className="text-emerald-900">(Kunci jawaban belum diatur)</p>
                            )}
                          </div>
                        )}

                        {q.type === 'BS' && (
                          <div className="space-y-1.5 text-emerald-950">
                            {q.bsStatements.map((s, si) => (
                              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-b last:border-b-0 border-emerald-200/70 pb-1 last:pb-0">
                                <div className="flex items-start gap-2 min-w-0 flex-1">
                                  <span className="font-mono font-bold shrink-0">P{si + 1}.</span>
                                  <div className="min-w-0 flex-1">
                                    <RichQuestionRenderer html={s.textHtml} className="text-sm sm:text-base text-emerald-950" />
                                  </div>
                                </div>
                                <span className="font-bold text-emerald-900 bg-white/80 border border-emerald-300 rounded px-2 py-0.5 text-xs sm:text-sm shrink-0">
                                  {s.correct ? 'Benar' : 'Salah'}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {q.type === 'MENJODOHKAN' && (
                          <div className="space-y-1.5 text-emerald-950">
                            {q.matchingStatements.map((ms, mi) => {
                              const opt = q.options.find((o) => o.id === ms.correctOptionId);
                              return (
                                <div key={ms.id} className="flex flex-wrap items-start gap-2 border-b last:border-b-0 border-emerald-200/70 pb-1 last:pb-0 min-w-0">
                                  <span className="font-mono font-bold shrink-0">P{mi + 1}.</span>
                                  <div className="min-w-0 flex-1">
                                    <RichQuestionRenderer html={ms.textHtml} className="text-sm sm:text-base text-emerald-950" />
                                  </div>
                                  <span className="font-bold shrink-0">→</span>
                                  <div className="min-w-0 flex-1">
                                    <RichQuestionRenderer
                                      html={opt ? opt.textHtml : ms.correctOptionId}
                                      className="text-sm sm:text-base font-semibold text-emerald-950"
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {q.type === 'ISIAN' && (
                          <p className="font-mono font-bold text-emerald-950 whitespace-pre-wrap">
                            {q.shortAnswerKey || '(Kunci isian singkat belum diisi pada soal ini)'}
                          </p>
                        )}

                        {q.type === 'URAIAN' && (
                          <p className="text-emerald-950 whitespace-pre-wrap leading-relaxed font-medium">
                            {q.essayKeywords || '(Belum ada kunci jawaban uraian tertulis pada soal ini — silakan nilai sesuai pedoman soal)'}
                          </p>
                        )}
                      </div>
                    )}

                    {(q?.type === 'URAIAN' || q?.type === 'ISIAN') && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-sm font-semibold text-slate-800">
                          Koreksi Nilai Manual Guru:
                        </span>
                        {[0, 25, 50, 75, 100].map((val) => (
                          <button
                            key={val}
                            type="button"
                            disabled={gradingSaving === qId}
                            onClick={() => handleManualGrade(activeInspectionAttempt.id, qId, val)}
                            className={`px-3.5 py-1.5 rounded-lg text-sm font-mono font-semibold border cursor-pointer ${
                              effectivePct === val
                                ? 'bg-sky-700 text-white border-sky-700'
                                : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {val}%
                          </button>
                        ))}
                        {gradingSaving === qId && (
                          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-800">
                            <Save className="h-4 w-4" /> Menyimpan...
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {/* DELETE CONFIRMATION MODAL FOR STUDENT RECAP / ATTEMPTS */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="h-11 w-11 rounded-full bg-red-100 text-red-700 flex items-center justify-center shrink-0">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                  {deleteConfirm.title}
                </h3>
                <p className="text-sm sm:text-base font-medium text-slate-700 mt-1">
                  {deleteConfirm.subtitle}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-sm sm:text-base text-red-950 leading-relaxed">
              Data nilai, riwayat jawaban, dan log pelanggaran untuk hasil tes ini akan dihapus permanen tanpa menghapus akun siswa. Siswa dapat mengerjakan ulang dari awal jika masih memiliki token aktif.
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={deletingAttempts}
                onClick={() => setDeleteConfirm(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-60"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deletingAttempts}
                onClick={handleConfirmDeleteAttempts}
                className="inline-flex items-center gap-2 rounded-lg bg-red-700 px-4 py-2.5 text-sm sm:text-base font-semibold text-white hover:bg-red-800 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="h-4 w-4" />
                {deletingAttempts ? 'Menghapus...' : 'Ya, Hapus Permanen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TEACHER REMEDIAL APPROVAL / REJECTION MODAL */}
      {reviewModal && currentUserRole === 'teacher' && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div
                className={`h-11 w-11 rounded-full flex items-center justify-center shrink-0 ${
                  reviewModal.decision === 'approve'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-red-100 text-red-700'
                }`}
              >
                {reviewModal.decision === 'approve' ? (
                  <CheckCircle2 className="h-5 w-5" />
                ) : (
                  <Ban className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                  {reviewModal.decision === 'approve'
                    ? `Setujui ${reviewModal.req.nextAttemptLabel}?`
                    : `Tolak ${reviewModal.req.nextAttemptLabel}?`}
                </h3>
                <p className="text-sm sm:text-base font-medium text-slate-700 mt-1">
                  {reviewModal.req.studentName} · Kelas {reviewModal.req.className} · {reviewModal.req.subject}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-sm sm:text-base space-y-1">
              <p className="text-slate-700">
                Nilai sebelumnya: <strong className="font-mono text-slate-900">{reviewModal.req.latestScore.toFixed(1)}</strong>
              </p>
              <p className="text-slate-800">
                Alasan siswa: <span className="italic">&ldquo;{reviewModal.req.reason || '-'}&rdquo;</span>
              </p>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                Catatan Guru Mata Pelajaran (Opsional)
              </label>
              <textarea
                rows={3}
                value={reviewNoteInput}
                onChange={(e) => setReviewNoteInput(e.target.value)}
                placeholder={
                  reviewModal.decision === 'approve'
                    ? 'cth: Silakan kerjakan remedial dengan teliti...'
                    : 'cth: Nilai sudah memenuhi KKM / hubungi guru terlebih dahulu...'
                }
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm sm:text-base text-slate-900 bg-white"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={reviewingRequest}
                onClick={() => {
                  setReviewModal(null);
                  setReviewNoteInput('');
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-60"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={reviewingRequest}
                onClick={handleConfirmReview}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm sm:text-base font-semibold text-white cursor-pointer disabled:opacity-60 ${
                  reviewModal.decision === 'approve'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-red-700 hover:bg-red-800'
                }`}
              >
                {reviewModal.decision === 'approve' ? (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    {reviewingRequest ? 'Menyetujui...' : 'Ya, Setujui Remedial'}
                  </>
                ) : (
                  <>
                    <Ban className="h-4 w-4" />
                    {reviewingRequest ? 'Menolak...' : 'Ya, Tolak Permintaan'}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
