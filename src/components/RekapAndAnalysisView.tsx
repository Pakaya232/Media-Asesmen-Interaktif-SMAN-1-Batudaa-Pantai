import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  History,
  Save,
  Search,
  TableProperties,
  X,
} from 'lucide-react';
import type {
  CheatLogEntry,
  ExamAttempt,
  Question,
  QuestionAnalysisItem,
  SubjectToken,
  UserAccount,
} from '../types';
import { QUESTION_TYPE_LABELS } from '../types';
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
  summaries: RekapSummaryRow[];
  attempts: ExamAttempt[];
  questionAnalysis: QuestionAnalysisItem[];
  questions: Question[];
  teachers: UserAccount[];
  students: UserAccount[];
  tokens: SubjectToken[];
  cheatLogs: CheatLogEntry[];
  subjects: string[];
  classes: string[];
  filterSubject: string;
  filterClass: string;
  onFilterSubjectChange: (v: string) => void;
  onFilterClassChange: (v: string) => void;
  onRefresh: () => Promise<void>;
}

export function RekapAndAnalysisView({
  token,
  summaries,
  attempts,
  questionAnalysis,
  questions,
  teachers,
  students,
  tokens,
  cheatLogs,
  subjects,
  classes,
  filterSubject,
  filterClass,
  onFilterSubjectChange,
  onFilterClassChange,
  onRefresh,
}: RekapAndAnalysisViewProps) {
  const [subTab, setSubTab] = useState<'scores' | 'history' | 'items' | 'cheats' | 'sheet'>('scores');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'normal' | 'forced' | 'in_progress'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<
    'name_asc' | 'name_desc' | 'score_desc' | 'score_asc' | 'class' | 'recent'
  >('name_asc');
  const [selectedStudentSummary, setSelectedStudentSummary] = useState<RekapSummaryRow | null>(null);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>('');
  const [gradingSaving, setGradingSaving] = useState<string | null>(null);

  const questionMap = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

  const filteredSummaries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = summaries.filter((s) => {
      if (!q) return true;
      return `${s.studentName} ${s.studentUsername} ${s.className} ${s.subject}`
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
  }, [summaries, searchQuery, sortBy]);

  const sortedHistoryAttempts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = attempts.filter((att) => {
      if (filterSubject && att.subject !== filterSubject) return false;
      if (filterClass && att.className !== filterClass) return false;
      if (q) {
        const hay = `${att.studentName} ${att.studentUsername} ${att.className} ${att.subject} ${att.attemptLabel}`.toLowerCase();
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
  }, [attempts, filterSubject, filterClass, searchQuery, sortBy]);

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

  const filteredQuestionAnalysis = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = questionAnalysis.filter((qa) => {
      if (filterSubject && qa.subject !== filterSubject) return false;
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
        const hay = `${qa.subject} ${qa.className} ${qa.type} ${qa.promptSnippet} ${qa.difficulty}`.toLowerCase();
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
  }, [questionAnalysis, filterSubject, filterClass, searchQuery, sortBy]);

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
    return (
      summaries.find(
        (s) =>
          s.studentId === selectedStudentSummary.studentId &&
          s.subject === selectedStudentSummary.subject &&
          s.className === selectedStudentSummary.className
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

  return (
    <div className="space-y-6">
      {/* Top Search, Filter, Sort & Export Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari siswa, kelas, mapel..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm bg-white"
            />
          </div>

          <select
            value={filterSubject}
            onChange={(e) => onFilterSubjectChange(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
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
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
          >
            <option value="">Semua Kelas</option>
            {classes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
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
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" /> Unduh CSV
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
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" /> Ekspor Canva Sheet (.xlsx)
          </button>
        </div>
      </div>

      {/* Sub-navigation Segmented Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl">
        <button
          type="button"
          onClick={() => setSubTab('scores')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'scores' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Rekap Nilai (Murni & Remedial)
        </button>
        <button
          type="button"
          onClick={() => setSubTab('history')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <History className="h-3.5 w-3.5" /> Riwayat Pengerjaan ({attempts.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('items')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'items' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Analisis Butir Soal
        </button>
        <button
          type="button"
          onClick={() => setSubTab('cheats')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'cheats' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Rekam Jejak Kecurangan ({cheatLogs.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('sheet')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            subTab === 'sheet' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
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
                  <p className="text-xs text-slate-500">
                    {ca.subject} · {ca.className}
                  </p>
                  <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                    {(ca.sum / ca.count).toFixed(1)}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {ca.passed}/{ca.count} siswa tuntas (KKM 70)
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Rekapitulasi Skor Individu & Kelas
                </h3>
                <p className="text-xs text-slate-500">
                  Nilai Murni (1x pengerjaan, tuntas &ge; 70) serta nilai Remedial 1, 2, dan 3 (&lt; 70).
                </p>
              </div>
              <span className="text-xs text-slate-500">{filteredSummaries.length} data siswa</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left">Nama Siswa</th>
                    <th className="px-4 py-3 text-left">Kelas / Absen</th>
                    <th className="px-4 py-3 text-left">Mapel</th>
                    <th className="px-4 py-3 text-right">Nilai Murni</th>
                    <th className="px-4 py-3 text-right">Rem 1</th>
                    <th className="px-4 py-3 text-right">Rem 2</th>
                    <th className="px-4 py-3 text-right">Rem 3</th>
                    <th className="px-4 py-3 text-right">Skor Akhir</th>
                    <th className="px-4 py-3 text-left">Ketuntasan &amp; Penyelesaian</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSummaries.map((s) => {
                    const latestAtt = s.attempts[s.attempts.length - 1];
                    const completionInfo = latestAtt ? describeAttemptCompletion(latestAtt) : null;
                    const isTerminatedCheat = latestAtt?.status === 'terminated_cheat';
                    const studentGroups = summaries
                      .filter((row) => row.studentId === s.studentId)
                      .map((row) => ({
                        subject: row.subject,
                        className: row.className,
                        attempts: row.attempts,
                      }));
                    return (
                      <tr key={`${s.studentId}-${s.subject}-${s.className}`} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{s.studentName}</p>
                          <p className="text-xs font-mono text-slate-500">{s.studentUsername}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {s.className} · No. {s.absentNumber}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{s.subject}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          {s.murni ? s.murni.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {s.remedial1 ? s.remedial1.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {s.remedial2 ? s.remedial2.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {s.remedial3 ? s.remedial3.score.toFixed(1) : '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                          {s.finalScore.toFixed(1)}
                        </td>
                        <td className="px-4 py-3 space-y-0.5">
                          <div>
                            {isTerminatedCheat ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                                <AlertTriangle className="h-3.5 w-3.5" /> Wajib Remedial (Curang)
                              </span>
                            ) : s.isPassed ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Tuntas
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Selesai (&lt;70)
                              </span>
                            )}
                          </div>
                          {completionInfo && (
                            <p
                              className={`text-[11px] font-medium ${
                                completionInfo.tone === 'emerald'
                                  ? 'text-emerald-700'
                                  : completionInfo.tone === 'red'
                                    ? 'text-red-700'
                                    : completionInfo.tone === 'amber'
                                      ? 'text-amber-700'
                                      : 'text-sky-700'
                              }`}
                            >
                              {completionInfo.label}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStudentSummary(s);
                                setSelectedAttemptId(s.attempts[s.attempts.length - 1]?.id || '');
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" /> Riwayat &amp; Detail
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
                                    studentGroups
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                <FileText className="h-3.5 w-3.5" /> PDF
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredSummaries.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-4 py-10 text-center text-sm text-slate-500">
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
              <p className="text-xs text-slate-500">Total Riwayat Pengerjaan</p>
              <p className="font-mono text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {historyStats.total}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-emerald-700 font-medium">Selesai Sampai Akhir</p>
              <p className="font-mono text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                {historyStats.normal}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-red-700 font-medium">Diselesaikan (Waktu / 3x Tab)</p>
              <p className="font-mono text-2xl font-bold text-red-700 mt-1 tabular-nums">
                {historyStats.forced}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-sky-700 font-medium">Sedang Mengerjakan</p>
              <p className="font-mono text-2xl font-bold text-sky-700 mt-1 tabular-nums">
                {historyStats.inProgress}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Riwayat Pengerjaan Soal &amp; Cara Penyelesaian
                </h3>
                <p className="text-xs text-slate-500">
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
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      historyFilter === f.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left">Siswa</th>
                    <th className="px-4 py-3 text-left">Kelas &amp; Mapel</th>
                    <th className="px-4 py-3 text-left">Tahap</th>
                    <th className="px-4 py-3 text-left">Waktu Mulai &amp; Selesai</th>
                    <th className="px-4 py-3 text-right">Terjawab</th>
                    <th className="px-4 py-3 text-right">Tab</th>
                    <th className="px-4 py-3 text-right">Skor</th>
                    <th className="px-4 py-3 text-left">Status Penyelesaian</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistoryAttempts.map((att) => {
                    const comp = describeAttemptCompletion(att);
                    const answered = countAttemptAnswered(att);
                    const totalQ = att.questionOrder.length;
                    const matchedSummary = summaries.find(
                      (s) =>
                        s.studentId === att.studentId &&
                        s.subject === att.subject &&
                        s.className === att.className
                    );
                    return (
                      <tr key={att.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{att.studentName}</p>
                          <p className="text-xs font-mono text-slate-500">
                            {att.studentUsername} · Absen {att.absentNumber}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          <p className="font-semibold text-slate-800">{att.subject}</p>
                          <p className="text-slate-500">{att.className}</p>
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold text-slate-800">
                          {att.attemptLabel}
                        </td>
                        <td className="px-4 py-3 text-xs font-mono text-slate-600">
                          <p>Mulai: {new Date(att.startedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</p>
                          <p>
                            {att.finishedAt
                              ? `Selesai: ${new Date(att.finishedAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}`
                              : 'Masih aktif'}{' '}
                            · {formatAttemptDurationUsed(att)}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums font-semibold text-slate-800">
                          {answered}/{totalQ}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                          <span className={att.cheatCount >= 3 ? 'text-red-700 font-bold' : 'text-slate-700'}>
                            {att.cheatCount}/3
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                          {att.score.toFixed(1)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold ${
                              comp.tone === 'emerald'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                : comp.tone === 'red'
                                  ? 'border-red-200 bg-red-50 text-red-800'
                                  : comp.tone === 'amber'
                                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                                    : 'border-sky-200 bg-sky-50 text-sky-800'
                            }`}
                          >
                            {comp.tone === 'emerald' && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                            {comp.tone === 'red' && <AlertTriangle className="h-3 w-3 shrink-0" />}
                            {comp.tone === 'amber' && <Clock className="h-3 w-3 shrink-0" />}
                            {comp.tone === 'sky' && <Clock className="h-3 w-3 shrink-0" />}
                            {comp.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {matchedSummary && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStudentSummary(matchedSummary);
                                setSelectedAttemptId(att.id);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" /> Detail
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredHistoryAttempts.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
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

      {/* TAB 2: ITEM DIFFICULTY ANALYSIS */}
      {subTab === 'items' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-base font-bold text-slate-900">
              Analisis Butir Soal Per Nomor & Tingkat Kesukaran
            </h3>
            <p className="text-xs text-slate-500">
              Kategori otomatis berdasarkan persentase benar: Mudah (&ge; 70%), Sedang (30%–69%), Sulit (&lt; 30%).
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left">No.</th>
                  <th className="px-4 py-3 text-left">Mapel & Kelas</th>
                  <th className="px-4 py-3 text-left">Bentuk Soal</th>
                  <th className="px-4 py-3 text-left">Cuplikan Soal</th>
                  <th className="px-4 py-3 text-right">Benar</th>
                  <th className="px-4 py-3 text-right">Salah</th>
                  <th className="px-4 py-3 text-right">Kosong</th>
                  <th className="px-4 py-3 text-right">% Benar</th>
                  <th className="px-4 py-3 text-left">Kategori</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredQuestionAnalysis.map((qa) => (
                  <tr key={qa.questionId} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-bold text-slate-800">{qa.number}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {qa.subject} · {qa.className}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700">{qa.type}</td>
                    <td className="px-4 py-3 text-xs text-slate-600 max-w-xs truncate">
                      {qa.promptSnippet}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-700 font-semibold tabular-nums">
                      {qa.correctCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-red-700 font-semibold tabular-nums">
                      {qa.wrongCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-500 tabular-nums">
                      {qa.unansweredCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                      {qa.correctPercentage.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold">
                      {qa.difficulty === 'Mudah' && (
                        <span className="text-emerald-700">● Mudah</span>
                      )}
                      {qa.difficulty === 'Sedang' && (
                        <span className="text-amber-700">▲ Sedang</span>
                      )}
                      {qa.difficulty === 'Sulit' && (
                        <span className="text-red-700">■ Sulit</span>
                      )}
                      {qa.difficulty === 'Belum Ada Data' && (
                        <span className="text-slate-400">Belum Ada Data</span>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredQuestionAnalysis.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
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
              <h3 className="font-display text-base font-bold text-slate-900">
                Rekam Jejak Pelanggaran &amp; Kecurangan Per Murid
              </h3>
              <p className="text-xs text-slate-500">
                Setiap murid tercatat tersendiri sesuai pelanggaran pindah tab, keluar aplikasi, screenshot, copy-paste, atau dikeluarkan guru.
              </p>
            </div>
            <span className="text-xs text-slate-500">
              {studentCheatGroups.length} murid terdampak
            </span>
          </div>
          <div className="p-4 space-y-4">
            {studentCheatGroups.map((grp) => (
              <div key={grp.studentId} className="rounded-xl border border-red-200 overflow-hidden">
                <div className="px-4 py-3 bg-red-50 border-b border-red-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{grp.studentName}</p>
                    <p className="text-xs text-slate-600">
                      Kelas {grp.className} · Mapel: {Array.from(grp.subjects).join(', ')}
                    </p>
                  </div>
                  <span className="rounded-md bg-red-700 px-2.5 py-1 text-xs font-mono font-bold text-white">
                    {grp.logs.length} Kejadian
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2 text-left">Waktu</th>
                        <th className="px-4 py-2 text-left">Mapel</th>
                        <th className="px-4 py-2 text-left">Jenis Kejadian</th>
                        <th className="px-4 py-2 text-left">Keterangan</th>
                        <th className="px-4 py-2 text-right">Soal #</th>
                        <th className="px-4 py-2 text-left">Perangkat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {grp.logs.map((cl) => (
                        <tr key={cl.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2 font-mono text-slate-600 tabular-nums">
                            {new Date(cl.createdAt).toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-2 text-slate-700">{cl.subject}</td>
                          <td className="px-4 py-2 font-mono font-semibold text-red-700">
                            {cl.eventType}
                          </td>
                          <td className="px-4 py-2 text-slate-700">{cl.detail}</td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums">
                            {cl.questionNumber}
                          </td>
                          <td className="px-4 py-2 text-slate-600">{cl.deviceType}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            {studentCheatGroups.length === 0 && (
              <p className="py-10 text-center text-sm text-slate-500">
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
                <h3 className="font-display text-base font-bold text-slate-900">
                  Sheet Data Permanen (Admin, Guru, Siswa & Jawaban)
                </h3>
                <p className="text-xs text-slate-500">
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
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <Download className="h-3.5 w-3.5" /> Unduh Workbook Canva Sheet (.xlsx)
            </button>
          </div>

          <div className="overflow-x-auto max-h-[520px]">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-100 sticky top-0 text-slate-700 font-semibold">
                <tr>
                  <th className="border border-slate-200 px-3 py-2 text-left">Siswa</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">Kelas</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">Mapel</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">Tahap</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">No. Soal</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">Tipe</th>
                  <th className="border border-slate-200 px-3 py-2 text-left">Jawaban Tersimpan</th>
                  <th className="border border-slate-200 px-3 py-2 text-right">Skor Soal</th>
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
                        <td className="border border-slate-200 px-3 py-1.5 font-medium">
                          {att.studentName}
                        </td>
                        <td className="border border-slate-200 px-3 py-1.5">{att.className}</td>
                        <td className="border border-slate-200 px-3 py-1.5">{att.subject}</td>
                        <td className="border border-slate-200 px-3 py-1.5">{att.attemptLabel}</td>
                        <td className="border border-slate-200 px-3 py-1.5 font-mono">
                          #{qIdx + 1}
                        </td>
                        <td className="border border-slate-200 px-3 py-1.5 font-mono">
                          {q?.type || '-'}
                        </td>
                        <td className="border border-slate-200 px-3 py-1.5 max-w-sm truncate">
                          {ansText}
                        </td>
                        <td className="border border-slate-200 px-3 py-1.5 text-right font-mono tabular-nums font-semibold">
                          {Math.round(ratio * 100)}%
                        </td>
                      </tr>
                    );
                  })
                )}
                {attempts.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Analisis Jawaban: {liveSelectedSummary.studentName}
                </h3>
                <p className="text-xs text-slate-500">
                  {liveSelectedSummary.className} · {liveSelectedSummary.subject} · Skor:{' '}
                  <span className="font-mono font-bold text-slate-900">
                    {activeInspectionAttempt.score.toFixed(2)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudentSummary(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2 bg-white">
              {liveSelectedSummary.attempts.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => setSelectedAttemptId(att.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                    activeInspectionAttempt.id === att.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {att.attemptLabel} ({att.score.toFixed(1)})
                </button>
              ))}
            </div>

            {/* Attempt Completion Context Banner */}
            {(() => {
              const comp = describeAttemptCompletion(activeInspectionAttempt);
              return (
                <div className="px-6 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-slate-800">Cara Penyelesaian: </span>
                    <span
                      className={`font-bold ${
                        comp.tone === 'emerald'
                          ? 'text-emerald-700'
                          : comp.tone === 'red'
                            ? 'text-red-700'
                            : comp.tone === 'amber'
                              ? 'text-amber-700'
                              : 'text-sky-700'
                      }`}
                    >
                      {comp.label}
                    </span>
                    <span className="text-slate-500"> — {comp.detail}</span>
                  </div>
                  <div className="font-mono text-slate-600 tabular-nums">
                    Terjawab: {countAttemptAnswered(activeInspectionAttempt)}/{activeInspectionAttempt.questionOrder.length} · Durasi: {formatAttemptDurationUsed(activeInspectionAttempt)} · Tab: {activeInspectionAttempt.cheatCount}/3
                  </div>
                </div>
              );
            })()}

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {activeInspectionAttempt.questionOrder.map((qId, idx) => {
                const q = questionMap.get(qId);
                const rec = activeInspectionAttempt.answers[qId];
                const effectivePct = Math.round(
                  (typeof rec?.manualScoreRatio === 'number'
                    ? rec.manualScoreRatio
                    : rec?.autoScoreRatio ?? 0) * 100
                );

                return (
                  <div key={qId} className="rounded-xl border border-slate-200 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <span className="text-xs font-bold text-slate-900">
                        Soal #{idx + 1} · {q ? QUESTION_TYPE_LABELS[q.type] : 'Soal'}
                      </span>
                      <span
                        className={`text-xs font-mono font-bold ${
                          effectivePct >= 70
                            ? 'text-emerald-700'
                            : effectivePct > 0
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        Skor Soal: {effectivePct}%
                      </span>
                    </div>

                    {q && <RichQuestionRenderer html={q.promptHtml} chartConfig={q.chartConfig} className="text-xs" />}

                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
                      <p className="font-semibold text-slate-700">Jawaban Siswa:</p>
                      <p className="text-slate-900 whitespace-pre-wrap">
                        {rec?.selectedKeys?.length
                          ? rec.selectedKeys.join(', ')
                          : rec?.bsAnswers
                            ? Object.entries(rec.bsAnswers)
                                .map(([k, v]) => `${k}: ${v ? 'Benar' : 'Salah'}`)
                                .join(' | ')
                            : rec?.matchingAnswers
                              ? Object.entries(rec.matchingAnswers)
                                  .map(([k, v]) => `${k} → ${v}`)
                                  .join(' | ')
                              : rec?.textAnswer || rec?.unansweredReason || '(Kosong)'}
                      </p>
                    </div>

                    {(q?.type === 'URAIAN' || q?.type === 'ISIAN') && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-xs font-medium text-slate-600">
                          Koreksi Nilai Manual Guru:
                        </span>
                        {[0, 25, 50, 75, 100].map((val) => (
                          <button
                            key={val}
                            type="button"
                            disabled={gradingSaving === qId}
                            onClick={() => handleManualGrade(activeInspectionAttempt.id, qId, val)}
                            className={`px-2.5 py-1 rounded text-xs font-mono font-semibold border ${
                              effectivePct === val
                                ? 'bg-sky-700 text-white border-sky-700'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {val}%
                          </button>
                        ))}
                        {gradingSaving === qId && (
                          <span className="inline-flex items-center gap-1 text-xs text-sky-700">
                            <Save className="h-3 w-3" /> Menyimpan...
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
    </div>
  );
}
