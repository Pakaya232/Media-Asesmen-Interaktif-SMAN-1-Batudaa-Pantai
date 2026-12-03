import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Save,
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
  downloadStudentResultPdf,
  exportCanvaSheetWorkbook,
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
  const [subTab, setSubTab] = useState<'scores' | 'items' | 'cheats' | 'sheet'>('scores');
  const [selectedStudentSummary, setSelectedStudentSummary] = useState<RekapSummaryRow | null>(null);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string>('');
  const [gradingSaving, setGradingSaving] = useState<string | null>(null);

  const questionMap = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

  const classAverages = useMemo(() => {
    const map = new Map<string, { subject: string; className: string; count: number; sum: number; passed: number }>();
    for (const s of summaries) {
      const key = `${s.subject}::${s.className}`;
      const cur = map.get(key) || { subject: s.subject, className: s.className, count: 0, sum: 0, passed: 0 };
      cur.count += 1;
      cur.sum += s.finalScore;
      if (s.isPassed) cur.passed += 1;
      map.set(key, cur);
    }
    return Array.from(map.values());
  }, [summaries]);

  const activeInspectionAttempt = useMemo(() => {
    if (!selectedStudentSummary) return null;
    return (
      selectedStudentSummary.attempts.find((a) => a.id === selectedAttemptId) ||
      selectedStudentSummary.attempts[selectedStudentSummary.attempts.length - 1] ||
      null
    );
  }, [selectedStudentSummary, selectedAttemptId]);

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
      {/* Top Filter & Export Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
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
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'scores' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Rekap Nilai (Murni & Remedial)
        </button>
        <button
          type="button"
          onClick={() => setSubTab('items')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'items' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Analisis Butir Soal
        </button>
        <button
          type="button"
          onClick={() => setSubTab('cheats')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'cheats' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Rekam Jejak Kecurangan ({cheatLogs.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('sheet')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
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
              <span className="text-xs text-slate-500">{summaries.length} data siswa</span>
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
                    <th className="px-4 py-3 text-left">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summaries.map((s) => (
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
                      <td className="px-4 py-3">
                        {s.isPassed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Tuntas
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                            <AlertTriangle className="h-3.5 w-3.5" /> Remedial
                          </span>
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
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5" /> Analisis
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadStudentResultPdf(
                                s.studentName,
                                s.studentUsername,
                                s.className,
                                s.absentNumber,
                                s.subject,
                                s.attempts
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <FileText className="h-3.5 w-3.5" /> PDF
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {summaries.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-4 py-10 text-center text-sm text-slate-500">
                        Belum ada data pengerjaan tes yang selesai atau tersimpan.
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
                {questionAnalysis.map((qa) => (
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
                {questionAnalysis.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                      Belum ada butir soal untuk dianalisis.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: CHEAT LOGS */}
      {subTab === 'cheats' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-base font-bold text-slate-900">
              Log Pindah Tab, Keluar Aplikasi, Screenshot & Copy-Paste
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left">Waktu</th>
                  <th className="px-4 py-3 text-left">Siswa</th>
                  <th className="px-4 py-3 text-left">Kelas & Mapel</th>
                  <th className="px-4 py-3 text-left">Jenis Kejadian</th>
                  <th className="px-4 py-3 text-left">Keterangan</th>
                  <th className="px-4 py-3 text-right">Soal #</th>
                  <th className="px-4 py-3 text-left">Perangkat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cheatLogs.map((cl) => (
                  <tr key={cl.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                      {new Date(cl.createdAt).toLocaleString('id-ID')}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{cl.studentName}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {cl.className} · {cl.subject}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-red-700">
                      {cl.eventType}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">{cl.detail}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      {cl.questionNumber}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{cl.deviceType}</td>
                  </tr>
                ))}
                {cheatLogs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                      Tidak ada pelanggaran kecurangan tercatat.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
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
      {selectedStudentSummary && activeInspectionAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Analisis Jawaban: {selectedStudentSummary.studentName}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedStudentSummary.className} · {selectedStudentSummary.subject} · Skor:{' '}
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
              {selectedStudentSummary.attempts.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => setSelectedAttemptId(att.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    activeInspectionAttempt.id === att.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {att.attemptLabel} ({att.score.toFixed(1)})
                </button>
              ))}
            </div>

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
