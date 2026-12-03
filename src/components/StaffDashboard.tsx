import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Copy,
  Edit3,
  FileUp,
  KeyRound,
  LogOut,
  MonitorCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
} from 'lucide-react';
import type {
  CheatLogEntry,
  ExamAttempt,
  LiveMonitorStudent,
  Question,
  QuestionAnalysisItem,
  SubjectToken,
  SyncDiagnosticIssue,
  UserAccount,
} from '../types';
import { DEFAULT_CLASSES, DEFAULT_SUBJECTS, QUESTION_TYPE_LABELS } from '../types';
import { apiFetch, useRealtimeWebSocket } from '../utils/api';
import type { RekapSummaryRow } from '../utils/exportPdfAndSheet';
import type { ImportedQuestionDraft } from '../utils/wordImporter';
import { LiveMonitorBoard } from './LiveMonitorBoard';
import { QuestionEditorModal } from './QuestionEditorModal';
import { RekapAndAnalysisView } from './RekapAndAnalysisView';
import { RichQuestionRenderer } from './RichQuestionRenderer';
import { WordImportModal } from './WordImportModal';

interface StaffDashboardProps {
  token: string;
  currentUser: UserAccount;
  onLogout: () => void;
  onUserUpdated: (u: UserAccount) => void;
}

type StaffTab =
  | 'teachers'
  | 'students'
  | 'tokens'
  | 'questions'
  | 'monitor'
  | 'rekap'
  | 'diagnostics';

