import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Smartphone,
  Tablet,
  Wifi,
} from 'lucide-react';
import type { CheatLogEntry, LiveMonitorStudent } from '../types';

interface LiveMonitorBoardProps {
  students: LiveMonitorStudent[];
  cheatLogs: CheatLogEntry[];
  subjects: string[];
  classes: string[];
  filterSubject: string;
  filterClass: string;
  onFilterSubjectChange: (v: string) => void;
  onFilterClassChange: (v: string) => void;
  onRefreshMonitor?: () => void;
  isRefreshing?: boolean;
  lastSyncedAt?: string;
  onForceFinishAttempt?: (
    attemptId: string,
    mode: 'finish' | 'kick_cheat',
    studentName: string
  ) => Promise<void>;
  busyAttemptIds?: Record<string, boolean>;
}

function DeviceIcon({ deviceType }: { deviceType: string }) {
  if (deviceType.includes('HP') || deviceType.includes('Mobile')) {
    return <Smartphone className="h-3.5 w-3.5 text-slate-500" />;
  }
  if (deviceType.includes('Tablet')) {
    return <Tablet className="h-3.5 w-3.5 text-slate-500" />;
  }
  if (deviceType.includes('Papan')) {
    return <Monitor className="h-3.5 w-3.5 text-slate-500" />;
  }
  return <Laptop className="h-3.5 w-3.5 text-slate-500" />;
}

