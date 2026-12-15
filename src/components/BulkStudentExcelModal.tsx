import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Copy,
  CreditCard,
  FileSpreadsheet,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { DEFAULT_CLASSES, type UserAccount } from '../types';
import { apiFetch } from '../utils/api';
import {
  downloadStudentAccountsExcel,
  downloadStudentLoginCardsPdf,
} from '../utils/exportPdfAndSheet';

interface BulkStudentExcelModalProps {
  isOpen: boolean;
  onClose: () => void;
  token: string;
  availableClasses: string[];
  onImported: (createdStudents: UserAccount[], className: string) => void;
}

interface ParsedStudentRow {
  id: string;
  fullName: string;
  customUsername?: string;
}

const HEADER_KEYWORDS = new Set([
  'no',
  'no.',
  'nomor',
  'nama',
  'nama lengkap',
  'nama siswa',
  'nama murid',
  'peserta didik',
  'username',
  'kelas',
]);

function parseExcelPastedText(rawText: string): ParsedStudentRow[] {
  const lines = rawText.split(/\r?\n/);
  const rows: ParsedStudentRow[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Split by tab (Excel copy-paste) or semicolon
    const cols = line.includes('\t')
      ? line.split('\t').map((c) => c.trim()).filter(Boolean)
      : line.includes(';')
        ? line.split(';').map((c) => c.trim()).filter(Boolean)
        : [line];

    if (cols.length === 0) continue;

    // Skip typical Excel header row (e.g. "No | Nama Lengkap" or "Nama Siswa")
    if (cols.every((c) => HEADER_KEYWORDS.has(c.toLowerCase()))) {
      continue;
    }

    let fullName = '';
    let customUsername: string | undefined;

    if (cols.length === 1) {
      // Strip optional leading numbering like "1. Nama Siswa" or "1) Nama Siswa"
      fullName = cols[0].replace(/^\d+\s*[\.\)]\s+/, '').trim();
    } else {
      // If col[0] is purely digits (row number / no absen from Excel), take col[1] as name
      if (/^\d+\.?$/.test(cols[0])) {
        fullName = cols[1] || '';
        if (cols[2] && !HEADER_KEYWORDS.has(cols[2].toLowerCase())) {
          customUsername = cols[2];
        }
      } else {
        fullName = cols[0];
        if (cols[1] && !/^\d+$/.test(cols[1]) && !HEADER_KEYWORDS.has(cols[1].toLowerCase())) {
          // If second column doesn't look like class name with dash, treat as optional username if short, else ignore
          if (!cols[1].includes('-')) {
            customUsername = cols[1];
          }
        }
      }
    }

    fullName = fullName.replace(/^["']|["']$/g, '').trim();
    if (!fullName || HEADER_KEYWORDS.has(fullName.toLowerCase())) continue;

    rows.push({
      id: `row_${i}_${Math.random().toString(36).slice(2, 7)}`,
      fullName,
      customUsername: customUsername?.trim() || undefined,
    });
  }

  return rows;
}

export function BulkStudentExcelModal({
  isOpen,
  onClose,
  token,
  availableClasses,
  onImported,
}: BulkStudentExcelModalProps) {
  const classOptions = useMemo(
    () => (availableClasses.length > 0 ? availableClasses : DEFAULT_CLASSES),
    [availableClasses]
  );

  const [selectedClass, setSelectedClass] = useState(classOptions[0] || 'XI-IPS-1');
  const [customClass, setCustomClass] = useState('');
  const [rawPaste, setRawPaste] = useState('');
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdResult, setCreatedResult] = useState<UserAccount[] | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  const parsedRows = useMemo(() => {
    return parseExcelPastedText(rawPaste).filter((r) => !removedIds.has(r.id));
  }, [rawPaste, removedIds]);

  if (!isOpen) return null;

  const targetClass = customClass.trim() || selectedClass;

  const handleResetAndClose = () => {
    setRawPaste('');
    setRemovedIds(new Set());
    setError('');
    setCreatedResult(null);
    setCopiedCredentials(false);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!targetClass) {
      setError('Pilih atau masukkan nama kelas tujuan terlebih dahulu.');
      return;
    }
    if (parsedRows.length === 0) {
      setError('Tempel (Paste) daftar nama murid dari Excel terlebih dahulu.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ users: UserAccount[] }>('/api/users/bulk-students', token, {
        method: 'POST',
        body: JSON.stringify({
          className: targetClass,
          students: parsedRows.map((r) => ({
            fullName: r.fullName,
            username: r.customUsername,
          })),
        }),
      });
      setCreatedResult(res.users);
      onImported(res.users, targetClass);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan daftar murid.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCredentialsForExcel = () => {
    if (!createdResult) return;
    const tsv = [
      'Nama Lengkap\tKelas\tUsername\tPassword Default',
      ...createdResult.map((u) => `${u.fullName}\t${u.classes[0] || targetClass}\t${u.username}\tMurid123`),
    ].join('\n');
    navigator.clipboard?.writeText(tsv);
    setCopiedCredentials(true);
    window.setTimeout(() => setCopiedCredentials(false), 3000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-slate-900">
                Tambah Murid Per Kelas (Copy-Paste dari Excel)
              </h3>
              <p className="text-sm text-slate-700 mt-0.5">
                Salin daftar nama murid dari Excel/Spreadsheet lalu tempel langsung di bawah — username berurut (murid01, dst.) &amp; password (Murid123) dibuat otomatis.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {createdResult ? (
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="h-7 w-7 text-emerald-700 shrink-0" />
                <div>
                  <h4 className="font-display text-lg font-bold text-emerald-950">
                    {createdResult.length} Murid Kelas {targetClass} Berhasil Ditambahkan!
                  </h4>
                  <p className="text-sm text-emerald-900 mt-0.5">
                    Semua murid langsung aktif dengan password default <span className="font-mono font-bold">Murid123</span>.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadStudentLoginCardsPdf(createdResult, `Kelas ${targetClass}`)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
                >
                  <CreditCard className="h-4 w-4" />
                  Download Kartu Login (PDF)
                </button>
                <button
                  type="button"
                  onClick={() => downloadStudentAccountsExcel(createdResult, `Kelas ${targetClass}`)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  Download Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={handleCopyCredentialsForExcel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100"
                >
                  <Copy className="h-4 w-4" />
                  {copiedCredentials ? 'Tersalin!' : 'Salin ke Clipboard'}
                </button>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-sm sm:text-base">
                <thead className="bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left w-12">No</th>
                    <th className="px-4 py-3 text-left">Nama Lengkap</th>
                    <th className="px-4 py-3 text-left">Kelas</th>
                    <th className="px-4 py-3 text-left">Username</th>
                    <th className="px-4 py-3 text-left">Password</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {createdResult.map((u, idx) => (
                    <tr key={u.id}>
                      <td className="px-4 py-2.5 font-mono text-sm text-slate-700">{idx + 1}</td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{u.fullName}</td>
                      <td className="px-4 py-2.5 text-slate-800">{u.classes[0]}</td>
                      <td className="px-4 py-2.5 font-mono text-sm font-bold text-sky-800">{u.username}</td>
                      <td className="px-4 py-2.5 font-mono text-sm text-slate-700">Murid123</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setCreatedResult(null);
                  setRawPaste('');
                  setRemovedIds(new Set());
                }}
                className="px-4 py-2.5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                Tambah Kelas Lain
              </button>
              <button
                type="button"
                onClick={handleResetAndClose}
                className="px-5 py-2.5 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Selesai
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm sm:text-base font-medium text-red-900">
                {error}
              </div>
            )}

            {/* Class Selection */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  1. Pilih Kelas Tujuan
                </label>
                <select
                  value={selectedClass}
                  onChange={(e) => {
                    setSelectedClass(e.target.value);
                    setCustomClass('');
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base bg-white text-slate-900"
                >
                  {classOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  Atau Ketik Nama Kelas Baru (Opsional)
                </label>
                <input
                  type="text"
                  value={customClass}
                  onChange={(e) => setCustomClass(e.target.value)}
                  placeholder="Contoh: XI-F1 atau XII-Ekonomi-2"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base text-slate-900"
                />
              </div>
            </div>

            {/* Paste Box */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <ClipboardPaste className="h-4 w-4 text-sky-700" />
                  2. Tempel (Ctrl+V) Daftar Nama Murid dari Excel / Google Sheets
                </label>
                <span className="text-xs sm:text-sm text-slate-700">
                  Mendukung 1 kolom Nama maupun 2 kolom (No + Nama)
                </span>
              </div>
              <textarea
                rows={7}
                value={rawPaste}
                onChange={(e) => {
                  setRawPaste(e.target.value);
                  setRemovedIds(new Set());
                }}
                placeholder={`Contoh hasil copy-paste dari Excel:\nAulia Rahmawati\nMohamad Rizky Pakaya\nSiti Nurhaliza Daud\n\nAtau dengan nomor urut dari Excel:\n1\tAulia Rahmawati\n2\tMohamad Rizky Pakaya`}
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 font-sans focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
              />
            </div>

            {/* Live Parsed Preview */}
            {parsedRows.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-900">
                    Pratinjau Daftar Murid Terdeteksi ({parsedRows.length} Murid · Kelas {targetClass})
                  </h4>
                  <span className="text-xs sm:text-sm text-slate-700">
                    Username berurut otomatis &amp; password <span className="font-mono font-semibold">Murid123</span> dibuat otomatis
                  </span>
                </div>
                <div className="border border-slate-200 rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-xs sm:text-sm text-slate-700 font-bold sticky top-0 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 text-left w-12">No</th>
                        <th className="px-3 py-2.5 text-left">Nama Lengkap Murid</th>
                        <th className="px-3 py-2.5 text-left">Kelas</th>
                        <th className="px-3 py-2.5 text-left">Username</th>
                        <th className="px-3 py-2.5 text-right w-16">Hapus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedRows.map((row, idx) => (
                        <tr key={row.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2.5 font-mono text-slate-700">{idx + 1}</td>
                          <td className="px-3 py-2.5 font-semibold text-slate-900">{row.fullName}</td>
                          <td className="px-3 py-2.5 text-slate-800">{targetClass}</td>
                          <td className="px-3 py-2.5 font-mono text-slate-700">
                            {row.customUsername || 'Otomatis (muridXX)'}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => setRemovedIds(new Set([...removedIds, row.id]))}
                              className="text-slate-600 hover:text-red-700 p-1.5"
                              title="Hapus baris ini"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={handleResetAndClose}
                className="px-4 py-2.5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submitting || parsedRows.length === 0}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                {submitting
                  ? 'Menyimpan Daftar Murid...'
                  : `Simpan ${parsedRows.length} Murid ke Kelas ${targetClass}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