export function StaffDashboard({
  token,
  currentUser,
  onLogout,
  onUserUpdated,
}: StaffDashboardProps) {
  const isAdmin = currentUser.role === 'admin';
  const [activeTab, setActiveTab] = useState<StaffTab>(isAdmin ? 'teachers' : 'questions');

  const [users, setUsers] = useState<UserAccount[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [tokens, setTokens] = useState<SubjectToken[]>([]);
  const [monitorStudents, setMonitorStudents] = useState<LiveMonitorStudent[]>([]);
  const [cheatLogs, setCheatLogs] = useState<CheatLogEntry[]>([]);
  const [rekapData, setRekapData] = useState<{
    summaries: RekapSummaryRow[];
    attempts: ExamAttempt[];
    questionAnalysis: QuestionAnalysisItem[];
    questions: Question[];
    cheatLogs: CheatLogEntry[];
  }>({
    summaries: [],
    attempts: [],
    questionAnalysis: [],
    questions: [],
    cheatLogs: [],
  });
  const [diagnostics, setDiagnostics] = useState<{
    healthy: boolean;
    issues: SyncDiagnosticIssue[];
  }>({ healthy: true, issues: [] });

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [filterSubject, setFilterSubject] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [filterTeacherId, setFilterTeacherId] = useState('');

  // Teacher / Student Form Modal State
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [userModalRole, setUserModalRole] = useState<'teacher' | 'student'>('student');
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [formFullName, setFormFullName] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formSubjects, setFormSubjects] = useState<string[]>([]);
  const [formClasses, setFormClasses] = useState<string[]>([]);
  const [customSubjectInput, setCustomSubjectInput] = useState('');
  const [customClassInput, setCustomClassInput] = useState('');
  const [formSubmitting, setFormSubmitting] = useState(false);

  // Token Form State
  const [tokenSubject, setTokenSubject] = useState(currentUser.subjects[0] || DEFAULT_SUBJECTS[0]);
  const [tokenClass, setTokenClass] = useState(currentUser.classes[0] || DEFAULT_CLASSES[0]);

  // Question Modals
  const [qModalOpen, setQModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [wordModalOpen, setWordModalOpen] = useState(false);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  }, []);

  const loadAllData = useCallback(async () => {
    try {
      const [meRes, usersRes, qRes, tokRes, monRes, rekRes, diagRes] = await Promise.all([
        apiFetch<{ user: UserAccount }>('/api/auth/me', token),
        apiFetch<{ users: UserAccount[] }>('/api/users', token),
        apiFetch<{ questions: Question[] }>('/api/questions', token),
        apiFetch<{ tokens: SubjectToken[] }>('/api/tokens', token),
        apiFetch<{ students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] }>('/api/monitor', token),
        apiFetch<{
          summaries: RekapSummaryRow[];
          attempts: ExamAttempt[];
          questionAnalysis: QuestionAnalysisItem[];
          questions: Question[];
          cheatLogs: CheatLogEntry[];
        }>('/api/rekap', token),
        apiFetch<{ healthy: boolean; issues: SyncDiagnosticIssue[] }>('/api/diagnostics', token),
      ]);

      onUserUpdated(meRes.user);
      setUsers(usersRes.users);
      setQuestions(qRes.questions);
      setTokens(tokRes.tokens);
      setMonitorStudents(monRes.students);
      setCheatLogs(monRes.cheatLogs);
      setRekapData(rekRes);
      setDiagnostics(diagRes);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal memuat data.');
    }
  }, [token, onUserUpdated, showToast]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Real-time WebSocket listener for Monitor, Cheat Alerts, and Admin>Guru>Siswa Sync
  useRealtimeWebSocket(token, (ev) => {
    if (ev.type === 'monitor:update' || ev.type === 'sync:updated') {
      loadAllData();
    } else if (ev.type === 'cheat:alert' && ev.log) {
      const log = ev.log as unknown as CheatLogEntry;
      showToast(
        'err',
        `Peringatan Kecurangan: ${log.studentName} (${log.className}) — ${log.detail}`
      );
      loadAllData();
    }
  });

  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher'), [users]);
  const students = useMemo(() => users.filter((u) => u.role === 'student'), [users]);

  const availableSubjects = useMemo(() => {
    if (!isAdmin) return currentUser.subjects;
    const set = new Set(DEFAULT_SUBJECTS);
    teachers.forEach((t) => t.subjects.forEach((s) => set.add(s)));
    questions.forEach((q) => set.add(q.subject));
    return Array.from(set);
  }, [isAdmin, currentUser.subjects, teachers, questions]);

  const availableClasses = useMemo(() => {
    if (!isAdmin) return currentUser.classes;
    const set = new Set(DEFAULT_CLASSES);
    teachers.forEach((t) => t.classes.forEach((c) => set.add(c)));
    students.forEach((s) => s.classes.forEach((c) => set.add(c)));
    return Array.from(set);
  }, [isAdmin, currentUser.classes, teachers, students]);

  useEffect(() => {
    if (!isAdmin && currentUser.subjects.length > 0 && !currentUser.subjects.includes(tokenSubject)) {
      setTokenSubject(currentUser.subjects[0]);
    }
    if (!isAdmin && currentUser.classes.length > 0 && !currentUser.classes.includes(tokenClass)) {
      setTokenClass(currentUser.classes[0]);
    }
  }, [isAdmin, currentUser.subjects, currentUser.classes, tokenSubject, tokenClass]);

  const filteredQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (filterTeacherId && q.teacherId !== filterTeacherId) return false;
      if (filterSubject && q.subject !== filterSubject) return false;
      if (filterClass && q.className !== filterClass) return false;
      return true;
    });
  }, [questions, filterTeacherId, filterSubject, filterClass]);

  const filteredMonitorStudents = useMemo(() => {
    return monitorStudents.filter((s) => {
      if (filterSubject && s.subject !== filterSubject) return false;
      if (filterClass && s.className !== filterClass) return false;
      return true;
    });
  }, [monitorStudents, filterSubject, filterClass]);

  const filteredSummaries = useMemo(() => {
    return rekapData.summaries.filter((s) => {
      if (filterSubject && s.subject !== filterSubject) return false;
      if (filterClass && s.className !== filterClass) return false;
      return true;
    });
  }, [rekapData.summaries, filterSubject, filterClass]);

  const openNewUserModal = async (role: 'teacher' | 'student') => {
    setEditingUser(null);
    setUserModalRole(role);
    setFormFullName('');
    setFormSubjects(role === 'teacher' ? ['Ekonomi'] : []);
    setFormClasses(
      role === 'teacher'
        ? ['XI-IPS-1']
        : [currentUser.classes[0] || DEFAULT_CLASSES[3] || 'XI-IPS-1']
    );
    if (role === 'student') {
      try {
        const res = await apiFetch<{ username: string }>('/api/users/generate-username', token);
        setFormUsername(res.username);
      } catch {
        setFormUsername('');
      }
    } else {
      setFormUsername('');
    }
    setUserModalOpen(true);
  };

  const openEditUserModal = (u: UserAccount) => {
    setEditingUser(u);
    setUserModalRole(u.role === 'teacher' ? 'teacher' : 'student');
    setFormFullName(u.fullName);
    setFormUsername(u.username);
    setFormSubjects(u.subjects);
    setFormClasses(u.classes);
    setUserModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormSubmitting(true);
    try {
      if (editingUser) {
        await apiFetch(`/api/users/${editingUser.id}`, token, {
          method: 'PUT',
          body: JSON.stringify({
            fullName: formFullName,
            username: formUsername,
            subjects: userModalRole === 'teacher' ? formSubjects : [],
            classes: formClasses,
          }),
        });
        showToast('ok', `Data ${userModalRole === 'teacher' ? 'Guru' : 'Murid'} berhasil diperbarui.`);
      } else {
        await apiFetch('/api/users', token, {
          method: 'POST',
          body: JSON.stringify({
            role: userModalRole,
            fullName: formFullName,
            username: formUsername,
            subjects: userModalRole === 'teacher' ? formSubjects : [],
            classes: formClasses,
            isActive: true,
          }),
        });
        showToast(
          'ok',
          `${userModalRole === 'teacher' ? 'Guru' : 'Murid'} berhasil ditambahkan dengan password default ${
            userModalRole === 'teacher' ? 'Guru123' : 'Murid123'
          }.`
        );
      }
      setUserModalOpen(false);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menyimpan pengguna.');
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleToggleActive = async (u: UserAccount) => {
    try {
      await apiFetch(`/api/users/${u.id}`, token, {
        method: 'PUT',
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      showToast('ok', `Akun ${u.fullName} sekarang ${!u.isActive ? 'Aktif' : 'Nonaktif'}.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal mengubah status.');
    }
  };

  const handleResetPassword = async (u: UserAccount) => {
    try {
      const res = await apiFetch<{ defaultPassword: string }>(`/api/users/${u.id}/reset-password`, token, {
        method: 'POST',
      });
      showToast('ok', `Password ${u.fullName} direset ke: ${res.defaultPassword}`);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal mereset password.');
    }
  };

  const handleDeleteUser = async (u: UserAccount) => {
    try {
      await apiFetch(`/api/users/${u.id}`, token, { method: 'DELETE' });
      showToast('ok', `${u.fullName} telah dihapus.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus.');
    }
  };

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ token: SubjectToken }>('/api/tokens', token, {
        method: 'POST',
        body: JSON.stringify({ subject: tokenSubject, className: tokenClass }),
      });
      showToast('ok', `Token otomatis ${res.token.token} siap untuk ${tokenSubject} (${tokenClass}).`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal membuat token.');
    }
  };

  const handleSaveQuestion = async (payload: Partial<Question>) => {
    if (payload.id) {
      await apiFetch(`/api/questions/${payload.id}`, token, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      showToast('ok', 'Soal berhasil diperbarui dan disinkronkan.');
    } else {
      await apiFetch('/api/questions', token, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast('ok', 'Soal baru berhasil disimpan ke Bank Soal.');
    }
    await loadAllData();
  };

  const handleBulkWordImport = async (drafts: ImportedQuestionDraft[]) => {
    const res = await apiFetch<{ count: number }>('/api/questions/bulk', token, {
      method: 'POST',
      body: JSON.stringify({ questions: drafts }),
    });
    showToast('ok', `${res.count} soal dari dokumen Word berhasil diimpor secara utuh!`);
    await loadAllData();
  };

  const handleDeleteQuestion = async (id: string) => {
    try {
      await apiFetch(`/api/questions/${id}`, token, { method: 'DELETE' });
      showToast('ok', 'Soal berhasil dihapus.');
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus soal.');
    }
  };

  const navItems: Array<{ id: StaffTab; label: string; icon: React.ReactNode }> = [
    ...(isAdmin ? [{ id: 'teachers' as const, label: 'Data Guru', icon: <Users className="h-4 w-4" /> }] : []),
    { id: 'students', label: 'Data Murid', icon: <UserPlus className="h-4 w-4" /> },
    { id: 'tokens', label: 'Token Mapel', icon: <KeyRound className="h-4 w-4" /> },
    { id: 'questions', label: isAdmin ? 'Data Soal Guru' : 'Bank Soal', icon: <BookOpen className="h-4 w-4" /> },
    { id: 'monitor', label: 'Monitoring Live', icon: <MonitorCheck className="h-4 w-4" /> },
    { id: 'rekap', label: 'Rekap & Analisis', icon: <Sparkles className="h-4 w-4" /> },
    ...(isAdmin
      ? [{ id: 'diagnostics' as const, label: `Sinkronisasi (${diagnostics.issues.length})`, icon: <ShieldAlert className="h-4 w-4" /> }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar Contract */}
      <header className="bg-white border-b border-slate-200 px-6 py-3.5 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            SMAN 1 Batudaa Pantai
          </span>

          <nav className="hidden lg:flex items-center gap-5 text-sm font-medium text-slate-600 overflow-x-auto">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer ${
                  activeTab === item.id
                    ? 'border-slate-900 text-slate-900 font-semibold'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden sm:block text-right">
              <p className="text-xs font-semibold text-slate-900 truncate max-w-[180px]">
                {currentUser.fullName}
              </p>
              <p className="text-[11px] text-slate-500">
                {isAdmin ? 'Admin / Pengembang' : `Guru · ${currentUser.subjects.join(', ')}`}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" /> Keluar
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Nav Strip */}
      <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${
              activeTab === item.id
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="max-w-7xl mx-auto w-full px-6 pt-4">
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between ${
              toast.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="text-xs underline ml-4">
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* Teacher Scope Info Banner */}
      {!isAdmin && (
        <div className="max-w-7xl mx-auto w-full px-6 pt-5">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-slate-900">Ruang Lingkup Tugas (Sinkron Admin):</span>
              <span>Mapel: <strong className="text-slate-900">{currentUser.subjects.join(', ') || 'Belum ditentukan'}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Kelas: <strong className="text-slate-900">{currentUser.classes.join(', ') || 'Belum ditentukan'}</strong></span>
            </div>
            <button
              type="button"
              onClick={loadAllData}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 hover:underline"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Segarkan Data
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl mx-auto w-full p-6 space-y-6">
        {/* 1. DATA GURU (ADMIN ONLY) */}
        {activeTab === 'teachers' && isAdmin && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Manajemen Data Guru</h1>
                <p className="text-sm text-slate-500">
                  Tetapkan lebih dari 1 mata pelajaran dan lebih dari 1 kelas per guru, aktif/nonaktif akun, atau reset password ke Guru123.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openNewUserModal('teacher')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" /> Tambah Guru
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 text-left">Nama Lengkap</th>
                      <th className="px-4 py-3 text-left">Username</th>
                      <th className="px-4 py-3 text-left">Mata Pelajaran Diampu</th>
                      <th className="px-4 py-3 text-left">Kelas Diampu</th>
                      <th className="px-4 py-3 text-left">Status</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {teachers.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-semibold text-slate-900">{t.fullName}</td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700">{t.username}</td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          {t.subjects.join(' · ') || '-'}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          {t.classes.join(' · ') || '-'}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(t)}
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                              t.isActive ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {t.isActive ? (
                              <>
                                <UserCheck className="h-3.5 w-3.5" /> Aktif
                              </>
                            ) : (
                              <>
                                <UserX className="h-3.5 w-3.5" /> Nonaktif
                              </>
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditUserModal(t)}
                              className="px-2.5 py-1 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResetPassword(t)}
                              title="Reset Password ke Guru123"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <RotateCcw className="h-3 w-3" /> Guru123
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(t)}
                              className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                              title="Hapus Guru"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {teachers.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                          Belum ada data guru terdaftar.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {/* 2. DATA MURID (ADMIN & GURU) */}
        {activeTab === 'students' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Data Murid & Username Acak</h1>
                <p className="text-sm text-slate-500">
                  Tambahkan murid dengan username acak otomatis, aktif/nonaktifkan akun, atau reset password ke Murid123.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openNewUserModal('student')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" /> Tambah Murid
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 text-left">Nama Lengkap</th>
                      <th className="px-4 py-3 text-left">Kelas</th>
                      <th className="px-4 py-3 text-left">Username Murid</th>
                      <th className="px-4 py-3 text-left">Password Default</th>
                      <th className="px-4 py-3 text-left">Status</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {students.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-semibold text-slate-900">{s.fullName}</td>
                        <td className="px-4 py-3 text-slate-700">{s.classes.join(', ') || '-'}</td>
                        <td className="px-4 py-3">
                          <div className="inline-flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900">{s.username}</span>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(s.username);
                                showToast('ok', `Username ${s.username} disalin.`);
                              }}
                              className="text-slate-400 hover:text-slate-700"
                              title="Salin Username"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-500">Murid123</td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(s)}
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                              s.isActive ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {s.isActive ? (
                              <>
                                <UserCheck className="h-3.5 w-3.5" /> Aktif
                              </>
                            ) : (
                              <>
                                <UserX className="h-3.5 w-3.5" /> Nonaktif
                              </>
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditUserModal(s)}
                              className="px-2.5 py-1 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResetPassword(s)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <RotateCcw className="h-3 w-3" /> Murid123
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(s)}
                              className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {students.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                          Belum ada data murid. Klik Tambah Murid untuk membuat username acak otomatis.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {/* 3. DATA TOKEN OTOMATIS */}
        {activeTab === 'tokens' && (
          <section className="space-y-6">
            <div>
              <h1 className="font-display text-2xl font-bold text-slate-900">Token Akses Mata Pelajaran</h1>
              <p className="text-sm text-slate-500">
                Token otomatis memastikan siswa hanya bisa mengerjakan soal sesuai kelas dan mata pelajaran yang diampu.
              </p>
            </div>

            <form
              onSubmit={handleGenerateToken}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-end gap-4"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mata Pelajaran</label>
                <select
                  value={tokenSubject}
                  onChange={(e) => setTokenSubject(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {availableSubjects.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
                <select
                  value={tokenClass}
                  onChange={(e) => setTokenClass(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {availableClasses.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <KeyRound className="h-4 w-4" /> Buat / Perbarui Token Otomatis
              </button>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {tokens.map((tk) => (
                <div key={tk.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs text-slate-500">
                        {tk.subject} · {tk.className}
                      </p>
                      <p className="font-mono text-3xl font-bold tracking-wider text-slate-900 mt-1">
                        {tk.token}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(tk.token);
                        showToast('ok', `Token ${tk.token} disalin.`);
                      }}
                      className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                      title="Salin Token"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-xs border-t border-slate-100 pt-3">
                    <span className="text-slate-600">
                      Bank Soal: <strong className="font-mono">{tk.questionCount ?? 0}</strong> butir
                    </span>
                    <span className={tk.isActive ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
                      {tk.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/tokens/${tk.id}/toggle`, token, { method: 'PUT' });
                        loadAllData();
                      }}
                      className="flex-1 rounded-lg border border-slate-300 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {tk.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/tokens/${tk.id}/regenerate`, token, { method: 'POST' });
                        loadAllData();
                      }}
                      className="flex-1 rounded-lg border border-slate-300 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Acak Ulang
                    </button>
                  </div>
                </div>
              ))}
              {tokens.length === 0 && (
                <div className="col-span-full bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
                  Belum ada token dibuat. Pilih mata pelajaran dan kelas di atas untuk membuat token otomatis.
                </div>
              )}
            </div>
          </section>
        )}

        {/* 4. BANK SOAL (ADMIN & GURU) */}
        {activeTab === 'questions' && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  {isAdmin ? 'Data Soal Seluruh Guru' : 'Bank Soal Mata Pelajaran'}
                </h1>
                <p className="text-sm text-slate-500">
                  Soal tertata rapi kiri-kanan dengan gambar, grafik, tabel, dan rumus matematika — sinkron persis dengan layar ujian siswa.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setWordModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <FileUp className="h-4 w-4 text-sky-700" /> Impor Word (.docx)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingQuestion(null);
                    setQModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" /> Tambah Soal Manual
                </button>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
              {isAdmin && (
                <select
                  value={filterTeacherId}
                  onChange={(e) => setFilterTeacherId(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Semua Guru</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Semua Mata Pelajaran</option>
                {availableSubjects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                value={filterClass}
                onChange={(e) => setFilterClass(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Semua Kelas</option>
                {availableClasses.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-500 ml-auto">
                Total: <strong className="font-mono text-slate-900">{filteredQuestions.length}</strong> soal
              </span>
            </div>

            {/* Question List */}
            <div className="space-y-4">
              {filteredQuestions.map((q, idx) => (
                <article key={q.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      <span className="font-mono font-bold text-slate-900">Soal #{idx + 1}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-sky-800">{QUESTION_TYPE_LABELS[q.type]}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {q.subject} / {q.className}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{q.durationSeconds} dtk</span>
                      {q.source === 'word' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500">Impor Word</span>
                        </>
                      )}
                      {isAdmin && q.teacherName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Oleh: {q.teacherName}</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingQuestion(q);
                          setQModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteQuestion(q.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Hapus
                      </button>
                    </div>
                  </div>

                  <RichQuestionRenderer
                    html={q.promptHtml}
                    chartConfig={q.chartConfig}
                    className="text-sm"
                  />

                  {(q.type === 'PG' || q.type === 'PGK') && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-2">
                      {q.options.map((o) => {
                        const isKey = q.correctKeys.includes(o.id);
                        return (
                          <div
                            key={o.id}
                            className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                              isKey
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-950 font-medium'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span className="font-mono font-bold">{o.id}.</span>
                            <RichQuestionRenderer html={o.textHtml} className="text-xs" />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {q.type === 'BS' && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden text-xs">
                      {q.bsStatements.map((s, si) => (
                        <div
                          key={s.id}
                          className="px-3 py-2 border-b last:border-b-0 border-slate-100 flex items-center justify-between gap-2"
                        >
                          <span>
                            P{si + 1}. {s.textHtml}
                          </span>
                          <span className="font-semibold text-emerald-700">
                            Kunci: {s.correct ? 'Benar' : 'Salah'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {q.type === 'MENJODOHKAN' && (
                    <div className="rounded-lg border border-slate-200 p-3 text-xs space-y-1.5 bg-slate-50">
                      {q.matchingStatements.map((ms, mi) => {
                        const opt = q.options.find((o) => o.id === ms.correctOptionId);
                        return (
                          <div key={ms.id} className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium">
                              P{mi + 1}. {ms.textHtml}
                            </span>
                            <span className="text-sky-800 font-semibold">
                              → {opt ? opt.textHtml : ms.correctOptionId}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {q.type === 'ISIAN' && (
                    <p className="text-xs text-slate-600">
                      Kunci Isian Singkat:{' '}
                      <span className="font-mono font-semibold text-slate-900">{q.shortAnswerKey}</span>
                    </p>
                  )}

                  {q.type === 'URAIAN' && (
                    <p className="text-xs text-slate-600">
                      Kata Kunci Rubrik:{' '}
                      <span className="font-mono text-slate-900">{q.essayKeywords || '(Penilaian manual guru)'}</span>
                    </p>
                  )}
                </article>
              ))}

              {filteredQuestions.length === 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
                  <p className="text-sm font-medium text-slate-700">
                    Belum ada soal untuk filter ini.
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Tambahkan soal manual atau impor langsung dari dokumen Word (.docx).
                  </p>
                </div>
              )}
            </div>
          </section>
        )}

        {/* 5. MONITORING LIVE & PAPAN INTERAKTIF DIGITAL */}
        {activeTab === 'monitor' && (
          <LiveMonitorBoard
            students={filteredMonitorStudents}
            cheatLogs={cheatLogs}
            subjects={availableSubjects}
            classes={availableClasses}
            filterSubject={filterSubject}
            filterClass={filterClass}
            onFilterSubjectChange={setFilterSubject}
            onFilterClassChange={setFilterClass}
          />
        )}

        {/* 6. REKAP NILAI, ANALISIS SOAL, KECURANGAN & CANVA SHEET */}
        {activeTab === 'rekap' && (
          <RekapAndAnalysisView
            token={token}
            summaries={filteredSummaries}
            attempts={rekapData.attempts}
            questionAnalysis={rekapData.questionAnalysis}
            questions={rekapData.questions}
            teachers={teachers}
            students={students}
            tokens={tokens}
            cheatLogs={rekapData.cheatLogs}
            subjects={availableSubjects}
            classes={availableClasses}
            filterSubject={filterSubject}
            filterClass={filterClass}
            onFilterSubjectChange={setFilterSubject}
            onFilterClassChange={setFilterClass}
            onRefresh={loadAllData}
          />
        )}

        {/* 7. DIAGNOSTIK SINKRONISASI ADMIN > GURU > SISWA */}
        {activeTab === 'diagnostics' && isAdmin && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Pemeriksaan Sinkronisasi (Admin &gt; Guru &gt; Siswa)
                </h1>
                <p className="text-sm text-slate-500">
                  Memastikan mata pelajaran, kelas, token, bank soal, dan akun siswa terhubung tanpa celah.
                </p>
              </div>
              <button
                type="button"
                onClick={loadAllData}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-4 w-4" /> Periksa Ulang
              </button>
            </div>

            {diagnostics.healthy && diagnostics.issues.length === 0 ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-6 flex items-center gap-4">
                <CheckCircle2 className="h-8 w-8 text-emerald-600 shrink-0" />
                <div>
                  <h3 className="font-display text-base font-bold text-emerald-950">
                    Seluruh Portal Admin &gt; Guru &gt; Siswa Tersinkronisasi Sempurna
                  </h3>
                  <p className="text-sm text-emerald-800 mt-0.5">
                    Semua guru memiliki mapel &amp; kelas, token aktif memiliki soal di Bank Soal, dan seluruh murid siap mengikuti asesmen TKA.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {diagnostics.issues.map((issue) => (
                  <div
                    key={issue.id}
                    className={`rounded-xl border p-4 flex items-start gap-3 ${
                      issue.severity === 'error'
                        ? 'border-red-200 bg-red-50 text-red-950'
                        : 'border-amber-200 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
                    <div className="text-sm">
                      <p className="font-bold">{issue.area}</p>
                      <p className="mt-0.5">{issue.message}</p>
                      {issue.fixAction && (
                        <p className="text-xs opacity-80 mt-1">Tindakan: {issue.fixAction}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* ADD / EDIT USER MODAL */}
      {userModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <h3 className="font-display text-lg font-bold text-slate-900">
              {editingUser
                ? `Edit Data ${userModalRole === 'teacher' ? 'Guru' : 'Murid'}`
                : `Tambah ${userModalRole === 'teacher' ? 'Guru' : 'Murid'} Baru`}
            </h3>

            <form onSubmit={handleSaveUser} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap</label>
                <input
                  type="text"
                  required
                  value={formFullName}
                  onChange={(e) => setFormFullName(e.target.value)}
                  placeholder="Nama lengkap beserta gelar / nama siswa"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Username {userModalRole === 'student' && '(Otomatis Acak / Bisa Diubah)'}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                    placeholder={userModalRole === 'teacher' ? 'cth: guru_ekonomi' : 'cth: SBP-4821'}
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                  {userModalRole === 'student' && (
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await apiFetch<{ username: string }>(
                          '/api/users/generate-username',
                          token
                        );
                        setFormUsername(res.username);
                      }}
                      className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Acak
                    </button>
                  )}
                </div>
              </div>

              {userModalRole === 'teacher' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Mata Pelajaran yang Diajar (Boleh lebih dari 1)
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {Array.from(new Set([...DEFAULT_SUBJECTS, ...formSubjects])).map((subj) => {
                      const active = formSubjects.includes(subj);
                      return (
                        <button
                          key={subj}
                          type="button"
                          onClick={() =>
                            setFormSubjects(
                              active
                                ? formSubjects.filter((s) => s !== subj)
                                : [...formSubjects, subj]
                            )
                          }
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {subj}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={customSubjectInput}
                      onChange={(e) => setCustomSubjectInput(e.target.value)}
                      placeholder="Tambah mata pelajaran lain..."
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const val = customSubjectInput.trim();
                        if (val && !formSubjects.includes(val)) {
                          setFormSubjects([...formSubjects, val]);
                          setCustomSubjectInput('');
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold"
                    >
                      Tambah
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {userModalRole === 'teacher'
                    ? 'Kelas yang Diajar (Boleh lebih dari 1)'
                    : 'Kelas Murid'}
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {Array.from(new Set([...DEFAULT_CLASSES, ...formClasses])).map((cls) => {
                    const active = formClasses.includes(cls);
                    return (
                      <button
                        key={cls}
                        type="button"
                        onClick={() => {
                          if (userModalRole === 'student') {
                            setFormClasses([cls]);
                          } else {
                            setFormClasses(
                              active
                                ? formClasses.filter((c) => c !== cls)
                                : [...formClasses, cls]
                            );
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {cls}
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customClassInput}
                    onChange={(e) => setCustomClassInput(e.target.value)}
                    placeholder="Tambah nama kelas lain (cth: XI-F1)..."
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const val = customClassInput.trim();
                      if (val) {
                        setFormClasses(
                          userModalRole === 'student'
                            ? [val]
                            : formClasses.includes(val)
                              ? formClasses
                              : [...formClasses, val]
                        );
                        setCustomClassInput('');
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold"
                  >
                    Tambah
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setUserModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={formSubmitting}
                  className="px-5 py-2 rounded-lg bg-slate-900 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {formSubmitting ? 'Menyimpan...' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MANUAL QUESTION EDITOR MODAL */}
      <QuestionEditorModal
        key={editingQuestion?.id || (qModalOpen ? 'new' : 'closed')}
        isOpen={qModalOpen}
        onClose={() => setQModalOpen(false)}
        onSave={handleSaveQuestion}
        initialQuestion={editingQuestion}
        allowedSubjects={availableSubjects}
        allowedClasses={availableClasses}
      />

      {/* WORD IMPORT MODAL */}
      <WordImportModal
        isOpen={wordModalOpen}
        onClose={() => setWordModalOpen(false)}
        onImportConfirm={handleBulkWordImport}
        allowedSubjects={availableSubjects}
        allowedClasses={availableClasses}
      />
    </div>
  );
}
