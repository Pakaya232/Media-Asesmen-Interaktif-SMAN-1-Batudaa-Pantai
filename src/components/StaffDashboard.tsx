import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Edit3,
  FileUp,
  FolderKanban,
  KeyRound,
  LogOut,
  Menu,
  MonitorCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import type {
  CheatLogEntry,
  DbInstanceMeta,
  ExamAttempt,
  LiveMonitorStudent,
  PortableDatabaseSnapshot,
  Question,
  QuestionAnalysisItem,
  SubjectToken,
  SyncDiagnosticIssue,
  UserAccount,
} from '../types';
import { DEFAULT_CLASSES, DEFAULT_SUBJECTS, QUESTION_TYPE_LABELS } from '../types';
import { ApiError, apiFetch, useRealtimeWebSocket } from '../utils/api';
import type { RekapSummaryRow } from '../utils/exportPdfAndSheet';
import {
  countMissingRecords,
  downloadBackupJsonFile,
  loadVaultBackup,
  saveVaultBackup,
  type StoredVaultEntry,
} from '../utils/persistentVault';
import type { ImportedQuestionDraft } from '../utils/wordImporter';
import { BulkStudentExcelModal } from './BulkStudentExcelModal';
import { LiveMonitorBoard } from './LiveMonitorBoard';
import { QuestionEditorModal } from './QuestionEditorModal';
import { RekapAndAnalysisView } from './RekapAndAnalysisView';
import { RichQuestionRenderer } from './RichQuestionRenderer';
import { WordImportModal } from './WordImportModal';