function formatTimer(sec: number): string {
  const m = Math.floor(Math.max(0, sec) / 60);
  const s = Math.max(0, sec) % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function LiveMonitorBoard({
  students,
  cheatLogs,
  subjects,
  classes,
  filterSubject,
  filterClass,
  onFilterSubjectChange,
  onFilterClassChange,
  onRefreshMonitor,
  isRefreshing = false,
  lastSyncedAt,
  onForceFinishAttempt,
  busyAttemptIds = {},
}: LiveMonitorBoardProps) {
  const [smartboardMode, setSmartboardMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'not_started' | 'in_progress' | 'completed'>('all');
  const [sortBy, setSortBy] = useState<
    'name_asc' | 'name_desc' | 'class' | 'progress_desc' | 'cheat_desc' | 'time_asc'
  >('name_asc');
  const [confirmAction, setConfirmAction] = useState<{
    attemptId: string;
    mode: 'finish' | 'kick_cheat';
    studentName: string;
  } | null>(null);

  const filteredSortedStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = students.filter((s) => {
      if (statusFilter === 'not_started' && s.status !== 'not_started') return false;
      if (statusFilter === 'in_progress' && s.status !== 'in_progress') return false;
      if (
        statusFilter === 'completed' &&
        s.status !== 'completed' &&
        s.status !== 'terminated_cheat'
      ) {
        return false;
      }
      if (q) {
        const hay = `${s.fullName} ${s.username} ${s.className} ${s.subject}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'name_desc') return b.fullName.localeCompare(a.fullName, 'id');
      if (sortBy === 'class') {
        const cmp = a.className.localeCompare(b.className, 'id');
        return cmp !== 0 ? cmp : a.fullName.localeCompare(b.fullName, 'id');
      }
      if (sortBy === 'progress_desc') {
        const pA = a.totalQuestions > 0 ? a.answeredCount / a.totalQuestions : 0;
        const pB = b.totalQuestions > 0 ? b.answeredCount / b.totalQuestions : 0;
        return pB - pA || a.fullName.localeCompare(b.fullName, 'id');
      }
      if (sortBy === 'cheat_desc') {
        return b.cheatCount - a.cheatCount || a.fullName.localeCompare(b.fullName, 'id');
      }
      if (sortBy === 'time_asc') {
        if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
        if (b.status === 'in_progress' && a.status !== 'in_progress') return 1;
        return a.remainingSeconds - b.remainingSeconds || a.fullName.localeCompare(b.fullName, 'id');
      }
      return a.fullName.localeCompare(b.fullName, 'id');
    });
  }, [students, searchQuery, statusFilter, sortBy]);

  const grouped = useMemo(() => {
    const notStarted = filteredSortedStudents.filter((s) => s.status === 'not_started');
    const inProgress = filteredSortedStudents.filter((s) => s.status === 'in_progress');
    const completed = filteredSortedStudents.filter(
      (s) => s.status === 'completed' || s.status === 'terminated_cheat'
    );
    return { notStarted, inProgress, completed };
  }, [filteredSortedStudents]);

  // Group cheat logs per student (Requirement #15)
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

    for (const log of cheatLogs) {
      if (q) {
        const hay = `${log.studentName} ${log.className} ${log.subject} ${log.detail}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const key = log.studentId || `${log.studentName}::${log.className}`;
      const cur = map.get(key) || {
        studentId: key,
        studentName: log.studentName,
        className: log.className,
        subjects: new Set<string>(),
        logs: [],
        latestAt: log.createdAt,
      };
      cur.subjects.add(log.subject);
      cur.logs.push(log);
      if (log.createdAt > cur.latestAt) cur.latestAt = log.createdAt;
      map.set(key, cur);
    }

    return Array.from(map.values())
      .map((grp) => ({
        ...grp,
        logs: [...grp.logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      }))
      .sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  }, [cheatLogs, searchQuery]);

  const renderConfirmModal = () => {
    if (!confirmAction || !onForceFinishAttempt) return null;
    const isKick = confirmAction.mode === 'kick_cheat';
    const isBusy = Boolean(busyAttemptIds[confirmAction.attemptId]);

    return (
      <div className="fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-xl">
          <div className="flex items-start gap-3">
            <div
              className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
                isKick ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
              }`}
            >
              {isKick ? <Ban className="h-5 w-5" /> : <Save className="h-5 w-5" />}
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">
                {isKick
                  ? `Keluarkan ${confirmAction.studentName} (Curang)?`
                  : `Selesaikan & Simpan Jawaban ${confirmAction.studentName}?`}
              </h3>
              <p className="text-xs text-slate-600 mt-1">
                {isKick
                  ? 'Siswa akan langsung dikeluarkan dari ujian karena terindikasi kecurangan, dicatat ke rekam jejak kecurangan, sertifikat dikunci, dan siswa hanya bisa mengikuti Remedial.'
                  : 'Jawaban yang sudah dikerjakan siswa hingga saat ini akan langsung disimpan sebagai selesai, hasil dan sertifikat diterbitkan ke siswa serta masuk ke Rekap Nilai.'}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setConfirmAction(null)}
              className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                const act = confirmAction;
                await onForceFinishAttempt(act.attemptId, act.mode, act.studentName);
                setConfirmAction(null);
              }}
              className={`px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                isKick ? 'bg-red-700 hover:bg-red-800' : 'bg-emerald-700 hover:bg-emerald-800'
              }`}
            >
              {isBusy
                ? 'Memproses...'
                : isKick
                  ? 'Ya, Keluarkan Siswa'
                  : 'Ya, Selesaikan & Simpan'}
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (smartboardMode) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950 text-white flex flex-col overflow-hidden">
        {renderConfirmModal()}
        {/* Papan Interaktif Digital Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-8 py-5 border-b border-slate-800 bg-slate-900">
          <div>
            <p className="text-xs font-semibold tracking-wide text-sky-400">
              PAPAN INTERAKTIF DIGITAL · SMAN 1 BATUDAA PANTAI
            </p>
            <h2 className="font-display text-2xl font-bold text-white">
              Monitoring Asesmen TKA Real-Time
            </h2>
          </div>

          <div className="flex items-center gap-6">
            <div className="flex items-center gap-6 text-sm">
              <div>
                <span className="text-slate-400">Belum: </span>
                <span className="font-mono text-xl font-bold text-slate-200 tabular-nums">
                  {grouped.notStarted.length}
                </span>
              </div>
              <div>
                <span className="text-amber-400">Sementara: </span>
                <span className="font-mono text-xl font-bold text-amber-300 tabular-nums">
                  {grouped.inProgress.length}
                </span>
              </div>
              <div>
                <span className="text-emerald-400">Selesai: </span>
                <span className="font-mono text-xl font-bold text-emerald-300 tabular-nums">
                  {grouped.completed.length}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSmartboardMode(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Minimize2 className="h-4 w-4" /> Keluar Mode Papan
            </button>
          </div>
        </div>

        {/* 3 Large Columns for Classroom Display */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-6 p-6 overflow-y-auto">
          {/* Column 1: Belum Mengerjakan */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-800">
              <h3 className="font-display text-lg font-bold text-slate-200">
                Belum Mengerjakan
              </h3>
              <span className="font-mono text-lg font-bold text-slate-400 tabular-nums">
                {grouped.notStarted.length}
              </span>
            </div>
            <div className="space-y-3 overflow-y-auto flex-1">
              {grouped.notStarted.map((s) => (
                <div
                  key={`${s.studentId}::${s.subject}::${s.className}`}
                  className="rounded-xl bg-slate-800/70 border border-slate-700/70 p-4 flex items-center justify-between"
                >
                  <div>
                    <p className="text-base font-semibold text-white">{s.fullName}</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {s.className} · {s.username}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-slate-400">
                    {s.isOnline ? 'Siap Masuk' : 'Offline'}
                  </span>
                </div>
              ))}
              {grouped.notStarted.length === 0 && (
                <p className="text-sm text-slate-500 py-8 text-center">
                  Semua murid sudah memulai atau menyelesaikan asesmen.
                </p>
              )}
            </div>
          </div>

          {/* Column 2: Sementara Mengerjakan */}
          <div className="bg-slate-900 border border-amber-500/30 rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-800">
              <h3 className="font-display text-lg font-bold text-amber-300">
                Sementara Mengerjakan
              </h3>
              <span className="font-mono text-lg font-bold text-amber-300 tabular-nums">
                {grouped.inProgress.length}
              </span>
            </div>
            <div className="space-y-3 overflow-y-auto flex-1">
              {grouped.inProgress.map((s) => {
                const pct =
                  s.totalQuestions > 0 ? Math.round((s.answeredCount / s.totalQuestions) * 100) : 0;
                return (
                  <div
                    key={`${s.studentId}::${s.subject}::${s.className}`}
                    className="rounded-xl bg-slate-800 border border-slate-700 p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-base font-bold text-white">{s.fullName}</p>
                        <p className="text-xs text-slate-300">
                          {s.className} · {s.subject} · {s.attemptLabel}
                        </p>
                      </div>
                      <span className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                        {formatTimer(s.remainingSeconds)}
                      </span>
                    </div>
                    <div className="w-full h-2.5 rounded-full bg-slate-700 overflow-hidden">
                      <div
                        className="h-full bg-amber-400 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-300">
                      <span>
                        Soal {s.currentQuestionIndex + 1}/{s.totalQuestions} · Terjawab {s.answeredCount}
                      </span>
                      <span
                        className={
                          s.cheatCount > 0 ? 'font-bold text-red-400' : 'text-slate-400'
                        }
                      >
                        {s.deviceType} · Keluar Tab {s.cheatCount}/3
                      </span>
                    </div>
                    {onForceFinishAttempt && s.attemptId && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              attemptId: s.attemptId!,
                              mode: 'finish',
                              studentName: s.fullName,
                            })
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-600 cursor-pointer"
                        >
                          <Save className="h-3 w-3" /> Selesaikan &amp; Simpan
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmAction({
                              attemptId: s.attemptId!,
                              mode: 'kick_cheat',
                              studentName: s.fullName,
                            })
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-red-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-red-600 cursor-pointer"
                        >
                          <Ban className="h-3 w-3" /> Keluarkan (Curang)
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {grouped.inProgress.length === 0 && (
                <p className="text-sm text-slate-500 py-8 text-center">
                  Belum ada murid yang sedang aktif mengerjakan.
                </p>
              )}
            </div>
          </div>

          {/* Column 3: Telah Menyelesaikan */}
          <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-800">
              <h3 className="font-display text-lg font-bold text-emerald-300">
                Telah Menyelesaikan
              </h3>
              <span className="font-mono text-lg font-bold text-emerald-300 tabular-nums">
                {grouped.completed.length}
              </span>
            </div>
            <div className="space-y-3 overflow-y-auto flex-1">
              {grouped.completed.map((s) => (
                <div
                  key={`${s.studentId}::${s.subject}::${s.className}`}
                  className="rounded-xl bg-slate-800 border border-slate-700 p-4 flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-base font-bold text-white">{s.fullName}</p>
                    <p className="text-xs text-slate-300 mt-0.5">
                      {s.className} · {s.attemptLabel} ·{' '}
                      {s.status === 'terminated_cheat' ? 'Dihentikan (Curang)' : 'Selesai'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`font-mono text-2xl font-bold tabular-nums ${
                        s.score >= 70 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {s.score.toFixed(0)}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {s.status === 'terminated_cheat'
                        ? 'Wajib Remedial'
                        : s.score >= 70
                          ? 'Tuntas'
                          : 'Selesai'}
                    </p>
                  </div>
                </div>
              ))}
              {grouped.completed.length === 0 && (
                <p className="text-sm text-slate-500 py-8 text-center">
                  Belum ada murid yang menyelesaikan tes.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {renderConfirmModal()}

      {/* Toolbar, Search, Filter & Sort */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative min-w-[200px] flex-1 max-w-xs">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama, username, kelas..."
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
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              <option value="all">Semua Status</option>
              <option value="not_started">Belum Mengerjakan</option>
              <option value="in_progress">Sementara Mengerjakan</option>
              <option value="completed">Telah Menyelesaikan</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              <option value="name_asc">Urut: Nama A–Z</option>
              <option value="name_desc">Urut: Nama Z–A</option>
              <option value="class">Urut: Kelas</option>
              <option value="progress_desc">Urut: Progres Tertinggi</option>
              <option value="cheat_desc">Urut: Keluar Tab Terbanyak</option>
              <option value="time_asc">Urut: Sisa Waktu Terdekat</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {(filterSubject || filterClass || statusFilter !== 'all' || searchQuery.trim()) && (
              <button
                type="button"
                onClick={() => {
                  onFilterSubjectChange('');
                  onFilterClassChange('');
                  setStatusFilter('all');
                  setSearchQuery('');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset Filter
              </button>
            )}
            {onRefreshMonitor && (
              <button
                type="button"
                onClick={onRefreshMonitor}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} /> Segarkan
              </button>
            )}
            <button
              type="button"
              onClick={() => setSmartboardMode(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Maximize2 className="h-4 w-4" /> Buka Papan Interaktif Digital
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
            <Wifi className="h-3.5 w-3.5" /> Sinkronisasi Otomatis Aktif (3 detik)
            {lastSyncedAt && (
              <span className="text-slate-500 font-normal ml-1">
                · Diperbarui {new Date(lastSyncedAt).toLocaleTimeString('id-ID')}
              </span>
            )}
          </span>
          <span>
            Menampilkan <strong className="font-mono text-slate-900">{filteredSortedStudents.length}</strong> dari{' '}
            <strong className="font-mono text-slate-900">{students.length}</strong> data murid
          </span>
        </div>
      </div>

      {/* 3 Grouped Student Columns + Summary Counts (Requirement #14 & #5) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Group 1: Belum Mengerjakan */}
        <div className="bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-700 text-xs font-semibold">
                <Clock className="h-4 w-4 text-slate-500" />
                <span>Belum Mengerjakan</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">Daftar murid yang belum masuk token soal</p>
            </div>
            <span className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {grouped.notStarted.length}
            </span>
          </div>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {grouped.notStarted.map((s) => (
              <div
                key={`grp-ns-${s.studentId}::${s.subject}::${s.className}`}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 truncate">{s.fullName}</p>
                  <p className="text-[11px] text-slate-500 font-mono">
                    {s.className} · {s.username}
                  </p>
                </div>
                <span
                  className={`text-[11px] font-semibold shrink-0 ${
                    s.isOnline ? 'text-sky-700' : 'text-slate-400'
                  }`}
                >
                  {s.isOnline ? 'Online' : 'Offline'}
                </span>
              </div>
            ))}
            {grouped.notStarted.length === 0 && (
              <p className="px-4 py-8 text-center text-xs text-slate-500">
                Tidak ada murid dalam kelompok Belum Mengerjakan.
              </p>
            )}
          </div>
        </div>

        {/* Group 2: Sementara Mengerjakan (with Force Finish & Kick Cheat Actions) */}
        <div className="bg-white border border-amber-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-4 border-b border-amber-200 bg-amber-50/60 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-amber-800 text-xs font-semibold">
                <Laptop className="h-4 w-4 text-amber-600" />
                <span>Sementara Mengerjakan</span>
              </div>
              <p className="text-[11px] text-amber-700 mt-0.5">Dapat langsung diselesaikan atau dikeluarkan jika curang</p>
            </div>
            <span className="font-mono text-2xl font-bold text-amber-700 tabular-nums">
              {grouped.inProgress.length}
            </span>
          </div>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {grouped.inProgress.map((s) => {
              const pct =
                s.totalQuestions > 0 ? Math.round((s.answeredCount / s.totalQuestions) * 100) : 0;
              return (
                <div
                  key={`grp-ip-${s.studentId}::${s.subject}::${s.className}`}
                  className="px-4 py-3 space-y-2 hover:bg-amber-50/30 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold text-slate-900 truncate">{s.fullName}</p>
                        <span
                          className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                            s.isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                          title={s.isOnline ? 'Perangkat aktif terhubung' : 'Jeda / sinyal terputus >20 dtk'}
                        />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {s.className} · {s.subject} ({s.answeredCount}/{s.totalQuestions}) ·{' '}
                        <span className={s.isOnline ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                          {s.isOnline ? 'Aktif' : 'Jeda/Offline'}
                        </span>
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono font-bold text-amber-700 tabular-nums">
                        {formatTimer(s.remainingSeconds)}
                      </p>
                      <p
                        className={`text-[10px] font-mono ${
                          s.cheatCount > 0 ? 'font-bold text-red-600' : 'text-slate-400'
                        }`}
                      >
                        Tab {s.cheatCount}/3
                      </p>
                    </div>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                    <div className="h-full bg-amber-500 transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  {onForceFinishAttempt && s.attemptId && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={Boolean(busyAttemptIds[s.attemptId])}
                        onClick={() =>
                          setConfirmAction({
                            attemptId: s.attemptId!,
                            mode: 'finish',
                            studentName: s.fullName,
                          })
                        }
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                      >
                        <Save className="h-3 w-3" /> Selesaikan &amp; Simpan
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyAttemptIds[s.attemptId])}
                        onClick={() =>
                          setConfirmAction({
                            attemptId: s.attemptId!,
                            mode: 'kick_cheat',
                            studentName: s.fullName,
                          })
                        }
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded border border-red-300 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100 cursor-pointer disabled:opacity-50"
                      >
                        <Ban className="h-3 w-3" /> Keluarkan (Curang)
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {grouped.inProgress.length === 0 && (
              <p className="px-4 py-8 text-center text-xs text-slate-500">
                Belum ada murid yang sedang aktif mengerjakan.
              </p>
            )}
          </div>
        </div>

        {/* Group 3: Telah Menyelesaikan */}
        <div className="bg-white border border-emerald-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-4 border-b border-emerald-200 bg-emerald-50/60 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-emerald-800 text-xs font-semibold">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>Telah Menyelesaikan</span>
              </div>
              <p className="text-[11px] text-emerald-700 mt-0.5">Nilai tersimpan otomatis ke rekap &amp; sertifikat</p>
            </div>
            <span className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
              {grouped.completed.length}
            </span>
          </div>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {grouped.completed.map((s) => (
              <div
                key={`grp-done-${s.studentId}::${s.subject}::${s.className}`}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 truncate">{s.fullName}</p>
                  <p className="text-[11px] text-slate-500 truncate">
                    {s.className} · {s.subject} ·{' '}
                    <span
                      className={
                        s.status === 'terminated_cheat' ? 'font-semibold text-red-700' : 'text-emerald-700'
                      }
                    >
                      {s.status === 'terminated_cheat' ? 'Curang (Remedial)' : 'Selesai'}
                    </span>
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p
                    className={`font-mono text-sm font-bold tabular-nums ${
                      s.status === 'terminated_cheat'
                        ? 'text-red-700'
                        : s.score >= 70
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {s.score.toFixed(1)}
                  </p>
                </div>
              </div>
            ))}
            {grouped.completed.length === 0 && (
              <p className="px-4 py-8 text-center text-xs text-slate-500">
                Belum ada murid yang menyelesaikan asesmen.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Live Student Status Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-slate-900">
            Status Pengerjaan Live Seluruh Perangkat
          </h3>
          <span className="text-xs text-slate-500">
            Menampilkan {filteredSortedStudents.length} peserta didik
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">Nama Murid</th>
                <th className="px-4 py-3 text-left">Kelas</th>
                <th className="px-4 py-3 text-left">Mapel &amp; Tahap</th>
                <th className="px-4 py-3 text-left">Status Pengerjaan</th>
                <th className="px-4 py-3 text-left">Progres Soal</th>
                <th className="px-4 py-3 text-left">Perangkat</th>
                <th className="px-4 py-3 text-right">Sisa Waktu</th>
                <th className="px-4 py-3 text-right">Keluar Tab</th>
                <th className="px-4 py-3 text-right">Skor</th>
                <th className="px-4 py-3 text-right">Aksi Guru</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSortedStudents.map((s) => (
                <tr key={`${s.studentId}::${s.subject}::${s.className}`} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{s.fullName}</p>
                    <p className="text-xs font-mono text-slate-500">
                      {s.username} {s.absentNumber ? `· Absen ${s.absentNumber}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{s.className}</td>
                  <td className="px-4 py-3 text-slate-700">
                    {s.subject}
                    {s.attemptLabel ? ` · ${s.attemptLabel}` : ''}
                  </td>
                  <td className="px-4 py-3">
                    {s.status === 'not_started' && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                        <Clock className="h-3.5 w-3.5" /> Belum Mengerjakan
                      </span>
                    )}
                    {s.status === 'in_progress' && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                        <Laptop className="h-3.5 w-3.5" /> Sementara Mengerjakan
                      </span>
                    )}
                    {s.status === 'completed' && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Selesai
                      </span>
                    )}
                    {s.status === 'terminated_cheat' && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
                        <AlertTriangle className="h-3.5 w-3.5" /> Terkunci (Curang)
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-700 tabular-nums">
                    {s.status === 'not_started'
                      ? `0 / ${s.totalQuestions}`
                      : `No. ${s.currentQuestionIndex + 1} (${s.answeredCount}/${s.totalQuestions} terjawab)`}
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <DeviceIcon deviceType={s.deviceType} />
                      {s.deviceType}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                    {s.status === 'in_progress' ? formatTimer(s.remainingSeconds) : '-'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                    <span className={s.cheatCount > 0 ? 'font-bold text-red-600' : 'text-slate-500'}>
                      {s.cheatCount}/3
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900">
                    {s.status === 'not_started' ? '-' : s.score.toFixed(1)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {s.status === 'in_progress' && onForceFinishAttempt && s.attemptId ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(busyAttemptIds[s.attemptId])}
                          onClick={() =>
                            setConfirmAction({
                              attemptId: s.attemptId!,
                              mode: 'finish',
                              studentName: s.fullName,
                            })
                          }
                          title="Selesaikan & Simpan Jawaban Sekarang"
                          className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                        >
                          <Save className="h-3 w-3" /> Selesaikan
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busyAttemptIds[s.attemptId])}
                          onClick={() =>
                            setConfirmAction({
                              attemptId: s.attemptId!,
                              mode: 'kick_cheat',
                              studentName: s.fullName,
                            })
                          }
                          title="Keluarkan Murid Karena Curang"
                          className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100 cursor-pointer whitespace-nowrap"
                        >
                          <Ban className="h-3 w-3" /> Keluarkan
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">-</span>
                    )}
                  </td>
                </tr>
              ))}
              {filteredSortedStudents.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-sm text-slate-500">
                    Belum ada murid terdaftar untuk filter yang dipilih.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Real-time Cheat Alert Log — GROUPED PER STUDENT (Requirement #15) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              Rekam Jejak Pelanggaran &amp; Kecurangan Per Murid
            </h3>
            <p className="text-xs text-slate-500">
              Catatan kejadian kecurangan dikelompokkan langsung berdasarkan nama masing-masing murid.
            </p>
          </div>
          <span className="text-xs text-slate-500">
            {studentCheatGroups.length} murid · {cheatLogs.length} kejadian
          </span>
        </div>
        <div className="p-4 space-y-3 max-h-[420px] overflow-y-auto">
          {studentCheatGroups.map((grp) => (
            <div
              key={grp.studentId}
              className="rounded-xl border border-red-200/80 bg-red-50/30 overflow-hidden"
            >
              <div className="px-4 py-3 bg-red-50 border-b border-red-200/70 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
                  <div>
                    <p className="text-sm font-bold text-slate-900">{grp.studentName}</p>
                    <p className="text-xs text-slate-600">
                      Kelas {grp.className} · {Array.from(grp.subjects).join(', ')}
                    </p>
                  </div>
                </div>
                <span className="rounded-md bg-red-700 px-2.5 py-1 text-xs font-mono font-bold text-white">
                  {grp.logs.length} Pelanggaran
                </span>
              </div>
              <div className="divide-y divide-red-100 bg-white">
                {grp.logs.map((log) => (
                  <div
                    key={log.id}
                    className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-mono text-[11px] font-bold text-red-700 mr-2">
                        [{log.eventType}]
                      </span>
                      <span className="text-slate-800">{log.detail}</span>
                    </div>
                    <div className="text-slate-500 font-mono tabular-nums">
                      {log.subject} · Soal #{log.questionNumber} · {log.deviceType} ·{' '}
                      {new Date(log.createdAt).toLocaleTimeString('id-ID')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {studentCheatGroups.length === 0 && (
            <p className="px-5 py-8 text-center text-xs text-slate-500">
              Belum ada aktivitas mencurigakan atau perpindahan tab yang tercatat per murid.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
