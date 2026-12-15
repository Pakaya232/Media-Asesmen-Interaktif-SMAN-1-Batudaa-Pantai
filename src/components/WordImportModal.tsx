import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, Edit3, FileUp, PlusCircle, Trash2, UploadCloud, X } from 'lucide-react';
import type { QuestionType, SemesterType } from '../types';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_ACADEMIC_YEARS,
  DEFAULT_CLASSES,
  DEFAULT_QUESTION_DURATION,
  DEFAULT_SEMESTER,
  DEFAULT_SUBJECTS,
  QUESTION_TYPE_LABELS,
  normalizeSemester,
} from '../types';
import {
  downloadWordTemplateDoc,
  type ImportedQuestionDraft,
  parseWordDocumentToQuestions,
} from '../utils/wordImporter';
import { RichQuestionRenderer } from './RichQuestionRenderer';

interface WordImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportConfirm: (questions: ImportedQuestionDraft[]) => Promise<void>;
  allowedSubjects: string[];
  allowedClasses: string[];
  defaultSemester?: SemesterType;
  defaultAcademicYear?: string;
  academicYears?: string[];
}

export function WordImportModal({
  isOpen,
  onClose,
  onImportConfirm,
  allowedSubjects,
  allowedClasses,
  defaultSemester = DEFAULT_SEMESTER,
  defaultAcademicYear = DEFAULT_ACADEMIC_YEAR,
  academicYears = DEFAULT_ACADEMIC_YEARS,
}: WordImportModalProps) {
  const subjectChoices = allowedSubjects.length > 0 ? allowedSubjects : DEFAULT_SUBJECTS;
  const classChoices = allowedClasses.length > 0 ? allowedClasses : DEFAULT_CLASSES;
  const yearChoices = Array.from(new Set([...academicYears, defaultAcademicYear])).filter(Boolean);

  const [subject, setSubject] = useState(subjectChoices[0]);
  const [semester, setSemester] = useState<SemesterType>(normalizeSemester(defaultSemester));
  const [academicYear, setAcademicYear] = useState<string>(defaultAcademicYear);
  const [targetClasses, setTargetClasses] = useState<string[]>([classChoices[0]]);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileName, setFileName] = useState('');
  const [drafts, setDrafts] = useState<ImportedQuestionDraft[]>([]);
  const [error, setError] = useState('');
  const [editingPromptIndex, setEditingPromptIndex] = useState<number | null>(null);
  const [sharedStimulusOpen, setSharedStimulusOpen] = useState(false);
  const [sharedStimulusText, setSharedStimulusText] = useState('');
  const [sharedTargetNums, setSharedTargetNums] = useState('1');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setSemester(normalizeSemester(defaultSemester));
      setAcademicYear(defaultAcademicYear);
    }
  }, [isOpen, defaultSemester, defaultAcademicYear]);

  useEffect(() => {
    if (!subjectChoices.includes(subject) && subjectChoices.length > 0) {
      setSubject(subjectChoices[0]);
    }
  }, [subjectChoices, subject]);

  useEffect(() => {
    setTargetClasses((prev) => {
      const valid = prev.filter((c) => classChoices.includes(c));
      return valid.length > 0 ? valid : classChoices[0] ? [classChoices[0]] : [];
    });
  }, [classChoices]);

  if (!isOpen) return null;

  const handleFileSelect = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setError('Mohon pilih dokumen Word berformat .docx (bukan .doc lama atau PDF).');
      return;
    }
    setParsing(true);
    setFileName(file.name);
    try {
      const primaryClass = targetClasses[0] || classChoices[0] || 'XA';
      const { questions } = await parseWordDocumentToQuestions(file, subject, primaryClass);
      if (questions.length === 0) {
        setError(
          'Tidak ditemukan pola soal bernomor (misalnya "1. ...", "2. ...") di dalam dokumen. Gunakan format Template Word atau beri nomor urut di awal setiap soal.'
        );
      }
      setDrafts(questions);
      setEditingPromptIndex(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membaca dokumen Word.');
    } finally {
      setParsing(false);
    }
  };

  const handleApplySharedStimulus = () => {
    const cleanText = sharedStimulusText.trim();
    if (!cleanText || drafts.length === 0) return;

    const indices = new Set<number>();
    const parts = sharedTargetNums.split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const range = part.match(/^(\d+)-(\d+)$/);
      if (range) {
        const s = Number(range[1]);
        const e = Number(range[2]);
        for (let n = s; n <= e; n++) {
          if (n >= 1 && n <= drafts.length) indices.add(n - 1);
        }
      } else {
        const n = Number(part);
        if (n >= 1 && n <= drafts.length) indices.add(n - 1);
      }
    }
    if (indices.size === 0) return;

    const paragraphs = cleanText
      .split(/\n+/)
      .map((line) => `<p style="text-align: justify;">${line.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
      .join('\n');
    const stimBox = `<div class="tka-stimulus-box" style="background:#f8fafc;border-left:4px solid #0284c7;padding:12px 14px;border-radius:8px;margin-bottom:12px;">\n${paragraphs}\n</div>`;

    setDrafts((prev) =>
      prev.map((q, idx) =>
        indices.has(idx) ? { ...q, promptHtml: `${stimBox}\n${q.promptHtml}` } : q
      )
    );
    setSharedStimulusText('');
    setSharedStimulusOpen(false);
  };

  const handleConfirm = async () => {
    if (drafts.length === 0) return;
    if (targetClasses.length === 0) {
      setError('Pilih minimal satu kelas tujuan.');
      return;
    }
    setImporting(true);
    setError('');
    try {
      const primaryClass = targetClasses[0];
      const synced = drafts.map((d) => ({
        ...d,
        subject,
        className: primaryClass,
        targetClasses,
        semester,
        academicYear,
      }));
      await onImportConfirm(synced);
      setDrafts([]);
      setFileName('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengimpor soal ke Bank Soal.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 bg-slate-50 gap-3">
          <div className="min-w-0">
            <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
              Impor Soal &amp; Stimulus Otomatis dari Dokumen Word (.docx)
            </h3>
            <p className="text-xs sm:text-sm text-slate-700 mt-0.5">
              Menyalin wacana/stimulus, teks rata kiri-kanan, gambar, grafik, tabel, dan rumus matematika secara utuh ke Bank Soal.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-900 shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm sm:text-base font-medium text-red-900">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">Mata Pelajaran Tujuan</label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base bg-white text-slate-900"
              >
                {subjectChoices.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">Semester</label>
              <select
                value={semester}
                onChange={(e) => setSemester(normalizeSemester(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base bg-white text-slate-900"
              >
                <option value="Ganjil">Semester Ganjil (ASAS)</option>
                <option value="Genap">Semester Genap (ASAT)</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">Tahun Ajaran</label>
              <select
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base bg-white text-slate-900"
              >
                {yearChoices.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                Kelas Tujuan (Pilih 1 atau lebih)
              </label>
              <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 min-h-[44px]">
                {classChoices.map((c) => {
                  const selected = targetClasses.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setTargetClasses((prev) =>
                          selected
                            ? prev.length > 1
                              ? prev.filter((item) => item !== c)
                              : prev
                            : [...prev, c]
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-sm font-semibold border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" />}
                      {c}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <button
                type="button"
                onClick={downloadWordTemplateDoc}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Download className="h-4 w-4" /> Unduh Template Word
              </button>
            </div>
          </div>

          <div
            onClick={() => fileRef.current?.click()}
            className="border-2 border-dashed border-slate-300 rounded-xl p-5 sm:p-8 text-center hover:border-sky-600 hover:bg-sky-50/40 transition-colors cursor-pointer"
          >
            <UploadCloud className="h-10 w-10 text-slate-500 mx-auto mb-2" />
            <p className="text-base font-bold text-slate-900">
              {parsing
                ? 'Sedang membaca dan mengonversi isi & stimulus dokumen Word...'
                : fileName
                  ? `File dipilih: ${fileName} (Klik untuk ganti)`
                  : 'Klik di sini untuk memilih dokumen Word (.docx)'}
            </p>
            <p className="text-sm text-slate-700 mt-1">
              Otomatis mendeteksi Wacana/Stimulus di atas soal, gambar tertanam, tabel terstruktur, paragraf rata kiri-kanan, dan rumus Equation Word.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".docx"
              onChange={(e) => handleFileSelect(e.target.files?.[0])}
              className="hidden"
            />
          </div>

          {drafts.length > 0 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h4 className="text-base font-bold text-slate-900">
                    Hasil Konversi Dokumen ({drafts.length} Soal Terdeteksi)
                  </h4>
                  <span className="text-sm text-slate-700">
                    Periksa stimulus, jenis soal, dan kunci jawaban sebelum menyimpan permanen.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSharedStimulusOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-2 text-sm font-semibold text-sky-900 hover:bg-sky-100"
                >
                  <PlusCircle className="h-4 w-4" /> Sisipkan Stimulus Tambahan ke Soal
                </button>
              </div>

              {sharedStimulusOpen && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-sky-950">
                      Sisipkan Stimulus / Wacana ke Nomor Soal Tertentu
                    </p>
                    <button
                      type="button"
                      onClick={() => setSharedStimulusOpen(false)}
                      className="text-sm font-semibold text-sky-800 hover:underline"
                    >
                      Tutup
                    </button>
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-slate-800 mb-1">
                      Nomor Soal Tujuan (contoh: 1, 2 atau 1-5)
                    </label>
                    <input
                      type="text"
                      value={sharedTargetNums}
                      onChange={(e) => setSharedTargetNums(e.target.value)}
                      placeholder="Contoh: 1, 2, 3 atau 1-5"
                      className="w-full sm:w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-slate-800 mb-1">
                      Teks Stimulus / Wacana
                    </label>
                    <textarea
                      rows={3}
                      value={sharedStimulusText}
                      onChange={(e) => setSharedStimulusText(e.target.value)}
                      placeholder="Tempel teks wacana atau stimulus di sini..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleApplySharedStimulus}
                    className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
                  >
                    Terapkan Stimulus ke Soal Terpilih
                  </button>
                </div>
              )}

              {drafts.map((q, idx) => {
                const hasStimulus =
                  q.promptHtml.includes('tka-stimulus-box') ||
                  q.promptHtml.includes('<table') ||
                  q.promptHtml.includes('<img');
                const isEditingPrompt = editingPromptIndex === idx;

                return (
                  <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-mono text-sm font-bold text-slate-900">
                          Soal #{idx + 1}
                        </span>
                        {hasStimulus && (
                          <span className="rounded bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-900">
                            Dengan Stimulus
                          </span>
                        )}
                        <select
                          value={q.type}
                          onChange={(e) => {
                            const nextType = e.target.value as QuestionType;
                            const next = [...drafts];
                            next[idx] = {
                              ...q,
                              type: nextType,
                              durationSeconds: DEFAULT_QUESTION_DURATION[nextType],
                            };
                            setDrafts(next);
                          }}
                          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800"
                        >
                          {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((qt) => (
                            <option key={qt} value={qt}>
                              {QUESTION_TYPE_LABELS[qt]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setEditingPromptIndex(isEditingPrompt ? null : idx)}
                          className="inline-flex items-center gap-1 text-sm font-semibold text-sky-800 hover:underline"
                        >
                          <Edit3 className="h-4 w-4" />{' '}
                          {isEditingPrompt ? 'Selesai Edit Teks' : 'Edit Stimulus/Soal'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDrafts(drafts.filter((_, i) => i !== idx))}
                          className="inline-flex items-center gap-1 text-sm font-semibold text-red-700 hover:underline"
                        >
                          <Trash2 className="h-4 w-4" /> Hapus dari daftar
                        </button>
                      </div>
                    </div>

                    {isEditingPrompt ? (
                      <div className="space-y-2">
                        <textarea
                          rows={5}
                          value={q.promptHtml}
                          onChange={(e) => {
                            const next = [...drafts];
                            next[idx] = { ...q, promptHtml: e.target.value };
                            setDrafts(next);
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm font-mono text-slate-900"
                        />
                        <div className="bg-white rounded-lg border border-slate-200 p-4">
                          <RichQuestionRenderer html={q.promptHtml} className="text-base" />
                        </div>
                      </div>
                    ) : (
                      <div className="bg-white rounded-lg border border-slate-200 p-4">
                        <RichQuestionRenderer html={q.promptHtml} className="text-base" />
                      </div>
                    )}

                    {(q.type === 'PG' || q.type === 'PGK') && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                        {q.options.map((opt) => (
                          <div
                            key={opt.id}
                            className={`rounded-lg border px-3.5 py-2.5 flex items-start gap-2 min-w-0 ${
                              q.correctKeys.includes(opt.id)
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-950 font-medium'
                                : 'border-slate-200 bg-white text-slate-800'
                            }`}
                          >
                            <span className="font-mono font-bold shrink-0">{opt.id}.</span>
                            <div className="min-w-0 flex-1">
                              <RichQuestionRenderer html={opt.textHtml} className="text-sm" />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'BS' && (
                      <div className="text-sm space-y-1.5 bg-white rounded-lg border border-slate-200 p-3.5">
                        {q.bsStatements.map((s, si) => (
                          <div key={si} className="flex items-center justify-between gap-2 text-slate-800">
                            <span>
                              P{si + 1}. {s.textHtml}
                            </span>
                            <span className="font-bold text-emerald-800 shrink-0">
                              {s.correct ? 'Benar' : 'Salah'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'MENJODOHKAN' && (
                      <div className="text-sm space-y-1.5 bg-white rounded-lg border border-slate-200 p-3.5">
                        {q.matchingStatements.map((ms, mi) => (
                          <div key={mi} className="flex items-center justify-between gap-2 text-slate-800">
                            <span>
                              P{mi + 1}. {ms.textHtml}
                            </span>
                            <span className="font-mono font-bold text-sky-800 shrink-0">
                              → {ms.correctOptionId}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'ISIAN' && (
                      <div className="text-sm text-slate-800">
                        Kunci Isian Singkat:{' '}
                        <span className="font-mono font-bold text-slate-900">{q.shortAnswerKey || '(Belum diisi)'}</span>
                      </div>
                    )}

                    {q.type === 'URAIAN' && (
                      <div className="text-sm text-slate-800">
                        Kata Kunci Rubrik:{' '}
                        <span className="font-mono font-medium text-slate-900">{q.essayKeywords || '(Dinilai guru / panjang teks)'}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-slate-700">
            Stimulus, gambar, grafik, tabel, rumus, dan perataan paragraf ikut tersimpan ke Bank Soal.
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-100"
            >
              Tutup
            </button>
            <button
              type="button"
              disabled={drafts.length === 0 || importing}
              onClick={handleConfirm}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <FileUp className="h-4 w-4" />
              {importing ? 'Mengimpor...' : `Impor ${drafts.length} Soal ke Bank Soal`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