interface StaffDashboardProps {
  token: string;
  currentUser: UserAccount;
  onLogout: () => void;
  onSessionExpired?: (reason?: string) => void;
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
  onSessionExpired,
  onUserUpdated,
}: StaffDashboardProps) {
  const isAdmin = currentUser.role === 'admin';
  const [activeTab, setActiveTab] = useState<StaffTab>(isAdmin ? 'teachers' : 'questions');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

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

  // Token Form State (Per-test durationMinutes + continuous 10-minute pure duration countdown)
  const [tokenSubject, setTokenSubject] = useState(currentUser.subjects[0] || DEFAULT_SUBJECTS[0]);
  const [tokenClass, setTokenClass] = useState(currentUser.classes[0] || DEFAULT_CLASSES[0]);
  const [tokenDurationMinutes, setTokenDurationMinutes] = useState<number>(60);
  const [tokenCountdowns, setTokenCountdowns] = useState<Record<string, number>>({});
  const [editingTokenDurId, setEditingTokenDurId] = useState<string | null>(null);
  const [editingTokenDurValue, setEditingTokenDurValue] = useState<number>(60);
  const tokenRotationSyncRef = useRef<number>(0);

  // Question & Bulk Student Modals
  const [qModalOpen, setQModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [wordModalOpen, setWordModalOpen] = useState(false);
  const [bulkStudentModalOpen, setBulkStudentModalOpen] = useState(false);
  const [studentClassFilter, setStudentClassFilter] = useState('');

  // Dynamic Class & Subject Management (Admin & Guru)
  const [classList, setClassList] = useState<string[]>(DEFAULT_CLASSES);
  const [subjectList, setSubjectList] = useState<string[]>(DEFAULT_SUBJECTS);
  const [classModalOpen, setClassModalOpen] = useState(false);
  const [manageTab, setManageTab] = useState<'classes' | 'subjects'>('classes');
  const [newClassNameInput, setNewClassNameInput] = useState('');
  const [editingClassTarget, setEditingClassTarget] = useState<string | null>(null);
  const [editingClassValue, setEditingClassValue] = useState('');
  const [confirmDeleteClass, setConfirmDeleteClass] = useState<string | null>(null);
  const [classSubmitting, setClassSubmitting] = useState(false);
  const [newSubjectNameInput, setNewSubjectNameInput] = useState('');
  const [editingSubjectTarget, setEditingSubjectTarget] = useState<string | null>(null);
  const [editingSubjectValue, setEditingSubjectValue] = useState('');
  const [confirmDeleteSubject, setConfirmDeleteSubject] = useState<string | null>(null);
  const [subjectSubmitting, setSubjectSubmitting] = useState(false);

  const openManageModal = useCallback((tab: 'classes' | 'subjects') => {
    setManageTab(tab);
    setEditingClassTarget(null);
    setConfirmDeleteClass(null);
    setEditingSubjectTarget(null);
    setConfirmDeleteSubject(null);
    setClassModalOpen(true);
  }, []);

  // Persistent Vault & Backup/Restore State
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [latestSnapshot, setLatestSnapshot] = useState<PortableDatabaseSnapshot | null>(null);
  const [serverMeta, setServerMeta] = useState<DbInstanceMeta | null>(null);
  const [generatedSessionSecret, setGeneratedSessionSecret] = useState<string>('');
  const [pendingVaultEntry, setPendingVaultEntry] = useState<StoredVaultEntry | null>(null);
  const [pendingVaultMissingCount, setPendingVaultMissingCount] = useState(0);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [overwriteOnManualImport, setOverwriteOnManualImport] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const vaultRecoveryCheckedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const wsReloadTimerRef = useRef<number | null>(null);
  const deletedIdsSessionRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  }, []);

  const loadAllData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      type StaffBootstrapPayload = {
        user: UserAccount;
        users: UserAccount[];
        questions: Question[];
        tokens: SubjectToken[];
        monitor: { students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] };
        rekap: {
          summaries: RekapSummaryRow[];
          attempts: ExamAttempt[];
          questionAnalysis: QuestionAnalysisItem[];
          questions: Question[];
          cheatLogs: CheatLogEntry[];
        };
        diagnostics: { healthy: boolean; issues: SyncDiagnosticIssue[] };
        dbMeta: DbInstanceMeta;
        snapshot: PortableDatabaseSnapshot;
        classes: string[];
        subjects: string[];
      };

      let boot: StaffBootstrapPayload;
      try {
        boot = await apiFetch<StaffBootstrapPayload>('/api/staff/bootstrap', token);
      } catch (bootErr) {
        const isNotFound =
          (bootErr instanceof ApiError && bootErr.status === 404) ||
          (bootErr instanceof Error && /\b404\b/.test(bootErr.message));
        if (!isNotFound) throw bootErr;

        const [
          meRes,
          usersRes,
          questionsRes,
          tokensRes,
          monitorRes,
          rekapRes,
          diagRes,
          backupRes,
          classesRes,
          subjectsRes,
        ] = await Promise.all([
          apiFetch<{ user: UserAccount }>('/api/auth/me', token),
          apiFetch<{ users: UserAccount[] }>('/api/users', token),
          apiFetch<{ questions: Question[] }>('/api/questions', token),
          apiFetch<{ tokens: SubjectToken[] }>('/api/tokens', token),
          apiFetch<{ students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] }>('/api/monitor', token),
          apiFetch<StaffBootstrapPayload['rekap']>('/api/rekap', token),
          apiFetch<{ healthy: boolean; issues: SyncDiagnosticIssue[] }>('/api/diagnostics', token),
          apiFetch<{ dbMeta: DbInstanceMeta; snapshot: PortableDatabaseSnapshot }>('/api/system/backup', token),
          apiFetch<{ classes: string[] }>('/api/classes', token),
          apiFetch<{ subjects: string[] }>('/api/subjects', token),
        ]);

        boot = {
          user: meRes.user,
          users: usersRes.users,
          questions: questionsRes.questions,
          tokens: tokensRes.tokens,
          monitor: monitorRes,
          rekap: rekapRes,
          diagnostics: diagRes,
          dbMeta: backupRes.dbMeta,
          snapshot: backupRes.snapshot,
          classes: classesRes.classes,
          subjects: subjectsRes.subjects,
        };
      }

      if (seq !== loadSeqRef.current) return;

      for (const id of boot.snapshot.deletedIds || []) {
        if (id) deletedIdsSessionRef.current.add(id);
      }

      onUserUpdated(boot.user);
      setUsers(boot.users);
      setQuestions(boot.questions);
      setTokens(boot.tokens);
      setTokenCountdowns(() => {
        const next: Record<string, number> = {};
        for (const tk of boot.tokens) {
          next[tk.id] = tk.isActive
            ? Math.max(0, Math.min(600, tk.remainingSeconds ?? 600))
            : 0;
        }
        return next;
      });
      setMonitorStudents(boot.monitor.students);
      setCheatLogs(boot.monitor.cheatLogs);
      setRekapData(boot.rekap);
      setDiagnostics(boot.diagnostics);
      setLatestSnapshot(boot.snapshot);
      setServerMeta(boot.dbMeta);
      if (Array.isArray(boot.classes)) {
        setClassList(boot.classes);
      }
      if (Array.isArray(boot.subjects)) {
        setSubjectList(boot.subjects);
      }

      const vaultKey = boot.user.role === 'admin' ? 'school_admin' : `teacher_${boot.user.id}`;
      let handledAutoRestore = false;

      if (!vaultRecoveryCheckedRef.current) {
        vaultRecoveryCheckedRef.current = true;
        const storedVault = await loadVaultBackup(vaultKey);
        const mergedDeleted = Array.from(
          new Set([
            ...Array.from(deletedIdsSessionRef.current),
            ...(storedVault?.deletedIds || []),
            ...(boot.snapshot.deletedIds || []),
          ])
        );
        for (const d of mergedDeleted) deletedIdsSessionRef.current.add(d);

        if (storedVault && storedVault.dbInstanceId !== boot.dbMeta.dbInstanceId) {
          const missingCount = countMissingRecords(storedVault.snapshot, boot.snapshot, mergedDeleted);
          // Only auto-merge on persistent single-node servers (never silently resurrect deleted data across serverless containers)
          if (!boot.dbMeta.isServerless && missingCount > 0 && boot.dbMeta.runtimeMutations === 0) {
            try {
              const filteredSnapshot: PortableDatabaseSnapshot = {
                ...storedVault.snapshot,
                deletedIds: mergedDeleted,
              };
              const restoreRes = await apiFetch<{ totalChanged: number }>('/api/system/restore', token, {
                method: 'POST',
                body: JSON.stringify({ mode: 'auto_merge', snapshot: filteredSnapshot }),
              });
              if (restoreRes.totalChanged > 0) {
                handledAutoRestore = true;
                showToast(
                  'ok',
                  `Pemulihan otomatis berhasil: ${restoreRes.totalChanged} data yang pernah diinput dipulihkan setelah pembaruan/deploy.`
                );
                await loadAllData();
                return;
              }
            } catch {
              setPendingVaultEntry(storedVault);
              setPendingVaultMissingCount(missingCount);
            }
          } else if (missingCount > 0 && (!boot.dbMeta.isServerless || !boot.dbMeta.hasPersistentStorage)) {
            setPendingVaultEntry(storedVault);
            setPendingVaultMissingCount(missingCount);
          }
        }
      }

      if (!handledAutoRestore) {
        await saveVaultBackup({
          vaultKey,
          dbInstanceId: boot.dbMeta.dbInstanceId,
          runtimeMutations: boot.dbMeta.runtimeMutations,
          savedAt: new Date().toISOString(),
          deletedIds: Array.from(deletedIdsSessionRef.current),
          snapshot: boot.snapshot,
        });
      }
    } catch (err) {
      if (seq === loadSeqRef.current) {
        const isUnauthorized =
          (err instanceof ApiError && err.status === 401) ||
          (err instanceof Error && /sesi tidak valid|telah berakhir|\b401\b/i.test(err.message));
        if (isUnauthorized && onSessionExpired) {
          onSessionExpired(err instanceof Error ? err.message : undefined);
          return;
        }
        showToast('err', err instanceof Error ? err.message : 'Gagal memuat data.');
      }
    }
  }, [token, onUserUpdated, onSessionExpired, showToast]);

  const scheduleLoadAllData = useCallback(() => {
    if (wsReloadTimerRef.current) {
      window.clearTimeout(wsReloadTimerRef.current);
    }
    wsReloadTimerRef.current = window.setTimeout(() => {
      wsReloadTimerRef.current = null;
      loadAllData();
    }, 150);
  }, [loadAllData]);

  useEffect(() => {
    loadAllData();
    return () => {
      if (wsReloadTimerRef.current) {
        window.clearTimeout(wsReloadTimerRef.current);
      }
    };
  }, [loadAllData]);

  // Real-time WebSocket listener for Monitor, Cheat Alerts, and Admin>Guru>Siswa Sync
  useRealtimeWebSocket(token, (ev) => {
    if (ev.type === 'monitor:update' || ev.type === 'sync:updated') {
      scheduleLoadAllData();
    } else if (ev.type === 'cheat:alert' && ev.log) {
      const log = ev.log as unknown as CheatLogEntry;
      showToast(
        'err',
        `Peringatan Kecurangan: ${log.studentName} (${log.className}) — ${log.detail}`
      );
      scheduleLoadAllData();
    }
  });

  // Fallback live polling when running on Serverless (e.g. Vercel) where WebSockets are not supported
  useEffect(() => {
    if (!serverMeta?.isServerless) return;
    const pollId = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const [monRes, tokRes] = await Promise.all([
          apiFetch<{ students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] }>('/api/monitor', token),
          apiFetch<{ tokens: SubjectToken[] }>('/api/tokens', token),
        ]);
        setMonitorStudents(monRes.students);
        setCheatLogs(monRes.cheatLogs);
        setTokens(tokRes.tokens);
      } catch {
        // Ignore transient polling failures
      }
    }, 10000);
    return () => window.clearInterval(pollId);
  }, [serverMeta?.isServerless, token]);

  const refreshTokensOnly = useCallback(async () => {
    try {
      const tokRes = await apiFetch<{ tokens: SubjectToken[] }>('/api/tokens', token);
      setTokens(tokRes.tokens);
      setTokenCountdowns(() => {
        const next: Record<string, number> = {};
        for (const tk of tokRes.tokens) {
          next[tk.id] = tk.isActive
            ? Math.max(0, Math.min(600, tk.remainingSeconds ?? 600))
            : 0;
        }
        return next;
      });
    } catch {
      // ignore transient error
    }
  }, [token]);

  // Continuous 1-second token duration countdown running as soon as Admin/Guru logs in (all tabs)
  useEffect(() => {
    if (tokens.length === 0) return;

    const id = window.setInterval(() => {
      let hitZero = false;
      setTokenCountdowns((prev) => {
        const next: Record<string, number> = {};
        for (const tk of tokens) {
          if (!tk.isActive) {
            next[tk.id] = 0;
            continue;
          }
          const cur =
            typeof prev[tk.id] === 'number'
              ? prev[tk.id]
              : Math.max(0, Math.min(600, tk.remainingSeconds ?? 600));
          const updated = Math.max(0, cur - 1);
          next[tk.id] = updated;
          if (updated === 0) hitZero = true;
        }
        return next;
      });

      if (hitZero) {
        const now = Date.now();
        if (now - tokenRotationSyncRef.current > 2000) {
          tokenRotationSyncRef.current = now;
          refreshTokensOnly();
        }
      }
    }, 1000);

    return () => window.clearInterval(id);
  }, [tokens, refreshTokensOnly]);

  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher'), [users]);
  const students = useMemo(() => users.filter((u) => u.role === 'student'), [users]);

  const availableSubjects = useMemo(() => {
    if (!isAdmin) {
      return currentUser.subjects.length > 0 ? currentUser.subjects : subjectList;
    }
    const set = new Set(subjectList);
    teachers.forEach((t) => t.subjects.forEach((s) => set.add(s)));
    questions.forEach((q) => set.add(q.subject));
    return Array.from(set);
  }, [isAdmin, currentUser.subjects, subjectList, teachers, questions]);

  const availableClasses = useMemo(() => {
    if (!isAdmin) {
      return currentUser.classes.length > 0 ? currentUser.classes : classList;
    }
    return classList;
  }, [isAdmin, currentUser.classes, classList]);

  useEffect(() => {
    if (availableSubjects.length > 0 && !availableSubjects.includes(tokenSubject)) {
      setTokenSubject(availableSubjects[0]);
    }
    if (availableClasses.length > 0 && !availableClasses.includes(tokenClass)) {
      setTokenClass(availableClasses[0]);
    }
  }, [availableSubjects, availableClasses, tokenSubject, tokenClass]);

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
    if (deletingIds[u.id]) return;
    setDeletingIds((prev) => ({ ...prev, [u.id]: true }));
    try {
      await apiFetch(`/api/users/${u.id}`, token, { method: 'DELETE' });
      deletedIdsSessionRef.current.add(u.id);
      setUsers((prev) => prev.filter((item) => item.id !== u.id));
      if (u.role === 'teacher') {
        setQuestions((prev) => prev.filter((q) => q.teacherId !== u.id));
        setTokens((prev) => prev.filter((tk) => tk.teacherId !== u.id));
      }
      showToast('ok', `${u.fullName} telah dihapus permanen.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus.');
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[u.id];
        return next;
      });
    }
  };

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const safeMinutes = Math.min(300, Math.max(1, Math.round(Number(tokenDurationMinutes) || 60)));
    try {
      const res = await apiFetch<{ token: SubjectToken }>('/api/tokens', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: tokenSubject,
          className: tokenClass,
          durationMinutes: safeMinutes,
        }),
      });
      showToast(
        'ok',
        `Token otomatis ${res.token.token} siap untuk ${tokenSubject} (${tokenClass}) · Durasi tes ${safeMinutes} menit · Berlaku 10 menit.`
      );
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
    if (deletingIds[id]) return;
    setDeletingIds((prev) => ({ ...prev, [id]: true }));
    try {
      await apiFetch(`/api/questions/${id}`, token, { method: 'DELETE' });
      deletedIdsSessionRef.current.add(id);
      setQuestions((prev) => prev.filter((item) => item.id !== id));
      showToast('ok', 'Soal berhasil dihapus permanen.');
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus soal.');
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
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
    <div className="min-h-screen bg-slate-50 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Gemini-Style Collapsible Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 lg:sticky lg:top-0 lg:h-screen bg-white border-r border-slate-200 flex flex-col justify-between transition-all duration-200 shrink-0 ${
          mobileSidebarOpen ? 'translate-x-0 w-64' : '-translate-x-full lg:translate-x-0'
        } ${sidebarCollapsed ? 'lg:w-[72px]' : 'lg:w-64'}`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div
            className={`h-14 border-b border-slate-200 px-3.5 flex items-center ${
              sidebarCollapsed ? 'lg:justify-center' : 'justify-between'
            }`}
          >
            {!sidebarCollapsed && (
              <div className="min-w-0 pr-2">
                <p className="font-display text-sm font-bold tracking-tight text-slate-900 truncate">
                  SMAN 1 Batudaa Pantai
                </p>
                <p className="text-[11px] text-slate-500 truncate">
                  {isAdmin ? 'Admin & Operator' : 'Guru Mata Pelajaran'}
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              title={sidebarCollapsed ? 'Perluas bilah menu' : 'Minimize bilah menu'}
              aria-label={sidebarCollapsed ? 'Perluas bilah menu' : 'Minimize bilah menu'}
              className="hidden lg:inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setMobileSidebarOpen(false)}
              aria-label="Tutup bilah menu"
              className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="p-2.5 space-y-1 overflow-y-auto flex-1">
            {!sidebarCollapsed && (
              <p className="px-3 pt-1 pb-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                Menu Utama
              </p>
            )}
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileSidebarOpen(false);
                  }}
                  title={sidebarCollapsed ? item.label : undefined}
                  className={`w-full flex items-center gap-3 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                    sidebarCollapsed
                      ? 'lg:justify-center lg:px-0 lg:h-10 px-3 py-2.5'
                      : 'px-3 py-2.5'
                  } ${
                    isActive
                      ? 'bg-slate-900 text-white font-semibold'
                      : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="shrink-0 relative">
                    {item.icon}
                    {sidebarCollapsed &&
                      item.id === 'diagnostics' &&
                      diagnostics.issues.length > 0 && (
                        <span className="hidden lg:block absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-500" />
                      )}
                  </span>
                  <span className={`truncate whitespace-nowrap ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Bottom Profile & Actions */}
        <div className="border-t border-slate-200 p-2.5 space-y-1.5">
          {!sidebarCollapsed && (
            <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 mb-1">
              <p className="text-xs font-semibold text-slate-900 truncate">
                {currentUser.fullName}
              </p>
              <p className="text-[11px] text-slate-500 truncate">
                {isAdmin ? 'Admin / Pengembang' : `Guru · ${currentUser.subjects.join(', ')}`}
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setBackupModalOpen(true);
              setMobileSidebarOpen(false);
            }}
            title="Cadangkan & Pulihkan Data Lintas Pembaruan / Deploy"
            className={`w-full flex items-center gap-2.5 rounded-xl border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 cursor-pointer ${
              sidebarCollapsed ? 'lg:justify-center lg:px-0 lg:h-10 px-3 py-2' : 'px-3 py-2'
            }`}
          >
            <Database className="h-4 w-4 shrink-0" />
            <span className={`whitespace-nowrap truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              Backup Data
            </span>
            {pendingVaultMissingCount > 0 && (
              <span
                className={`h-2 w-2 rounded-full bg-amber-500 shrink-0 ${
                  sidebarCollapsed ? 'lg:hidden' : 'ml-auto'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={onLogout}
            title="Keluar Portal"
            className={`w-full flex items-center gap-2.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer ${
              sidebarCollapsed ? 'lg:justify-center lg:px-0 lg:h-10 px-3 py-2' : 'px-3 py-2'
            }`}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className={`whitespace-nowrap truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              Keluar
            </span>
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Buka menu navigasi"
              className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="font-display text-sm sm:text-base font-bold text-slate-900 truncate">
              {navItems.find((n) => n.id === activeTab)?.label || 'Dasbor Staf'}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:block text-right">
              <p className="text-xs font-semibold text-slate-900 truncate max-w-[200px]">
                {currentUser.fullName}
              </p>
              <p className="text-[11px] text-slate-500 truncate max-w-[220px]">
                {isAdmin ? 'Admin / Pengembang' : `Guru · ${currentUser.subjects.join(', ')}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-800"
            >
              <Database className="h-3.5 w-3.5" /> Backup
            </button>
          </div>
        </header>

      {/* Serverless Temporary Storage Notice (shown on Vercel only when Upstash Redis is not yet connected) */}
      {serverMeta?.isServerless && serverMeta?.hasPersistentStorage === false && (
        <div className="max-w-7xl mx-auto w-full px-6 pt-4">
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="font-bold">
                Vercel masih memakai penyimpanan sementara (/tmp) — Database Cloud belum terhubung
              </p>
              <p className="text-xs text-amber-900">
                Tanpa database cloud, data yang baru dihapus atau ditambah bisa muncul kembali saat server Vercel berpindah kontainer. Hubungkan Upstash Redis gratis (2 klik di Vercel Storage) agar penghapusan &amp; perubahan permanen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="rounded-lg bg-amber-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-900 shrink-0 cursor-pointer"
            >
              Lihat Panduan Hubungkan
            </button>
          </div>
        </div>
      )}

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

      {/* Continuous Live Token & 10-Minute Countdown Bar (Always Active Across Tabs When Admin/Guru Logs In) */}
      {tokens.some((tk) => tk.isActive) && (
        <div className="max-w-7xl mx-auto w-full px-6 pt-4">
          <div className="bg-slate-900 text-white rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-sky-300 shrink-0">
              <Clock className="h-3.5 w-3.5" />
              <span>Token Aktif (Durasi Mundur 10 Menit · Otomatis Berganti):</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tokens
                .filter((tk) => tk.isActive)
                .map((tk) => {
                  const remSec =
                    typeof tokenCountdowns[tk.id] === 'number'
                      ? tokenCountdowns[tk.id]
                      : Math.max(0, Math.min(600, tk.remainingSeconds ?? 600));
                  const remMM = String(Math.floor(remSec / 60)).padStart(2, '0');
                  const remSS = String(remSec % 60).padStart(2, '0');
                  return (
                    <button
                      key={tk.id}
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(tk.token);
                        showToast('ok', `Token ${tk.token} (${tk.subject} · ${tk.className}) disalin.`);
                      }}
                      title="Klik untuk menyalin token"
                      className="inline-flex items-center gap-2 rounded-lg bg-slate-800 border border-slate-700 hover:border-sky-500 px-2.5 py-1 text-xs cursor-pointer transition-colors"
                    >
                      <span className="text-slate-300">
                        {tk.subject} ({tk.className})
                      </span>
                      <span className="font-mono font-bold tracking-wider text-white">
                        {tk.token}
                      </span>
                      <span
                        className={`font-mono font-bold tabular-nums px-1.5 py-0.5 rounded text-[11px] ${
                          remSec <= 60
                            ? 'bg-red-500/20 text-red-300'
                            : 'bg-sky-500/20 text-sky-300'
                        }`}
                      >
                        {remMM}:{remSS}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* Teacher Scope Info Banner */}
      {!isAdmin && (
        <div className="max-w-7xl mx-auto w-full px-6 pt-4">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-slate-900">Ruang Lingkup Tugas (Sinkron Admin):</span>
              <span>Mapel: <strong className="text-slate-900">{currentUser.subjects.join(', ') || 'Belum ditentukan'}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Kelas: <strong className="text-slate-900">{currentUser.classes.join(', ') || 'Belum ditentukan'}</strong></span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => openManageModal('subjects')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FolderKanban className="h-3.5 w-3.5 text-sky-700" /> Kelola Kelas &amp; Mata Pelajaran
              </button>
              <button
                type="button"
                onClick={loadAllData}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 hover:underline"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Segarkan Data
              </button>
            </div>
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
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => openManageModal('classes')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas ({classList.length})
                </button>
                <button
                  type="button"
                  onClick={() => openManageModal('subjects')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <BookOpen className="h-4 w-4 text-sky-700" /> Kelola Mata Pelajaran ({subjectList.length})
                </button>
                <button
                  type="button"
                  onClick={() => openNewUserModal('teacher')}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" /> Tambah Guru
                </button>
              </div>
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
                              disabled={Boolean(deletingIds[t.id])}
                              onClick={() => handleDeleteUser(t)}
                              className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50"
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
                <h1 className="font-display text-2xl font-bold text-slate-900">Data Murid Per Kelas &amp; Username Acak</h1>
                <p className="text-sm text-slate-500">
                  Tempel daftar nama murid langsung dari Excel per kelas untuk membuat akun &amp; username acak sekaligus.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => openManageModal('classes')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas &amp; Mapel
                </button>
                <button
                  type="button"
                  onClick={() => openNewUserModal('student')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" /> Tambah 1 Murid
                </button>
                <button
                  type="button"
                  onClick={() => setBulkStudentModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <FileUp className="h-4 w-4" /> Tambah Per Kelas (Copy-Paste Excel)
                </button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <select
                  value={studentClassFilter}
                  onChange={(e) => setStudentClassFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Semua Kelas ({students.length} Murid)</option>
                  {availableClasses.map((c) => (
                    <option key={c} value={c}>
                      Kelas {c} ({students.filter((st) => st.classes.includes(c)).length})
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  const list = studentClassFilter
                    ? students.filter((st) => st.classes.includes(studentClassFilter))
                    : students;
                  const tsv = [
                    'Nama Lengkap\tKelas\tUsername\tPassword Default',
                    ...list.map((u) => `${u.fullName}\t${u.classes.join(', ')}\t${u.username}\tMurid123`),
                  ].join('\n');
                  navigator.clipboard?.writeText(tsv);
                  showToast('ok', `${list.length} akun murid disalin ke clipboard (siap tempel ke Excel).`);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Copy className="h-3.5 w-3.5" /> Salin Daftar Akun ke Excel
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
                    {(studentClassFilter
                      ? students.filter((st) => st.classes.includes(studentClassFilter))
                      : students
                    ).map((s) => (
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
                              disabled={Boolean(deletingIds[s.id])}
                              onClick={() => handleDeleteUser(s)}
                              className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50"
                              title="Hapus Murid"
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

        {/* 3. DATA TOKEN OTOMATIS & TIMER PER TES */}
        {activeTab === 'tokens' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  Token Akses &amp; Durasi Tes Mata Pelajaran
                </h1>
                <p className="text-sm text-slate-500">
                  Timer token berjalan mundur <strong>10 menit</strong> terus-menerus sejak Admin/Guru login tanpa batas jam ke jam dan berganti otomatis setiap 10 menit. Durasi tes berlaku per tes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openManageModal('subjects')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas &amp; Mapel
              </button>
            </div>

            <form
              onSubmit={handleGenerateToken}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-end gap-4"
            >
              <div className="flex-1 min-w-[180px]">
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
              <div className="flex-1 min-w-[160px]">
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
              <div className="w-40">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Durasi Tes (Menit)
                </label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  required
                  value={tokenDurationMinutes}
                  onChange={(e) => setTokenDurationMinutes(Number(e.target.value) || 60)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums bg-white"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <KeyRound className="h-4 w-4" /> Buat / Perbarui Token
              </button>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {tokens.map((tk) => {
                const remSec = !tk.isActive
                  ? 0
                  : typeof tokenCountdowns[tk.id] === 'number'
                    ? tokenCountdowns[tk.id]
                    : Math.max(0, Math.min(600, tk.remainingSeconds ?? 600));
                const remMM = String(Math.floor(remSec / 60)).padStart(2, '0');
                const remSS = String(remSec % 60).padStart(2, '0');
                const isEditingDur = editingTokenDurId === tk.id;

                return (
                  <div key={tk.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-slate-500">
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

                    <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Masa Berlaku Token</span>
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            !tk.isActive
                              ? 'text-slate-400'
                              : remSec <= 60
                                ? 'text-red-600'
                                : 'text-sky-700'
                          }`}
                        >
                          {tk.isActive ? `${remMM}:${remSS} / 10:00` : 'Nonaktif'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/80">
                        <span className="text-slate-600">Durasi Tes (Per Tes)</span>
                        {isEditingDur ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={1}
                              max={300}
                              value={editingTokenDurValue}
                              onChange={(e) => setEditingTokenDurValue(Number(e.target.value) || 60)}
                              className="w-16 rounded border border-sky-400 px-1.5 py-0.5 text-xs font-mono bg-white"
                            />
                            <span className="text-[11px] text-slate-500">mnt</span>
                            <button
                              type="button"
                              onClick={async () => {
                                const safeDur = Math.min(300, Math.max(1, Math.round(editingTokenDurValue || 60)));
                                try {
                                  await apiFetch(`/api/tokens/${tk.id}/duration`, token, {
                                    method: 'PUT',
                                    body: JSON.stringify({ durationMinutes: safeDur }),
                                  });
                                  setEditingTokenDurId(null);
                                  showToast('ok', `Durasi tes ${tk.subject} (${tk.className}) diatur menjadi ${safeDur} menit.`);
                                  await loadAllData();
                                } catch (err) {
                                  showToast('err', err instanceof Error ? err.message : 'Gagal mengubah durasi tes.');
                                }
                              }}
                              className="rounded bg-sky-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-sky-800"
                            >
                              Simpan
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTokenDurId(tk.id);
                              setEditingTokenDurValue(tk.durationMinutes || 60);
                            }}
                            className="inline-flex items-center gap-1 font-mono font-bold text-slate-900 hover:text-sky-700"
                            title="Klik untuk ubah durasi tes"
                          >
                            {tk.durationMinutes || 60} Menit <Edit3 className="h-3 w-3 text-slate-400" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs border-t border-slate-100 pt-2.5">
                      <span className="text-slate-600">
                        Bank Soal: <strong className="font-mono">{tk.questionCount ?? 0}</strong> butir
                      </span>
                      <span className={tk.isActive ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
                        {tk.isActive ? 'Aktif · Auto-acak 10 mnt' : 'Nonaktif'}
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
                          showToast('ok', `Token ${tk.subject} (${tk.className}) diacak ulang dan berlaku 10 menit.`);
                          loadAllData();
                        }}
                        className="flex-1 rounded-lg border border-slate-300 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Acak Ulang (10 mnt)
                      </button>
                    </div>
                  </div>
                );
              })}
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
                      <span
                        className={`font-semibold ${
                          q.type === 'PGK' ? 'text-indigo-700' : 'text-sky-800'
                        }`}
                      >
                        {QUESTION_TYPE_LABELS[q.type]}
                        {q.type === 'PGK' ? ' (3 Jawaban)' : q.type === 'PG' ? ' (1 Jawaban)' : ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {q.subject} / {q.className}
                      </span>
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
                        disabled={Boolean(deletingIds[q.id])}
                        onClick={() => handleDeleteQuestion(q.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> {deletingIds[q.id] ? 'Menghapus...' : 'Hapus'}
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
                          <div className="flex items-start gap-1.5">
                            <span className="font-mono font-semibold text-slate-500 shrink-0">P{si + 1}.</span>
                            <RichQuestionRenderer html={s.textHtml} className="text-xs" />
                          </div>
                          <span className="font-semibold text-emerald-700 shrink-0">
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
                            <div className="font-medium flex items-start gap-1.5">
                              <span className="font-mono text-slate-500">P{mi + 1}.</span>
                              <RichQuestionRenderer html={ms.textHtml} className="text-xs" />
                            </div>
                            <div className="text-sky-800 font-semibold flex items-center gap-1">
                              <span>→</span>
                              <RichQuestionRenderer html={opt ? opt.textHtml : ms.correctOptionId} className="text-xs" />
                            </div>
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
      </div>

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
                    {Array.from(new Set([...subjectList, ...formSubjects])).map((subj) => {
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
                  {Array.from(new Set([...classList, ...formClasses])).map((cls) => {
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

      {/* BULK STUDENT EXCEL COPY-PASTE MODAL */}
      <BulkStudentExcelModal
        isOpen={bulkStudentModalOpen}
        onClose={() => setBulkStudentModalOpen(false)}
        token={token}
        availableClasses={availableClasses}
        onImported={(created, cls) => {
          showToast('ok', `${created.length} murid kelas ${cls} berhasil ditambahkan!`);
          loadAllData();
        }}
      />

      {/* MANAGE CLASSES & SUBJECTS MODAL (ADMIN & GURU) */}
      {classModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Kelola Kelas &amp; Mata Pelajaran (Tambah, Ubah &amp; Hapus)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Perubahan nama kelas atau mata pelajaran otomatis memperbarui data guru, murid, bank soal, token, dan riwayat nilai terkait.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setClassModalOpen(false);
                  setEditingClassTarget(null);
                  setConfirmDeleteClass(null);
                  setEditingSubjectTarget(null);
                  setConfirmDeleteSubject(null);
                }}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex border-b border-slate-200 gap-4">
              <button
                type="button"
                onClick={() => setManageTab('classes')}
                className={`pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
                  manageTab === 'classes'
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                Daftar Kelas ({classList.length})
              </button>
              <button
                type="button"
                onClick={() => setManageTab('subjects')}
                className={`pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
                  manageTab === 'subjects'
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                Daftar Mata Pelajaran ({subjectList.length})
              </button>
            </div>

            {manageTab === 'classes' ? (
              <>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const name = newClassNameInput.trim();
                    if (!name) return;
                    setClassSubmitting(true);
                    try {
                      await apiFetch('/api/classes', token, {
                        method: 'POST',
                        body: JSON.stringify({ name }),
                      });
                      setNewClassNameInput('');
                      showToast('ok', `Kelas "${name}" berhasil ditambahkan.`);
                      await loadAllData();
                    } catch (err) {
                      showToast('err', err instanceof Error ? err.message : 'Gagal menambah kelas.');
                    } finally {
                      setClassSubmitting(false);
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={newClassNameInput}
                    onChange={(e) => setNewClassNameInput(e.target.value)}
                    placeholder="Tambah kelas baru (cth: XII-IPA-2)..."
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={classSubmitting || !newClassNameInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" /> Tambah
                  </button>
                </form>

                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {classList.map((cls) => {
                    const studentCnt = students.filter((s) => s.classes.includes(cls)).length;
                    const questionCnt = questions.filter((q) => q.className === cls).length;
                    const isEditing = editingClassTarget === cls;
                    const isDeleting = confirmDeleteClass === cls;

                    return (
                      <div key={cls} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                        {isEditing ? (
                          <div className="flex-1 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editingClassValue}
                              onChange={(e) => setEditingClassValue(e.target.value)}
                              className="flex-1 min-w-[160px] rounded-lg border border-sky-400 px-3 py-1.5 text-sm font-semibold"
                            />
                            <button
                              type="button"
                              disabled={classSubmitting || !editingClassValue.trim()}
                              onClick={async () => {
                                setClassSubmitting(true);
                                try {
                                  await apiFetch('/api/classes', token, {
                                    method: 'PUT',
                                    body: JSON.stringify({ oldName: cls, newName: editingClassValue.trim() }),
                                  });
                                  showToast('ok', `Kelas "${cls}" diubah menjadi "${editingClassValue.trim()}".`);
                                  setEditingClassTarget(null);
                                  await loadAllData();
                                } catch (err) {
                                  showToast('err', err instanceof Error ? err.message : 'Gagal mengubah kelas.');
                                } finally {
                                  setClassSubmitting(false);
                                }
                              }}
                              className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                            >
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingClassTarget(null)}
                              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <>
                            <div>
                              <p className="text-sm font-bold text-slate-900">{cls}</p>
                              <p className="text-[11px] text-slate-500">
                                {studentCnt} murid · {questionCnt} soal terdaftar
                              </p>
                            </div>

                            {isDeleting ? (
                              <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                                <span className="text-[11px] font-medium text-red-900">
                                  Hapus kelas ini beserta token &amp; soalnya?
                                </span>
                                <button
                                  type="button"
                                  disabled={classSubmitting}
                                  onClick={async () => {
                                    setClassSubmitting(true);
                                    try {
                                      await apiFetch(`/api/classes/${encodeURIComponent(cls)}`, token, {
                                        method: 'DELETE',
                                      });
                                      showToast('ok', `Kelas "${cls}" berhasil dihapus.`);
                                      setConfirmDeleteClass(null);
                                      if (studentClassFilter === cls) setStudentClassFilter('');
                                      if (filterClass === cls) setFilterClass('');
                                      await loadAllData();
                                    } catch (err) {
                                      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus kelas.');
                                    } finally {
                                      setClassSubmitting(false);
                                    }
                                  }}
                                  className="rounded bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-800"
                                >
                                  Ya, Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteClass(null)}
                                  className="text-xs font-medium text-slate-700 px-1.5"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteClass(null);
                                    setEditingClassTarget(cls);
                                    setEditingClassValue(cls);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <Edit3 className="h-3.5 w-3.5" /> Ubah
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingClassTarget(null);
                                    setConfirmDeleteClass(cls);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> Hapus
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {classList.length === 0 && (
                    <p className="p-6 text-center text-sm text-slate-500">
                      Belum ada daftar kelas. Tambahkan kelas baru di atas.
                    </p>
                  )}
                </div>
              </>
            ) : (
              <>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const name = newSubjectNameInput.trim();
                    if (!name) return;
                    setSubjectSubmitting(true);
                    try {
                      await apiFetch('/api/subjects', token, {
                        method: 'POST',
                        body: JSON.stringify({ name }),
                      });
                      setNewSubjectNameInput('');
                      showToast('ok', `Mata pelajaran "${name}" berhasil ditambahkan.`);
                      await loadAllData();
                    } catch (err) {
                      showToast('err', err instanceof Error ? err.message : 'Gagal menambah mata pelajaran.');
                    } finally {
                      setSubjectSubmitting(false);
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    value={newSubjectNameInput}
                    onChange={(e) => setNewSubjectNameInput(e.target.value)}
                    placeholder="Tambah mata pelajaran baru (cth: Sosiologi)..."
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={subjectSubmitting || !newSubjectNameInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" /> Tambah
                  </button>
                </form>

                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {subjectList.map((subj) => {
                    const teacherCnt = teachers.filter((t) => t.subjects.includes(subj)).length;
                    const questionCnt = questions.filter((q) => q.subject === subj).length;
                    const isEditing = editingSubjectTarget === subj;
                    const isDeleting = confirmDeleteSubject === subj;

                    return (
                      <div key={subj} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                        {isEditing ? (
                          <div className="flex-1 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={editingSubjectValue}
                              onChange={(e) => setEditingSubjectValue(e.target.value)}
                              className="flex-1 min-w-[160px] rounded-lg border border-sky-400 px-3 py-1.5 text-sm font-semibold"
                            />
                            <button
                              type="button"
                              disabled={subjectSubmitting || !editingSubjectValue.trim()}
                              onClick={async () => {
                                setSubjectSubmitting(true);
                                try {
                                  await apiFetch('/api/subjects', token, {
                                    method: 'PUT',
                                    body: JSON.stringify({ oldName: subj, newName: editingSubjectValue.trim() }),
                                  });
                                  showToast('ok', `Mata pelajaran "${subj}" diubah menjadi "${editingSubjectValue.trim()}".`);
                                  setEditingSubjectTarget(null);
                                  await loadAllData();
                                } catch (err) {
                                  showToast('err', err instanceof Error ? err.message : 'Gagal mengubah mata pelajaran.');
                                } finally {
                                  setSubjectSubmitting(false);
                                }
                              }}
                              className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                            >
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingSubjectTarget(null)}
                              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <>
                            <div>
                              <p className="text-sm font-bold text-slate-900">{subj}</p>
                              <p className="text-[11px] text-slate-500">
                                {isAdmin ? `${teacherCnt} guru · ` : ''}
                                {questionCnt} soal terdaftar
                              </p>
                            </div>

                            {isDeleting ? (
                              <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5">
                                <span className="text-[11px] font-medium text-red-900">
                                  Hapus mata pelajaran ini beserta token &amp; soalnya?
                                </span>
                                <button
                                  type="button"
                                  disabled={subjectSubmitting}
                                  onClick={async () => {
                                    setSubjectSubmitting(true);
                                    try {
                                      await apiFetch(`/api/subjects/${encodeURIComponent(subj)}`, token, {
                                        method: 'DELETE',
                                      });
                                      showToast('ok', `Mata pelajaran "${subj}" berhasil dihapus.`);
                                      setConfirmDeleteSubject(null);
                                      if (filterSubject === subj) setFilterSubject('');
                                      await loadAllData();
                                    } catch (err) {
                                      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus mata pelajaran.');
                                    } finally {
                                      setSubjectSubmitting(false);
                                    }
                                  }}
                                  className="rounded bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-800"
                                >
                                  Ya, Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSubject(null)}
                                  className="text-xs font-medium text-slate-700 px-1.5"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteSubject(null);
                                    setEditingSubjectTarget(subj);
                                    setEditingSubjectValue(subj);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  <Edit3 className="h-3.5 w-3.5" /> Ubah
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSubjectTarget(null);
                                    setConfirmDeleteSubject(subj);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> Hapus
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {subjectList.length === 0 && (
                    <p className="p-6 text-center text-sm text-slate-500">
                      Belum ada daftar mata pelajaran. Tambahkan mata pelajaran baru di atas.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* BACKUP & RESTORE PERMANENT DATA MODAL */}
      {backupModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Penyimpanan Permanen &amp; Backup Data
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Data di Opsi Pengembang otomatis tersimpan ke paket Deploy, dan dicadangkan otomatis di browser ini agar tetap aman setiap kali ada pembaruan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBackupModalOpen(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Tutup
              </button>
            </div>

            {latestSnapshot && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-lg font-bold text-slate-900">{latestSnapshot.users.length}</p>
                  <p className="text-[11px] text-slate-500">Guru &amp; Murid</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-lg font-bold text-slate-900">{latestSnapshot.questions.length}</p>
                  <p className="text-[11px] text-slate-500">Butir Soal</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-lg font-bold text-slate-900">{latestSnapshot.tokens.length}</p>
                  <p className="text-[11px] text-slate-500">Token Mapel</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-lg font-bold text-slate-900">{latestSnapshot.examAttempts.length}</p>
                  <p className="text-[11px] text-slate-500">Riwayat Ujian</p>
                </div>
              </div>
            )}

            {pendingVaultEntry && pendingVaultMissingCount > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                <div className="text-xs text-amber-950">
                  <p className="font-bold">
                    Ditemukan {pendingVaultMissingCount} data tersimpan di browser ini dari versi sebelumnya!
                  </p>
                  <p className="mt-1 text-amber-800">
                    Klik tombol di bawah untuk menggabungkan data tersebut ke server yang aktif sekarang tanpa menghapus data baru.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={restoringBackup}
                    onClick={async () => {
                      setRestoringBackup(true);
                      try {
                        const res = await apiFetch<{ totalChanged: number }>('/api/system/restore', token, {
                          method: 'POST',
                          body: JSON.stringify({ mode: 'manual_import', snapshot: pendingVaultEntry.snapshot }),
                        });
                        setPendingVaultEntry(null);
                        setPendingVaultMissingCount(0);
                        showToast('ok', `${res.totalChanged} data dari cadangan browser berhasil dipulihkan!`);
                        await loadAllData();
                      } catch (err) {
                        showToast('err', err instanceof Error ? err.message : 'Gagal memulihkan data.');
                      } finally {
                        setRestoringBackup(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Pulihkan {pendingVaultMissingCount} Data Sekarang
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingVaultEntry(null);
                      setPendingVaultMissingCount(0);
                    }}
                    className="text-xs font-semibold text-amber-900 hover:underline px-2 py-1"
                  >
                    Abaikan
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
              <p className="text-xs font-bold text-slate-800">Transfer / Cadangkan File (.json)</p>
              <p className="text-xs text-slate-500">
                Gunakan file backup ini untuk memindahkan seluruh data (Guru, Murid, Soal, Token, dan Nilai) antara mode Pengembang dan aplikasi Deploy, atau menyimpannya sebagai arsip aman.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={!latestSnapshot}
                  onClick={() => {
                    if (latestSnapshot) {
                      downloadBackupJsonFile(
                        latestSnapshot,
                        isAdmin ? 'backup-lengkap-sman1bp' : `backup-${currentUser.username}`
                      );
                      showToast('ok', 'File backup (.json) berhasil diunduh.');
                    }
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" /> Unduh Backup (.json)
                </button>

                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  {restoringBackup ? 'Memulihkan...' : 'Pulihkan dari File (.json)'}
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={restoringBackup}
                    className="sr-only"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setRestoringBackup(true);
                      try {
                        const text = await file.text();
                        const parsed = JSON.parse(text) as PortableDatabaseSnapshot;
                        const res = await apiFetch<{ totalChanged: number }>('/api/system/restore', token, {
                          method: 'POST',
                          body: JSON.stringify({
                            mode: 'manual_import',
                            overwrite: overwriteOnManualImport,
                            snapshot: parsed,
                          }),
                        });
                        showToast(
                          'ok',
                          `Restore selesai: ${res.totalChanged} data baru berhasil ditambahkan ke aplikasi.`
                        );
                        await loadAllData();
                      } catch (err) {
                        showToast('err', err instanceof Error ? err.message : 'File backup JSON tidak valid.');
                      } finally {
                        setRestoringBackup(false);
                      }
                    }}
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-600 pt-1">
                <input
                  type="checkbox"
                  checked={overwriteOnManualImport}
                  onChange={(e) => setOverwriteOnManualImport(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Perbarui juga isi soal/pengguna jika ID dari file backup sudah ada</span>
              </label>
            </div>

            {isAdmin && serverMeta && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900">
                    Status Hosting &amp; Konfigurasi Vercel
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-[11px] font-semibold ${
                        serverMeta.hasPersistentStorage ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {serverMeta.hasPersistentStorage
                        ? serverMeta.isServerless
                          ? 'Database Cloud Aktif (Permanen)'
                          : 'Disk Lokal Aktif (Permanen)'
                        : 'Database Cloud Belum Terhubung'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        serverMeta.hasSessionSecret ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {serverMeta.hasSessionSecret
                        ? 'SESSION_SECRET Aktif'
                        : 'SESSION_SECRET Belum Diatur'}
                    </span>
                  </div>
                </div>

                <p className="text-xs text-slate-600">
                  Mode server:{' '}
                  <strong className="text-slate-900">
                    {serverMeta.isServerless
                      ? serverMeta.hasPersistentStorage
                        ? 'Vercel Serverless + Penyimpanan Cloud Upstash Redis (Sinkron Permanen Lintas Kontainer)'
                        : 'Vercel Serverless (/tmp Sementara — Data yang dihapus/diubah tidak sinkron antar kontainer sampai Upstash Redis dihubungkan)'
                      : 'Server Node Permanen (Disk Lokal SQLite)'}
                  </strong>
                </p>

                {serverMeta.isServerless && !serverMeta.hasPersistentStorage && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-950 space-y-1.5 leading-relaxed">
                    <p className="font-bold">Cara Membuat Hapus &amp; Edit Data Permanen di Vercel (Gratis, Tanpa Coding):</p>
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>
                        Buka Dashboard proyek Anda di <strong>Vercel</strong> → klik tab <strong>Storage</strong> → klik{' '}
                        <strong>Create Database</strong> → pilih <strong>Upstash</strong> (<strong>Upstash for Redis</strong>, paket Free).
                      </li>
                      <li>
                        Klik <strong>Connect</strong> ke proyek Vercel Anda (Vercel otomatis mengisi variabel{' '}
                        <span className="font-mono">KV_REST_API_URL</span> &amp;{' '}
                        <span className="font-mono">KV_REST_API_TOKEN</span> atau{' '}
                        <span className="font-mono">UPSTASH_REDIS_REST_URL</span>).
                      </li>
                      <li>
                        Buka tab <strong>Deployments</strong> → klik titik tiga (<code>...</code>) pada deploy terakhir → pilih{' '}
                        <strong>Redeploy</strong>. Setelah selesai, semua hapus/tambah/edit data dan nilai siswa tersimpan permanen di seluruh perangkat.
                      </li>
                    </ol>
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const bytes = new Uint8Array(32);
                      window.crypto.getRandomValues(bytes);
                      const secret = Array.from(bytes)
                        .map((b) => b.toString(16).padStart(2, '0'))
                        .join('');
                      setGeneratedSessionSecret(secret);
                      navigator.clipboard?.writeText(secret);
                      showToast('ok', 'Kunci acak SESSION_SECRET dibuat dan disalin ke clipboard.');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" /> Buat &amp; Salin Kunci SESSION_SECRET Acak
                  </button>

                  {generatedSessionSecret && (
                    <div className="rounded-lg border border-slate-300 bg-white p-2.5 text-[11px] font-mono text-slate-800 break-all">
                      {generatedSessionSecret}
                    </div>
                  )}

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Untuk kunci sesi Vercel: buka Dashboard Vercel proyek Anda → <strong>Settings</strong> →{' '}
                    <strong>Environment Variables</strong> → tambahkan Name{' '}
                    <span className="font-mono text-slate-800">SESSION_SECRET</span> dengan Value kunci acak di atas, lalu lakukan <strong>Redeploy</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
