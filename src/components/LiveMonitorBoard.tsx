import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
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
}: LiveMonitorBoardProps) {
  const [smartboardMode, setSmartboardMode] = useState(false);

  const grouped = useMemo(() => {
    const notStarted = students.filter((s) => s.status === 'not_started');
    const inProgress = students.filter((s) => s.status === 'in_progress');
    const completed = students.filter(
      (s) => s.status === 'completed' || s.status === 'terminated_cheat'
    );
    return { notStarted, inProgress, completed };
  }, [students]);

  if (smartboardMode) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950 text-white flex flex-col overflow-hidden">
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
              className="inline-flex items-center gap-2 rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 whitespace-nowrap shrink-0"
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
                      {s.status === 'terminated_cheat' ? 'Terkunci (3x Keluar Tab)' : 'Selesai'}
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
                      {s.score >= 70 ? 'Tuntas' : 'Perlu Remedial'}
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
      {/* Toolbar & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4">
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

          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 px-2">
            <Wifi className="h-3.5 w-3.5" /> Sinkronisasi Real-Time Aktif
          </span>
        </div>

        <button
          type="button"
          onClick={() => setSmartboardMode(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Maximize2 className="h-4 w-4" /> Buka Papan Interaktif Digital
        </button>
      </div>

      {/* 3 Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-slate-600 text-xs font-medium">
            <span>Belum Mengerjakan</span>
            <Clock className="h-4 w-4 text-slate-400" />
          </div>
          <p className="font-mono text-3xl font-bold text-slate-900 mt-2 tabular-nums">
            {grouped.notStarted.length}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-amber-700 text-xs font-medium">
            <span>Sementara Mengerjakan</span>
            <Laptop className="h-4 w-4 text-amber-600" />
          </div>
          <p className="font-mono text-3xl font-bold text-amber-700 mt-2 tabular-nums">
            {grouped.inProgress.length}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-emerald-700 text-xs font-medium">
            <span>Telah Menyelesaikan</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="font-mono text-3xl font-bold text-emerald-700 mt-2 tabular-nums">
            {grouped.completed.length}
          </p>
        </div>
      </div>

      {/* Live Student Status Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-slate-900">
            Status Pengerjaan Live Seluruh Perangkat
          </h3>
          <span className="text-xs text-slate-500">
            Menampilkan {students.length} peserta didik
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">Nama Murid</th>
                <th className="px-4 py-3 text-left">Kelas</th>
                <th className="px-4 py-3 text-left">Mapel & Tahap</th>
                <th className="px-4 py-3 text-left">Status Pengerjaan</th>
                <th className="px-4 py-3 text-left">Progres Soal</th>
                <th className="px-4 py-3 text-left">Perangkat</th>
                <th className="px-4 py-3 text-right">Sisa Waktu</th>
                <th className="px-4 py-3 text-right">Keluar Tab</th>
                <th className="px-4 py-3 text-right">Skor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {students.map((s) => (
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
                        <AlertTriangle className="h-3.5 w-3.5" /> Terkunci (3x Keluar)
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
                </tr>
              ))}
              {students.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                    Belum ada murid terdaftar untuk filter yang dipilih.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Real-time Cheat Alert Log */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-base font-bold text-slate-900">
            Rekam Jejak Pelanggaran & Kecurangan Langsung
          </h3>
          <span className="text-xs text-slate-500">{cheatLogs.length} kejadian tercatat</span>
        </div>
        <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
          {cheatLogs.map((log) => (
            <div key={log.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
                <div>
                  <span className="font-semibold text-slate-900">{log.studentName}</span>
                  <span className="text-slate-500"> ({log.className} · {log.subject})</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="font-medium text-red-700">{log.detail}</span>
                </div>
              </div>
              <div className="text-slate-500 font-mono tabular-nums">
                Soal #{log.questionNumber} · {log.deviceType} ·{' '}
                {new Date(log.createdAt).toLocaleTimeString('id-ID')}
              </div>
            </div>
          ))}
          {cheatLogs.length === 0 && (
            <p className="px-5 py-8 text-center text-xs text-slate-500">
              Belum ada aktivitas mencurigakan atau perpindahan tab yang tercatat.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
