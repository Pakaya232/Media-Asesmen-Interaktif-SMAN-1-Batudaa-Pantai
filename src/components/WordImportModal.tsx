import React, { useRef, useState } from 'react';
import { Download, FileUp, Trash2, UploadCloud, X } from 'lucide-react';
import type { Question, QuestionType } from '../types';
import { DEFAULT_CLASSES, DEFAULT_QUESTION_DURATION, DEFAULT_SUBJECTS, QUESTION_TYPE_LABELS } from '../types';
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
}

export function WordImportModal({
  isOpen,
  onClose,
  onImportConfirm,
  allowedSubjects,
  allowedClasses,
}: WordImportModalProps) {
  const subjectChoices = allowedSubjects.length > 0 ? allowedSubjects : DEFAULT_SUBJECTS;
  const classChoices = allowedClasses.length > 0 ? allowedClasses : DEFAULT_CLASSES;

  const [subject, setSubject] = useState(subjectChoices[0]);
  const [className, setClassName] = useState(classChoices[0]);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileName, setFileName] = useState('');
  const [drafts, setDrafts] = useState<ImportedQuestionDraft[]>([]);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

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
      const { questions } = await parseWordDocumentToQuestions(file, subject, className);
      if (questions.length === 0) {
        setError(
          'Tidak ditemukan pola soal bernomor (misalnya "1. ...", "2. ...") di dalam dokumen. Gunakan format Template Word atau beri nomor urut di awal setiap soal.'
        );
      }
      setDrafts(questions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membaca dokumen Word.');
    } finally {
      setParsing(false);
    }
  };

  const handleConfirm = async () => {
    if (drafts.length === 0) return;
    setImporting(true);
    setError('');
    try {
      const synced = drafts.map((d) => ({ ...d, subject, className }));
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
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div>
            <h3 className="font-display text-lg font-bold text-slate-900">
              Impor Soal Otomatis dari Dokumen Word (.docx)
            </h3>
            <p className="text-xs text-slate-500">
              Mengonversi teks rata kiri-kanan, gambar, grafik, tabel, dan rumus matematika secara utuh ke Bank Soal TKA.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Mata Pelajaran Tujuan</label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {subjectChoices.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas Tujuan</label>
              <select
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {classChoices.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <button
                type="button"
                onClick={downloadWordTemplateDoc}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-4 w-4" /> Unduh Template Word
              </button>
            </div>
          </div>

          <div
            onClick={() => fileRef.current?.click()}
            className="border-2 border-dashed border-slate-300 rounded-xl p-8 text-center hover:border-sky-600 hover:bg-sky-50/40 transition-colors cursor-pointer"
          >
            <UploadCloud className="h-9 w-9 text-slate-400 mx-auto mb-2" />
            <p className="text-sm font-semibold text-slate-800">
              {parsing
                ? 'Sedang membaca dan mengonversi isi dokumen Word...'
                : fileName
                  ? `File dipilih: ${fileName} (Klik untuk ganti)`
                  : 'Klik di sini untuk memilih dokumen Word (.docx)'}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Mendukung gambar tertanam, tabel terstruktur, paragraf rata kiri-kanan, dan rumus Equation Word (OMML / LaTeX).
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
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <h4 className="text-sm font-bold text-slate-900">
                  Hasil Konversi Dokumen ({drafts.length} Soal Terdeteksi)
                </h4>
                <span className="text-xs text-slate-500">
                  Periksa jenis soal & kunci jawaban sebelum menyimpan permanen.
                </span>
              </div>

              {drafts.map((q, idx) => (
                <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs font-bold text-slate-900">
                        Soal #{idx + 1}
                      </span>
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
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium"
                      >
                        {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((qt) => (
                          <option key={qt} value={qt}>
                            {QUESTION_TYPE_LABELS[qt]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDrafts(drafts.filter((_, i) => i !== idx))}
                      className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Hapus dari daftar
                    </button>
                  </div>

                  <div className="bg-white rounded-lg border border-slate-200 p-4">
                    <RichQuestionRenderer html={q.promptHtml} className="text-sm" />
                  </div>

                  {(q.type === 'PG' || q.type === 'PGK') && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {q.options.map((opt) => (
                        <div
                          key={opt.id}
                          className={`rounded border px-3 py-2 flex items-start gap-2 ${
                            q.correctKeys.includes(opt.id)
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                              : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          <span className="font-mono font-bold">{opt.id}.</span>
                          <RichQuestionRenderer html={opt.textHtml} className="text-xs" />
                        </div>
                      ))}
                    </div>
                  )}

                  {q.type === 'BS' && (
                    <div className="text-xs space-y-1 bg-white rounded border border-slate-200 p-3">
                      {q.bsStatements.map((s, si) => (
                        <div key={si} className="flex items-center justify-between gap-2">
                          <span>
                            P{si + 1}. {s.textHtml}
                          </span>
                          <span className="font-semibold text-slate-800">
                            {s.correct ? 'Benar' : 'Salah'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {q.type === 'MENJODOHKAN' && (
                    <div className="text-xs space-y-1 bg-white rounded border border-slate-200 p-3">
                      {q.matchingStatements.map((ms, mi) => (
                        <div key={mi} className="flex items-center justify-between gap-2">
                          <span>
                            P{mi + 1}. {ms.textHtml}
                          </span>
                          <span className="font-mono font-semibold text-sky-700">
                            → {ms.correctOptionId}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {q.type === 'ISIAN' && (
                    <div className="text-xs text-slate-700">
                      Kunci Isian Singkat:{' '}
                      <span className="font-mono font-semibold">{q.shortAnswerKey || '(Belum diisi)'}</span>
                    </div>
                  )}

                  {q.type === 'URAIAN' && (
                    <div className="text-xs text-slate-700">
                      Kata Kunci Rubrik:{' '}
                      <span className="font-mono">{q.essayKeywords || '(Dinilai guru / panjang teks)'}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <span className="text-xs text-slate-500">
            Format dokumen tetap dipertahankan persis (tabel, gambar, grafik, rumus, rata kiri-kanan).
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              Tutup
            </button>
            <button
              type="button"
              disabled={drafts.length === 0 || importing}
              onClick={handleConfirm}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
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
