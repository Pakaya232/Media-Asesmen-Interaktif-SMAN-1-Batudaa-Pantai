import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  CreditCard,
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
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
  Search,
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
  AssessmentSettings,
  CheatLogEntry,
  DbInstanceMeta,
  ExamAttempt,
  LiveMonitorStudent,
  PortableDatabaseSnapshot,
  Question,
  QuestionAnalysisItem,
  RemedialRequest,
  SemesterType,
  SubjectToken,
  SyncDiagnosticIssue,
  UserAccount,
} from '../types';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_ACADEMIC_YEARS,
  DEFAULT_CLASSES,
  DEFAULT_SEMESTER,
  DEFAULT_SUBJECTS,
  QUESTION_TYPE_LABELS,
  getAssessmentTitle,
  normalizeSemester,
} from '../types';
import { ApiError, apiFetch, useRealtimeWebSocket } from '../utils/api';
import {
  downloadStudentAccountsExcel,
  downloadStudentLoginCardsPdf,
  type RekapSummaryRow,
} from '../utils/exportPdfAndSheet';
import {
  countMissingRecords,
  downloadBackupJsonFile,
  loadVaultBackup,
  saveVaultBackup,
  type StoredVaultEntry,
} from '../utils/persistentVault';
import type { ImportedQuestionDraft } from '../utils/wordImporter';
import { BulkStudentExcelModal } from './BulkStudentExcelModal';
import { DualLogoMark } from './DualLogoMark';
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
  assessmentSettings?: AssessmentSettings;
  onSettingsUpdated?: (s: AssessmentSettings) => void;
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
  assessmentSettings,
  onSettingsUpdated,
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
    remedialRequests?: RemedialRequest[];
  }>({
    summaries: [],
    attempts: [],
    questionAnalysis: [],
    questions: [],
    cheatLogs: [],
    remedialRequests: [],
  });
  const [rekapRequestedSubTab, setRekapRequestedSubTab] = useState<{
    tab: 'scores' | 'history' | 'remedial' | 'items' | 'cheats' | 'sheet';
    seq: number;
  } | null>(null);
  const [diagnostics, setDiagnostics] = useState<{
    healthy: boolean;
    issues: SyncDiagnosticIssue[];
  }>({ healthy: true, issues: [] });

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [filterSubject, setFilterSubject] = useState('');
  const [filterClass, setFilterClass] = useState('');
  const [monitorFilterSubject, setMonitorFilterSubject] = useState('');
  const [monitorFilterClass, setMonitorFilterClass] = useState('');
  const [rekapFilterSubject, setRekapFilterSubject] = useState('');
  const [rekapFilterClass, setRekapFilterClass] = useState('');
  const [rekapFilterSemester, setRekapFilterSemester] = useState<'' | SemesterType>('');
  const [rekapFilterAcademicYear, setRekapFilterAcademicYear] = useState('');
  const [filterTeacherId, setFilterTeacherId] = useState('');
  const [lastMonitorSyncAt, setLastMonitorSyncAt] = useState<string>('');
  const [monitorRefreshing, setMonitorRefreshing] = useState(false);

  // Active Semester & Academic Year Settings
  const [settings, setSettings] = useState<AssessmentSettings>(
    assessmentSettings || {
      activeSemester: DEFAULT_SEMESTER,
      activeAcademicYear: DEFAULT_ACADEMIC_YEAR,
      academicYears: DEFAULT_ACADEMIC_YEARS,
    }
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [newAcademicYearInput, setNewAcademicYearInput] = useState('');
  const [showAddAcademicYear, setShowAddAcademicYear] = useState(false);

  useEffect(() => {
    if (assessmentSettings) {
      setSettings(assessmentSettings);
    }
  }, [assessmentSettings]);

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

  // Token Form State (Manual refresh — no expiry timer)
  const [tokenSubject, setTokenSubject] = useState(currentUser.subjects[0] || DEFAULT_SUBJECTS[0]);
  const [tokenClasses, setTokenClasses] = useState<string[]>([
    currentUser.classes[0] || DEFAULT_CLASSES[0] || 'XA',
  ]);
  const [tokenDurationMinutes, setTokenDurationMinutes] = useState<number>(60);
  const [tokenSemester, setTokenSemester] = useState<SemesterType>(
    assessmentSettings?.activeSemester || DEFAULT_SEMESTER
  );
  const [tokenAcademicYear, setTokenAcademicYear] = useState<string>(
    assessmentSettings?.activeAcademicYear || DEFAULT_ACADEMIC_YEAR
  );
  const [editingTokenDurId, setEditingTokenDurId] = useState<string | null>(null);
  const [editingTokenDurValue, setEditingTokenDurValue] = useState<number>(60);
  const [editingTokenClassesId, setEditingTokenClassesId] = useState<string | null>(null);
  const [editingTokenClassesValues, setEditingTokenClassesValues] = useState<string[]>([]);
  const [regeneratingAllTokens, setRegeneratingAllTokens] = useState(false);

  // Question & Bulk Student Modals
  const [qModalOpen, setQModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [wordModalOpen, setWordModalOpen] = useState(false);
  const [bulkStudentModalOpen, setBulkStudentModalOpen] = useState(false);
  const [studentClassFilter, setStudentClassFilter] = useState('');

  // Search, Filter, Sort & Bulk Selection Controls (All Data)
  const [teacherSearch, setTeacherSearch] = useState('');
  const [teacherSubjectFilter, setTeacherSubjectFilter] = useState('');
  const [teacherClassFilter, setTeacherClassFilter] = useState('');
  const [teacherStatusFilter, setTeacherStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [teacherSortBy, setTeacherSortBy] = useState<'name_asc' | 'name_desc' | 'status'>('name_asc');
  const [selectedTeacherIds, setSelectedTeacherIds] = useState<string[]>([]);

  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [studentSortBy, setStudentSortBy] = useState<'name_asc' | 'name_desc' | 'class' | 'username'>('class');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);

  const [tokenSearch, setTokenSearch] = useState('');
  const [tokenSubjectFilter, setTokenSubjectFilter] = useState('');
  const [tokenClassFilter, setTokenClassFilter] = useState('');
  const [tokenSemesterFilter, setTokenSemesterFilter] = useState<'' | SemesterType>('');
  const [tokenAcademicYearFilter, setTokenAcademicYearFilter] = useState('');
  const [tokenStatusFilter, setTokenStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [tokenSortBy, setTokenSortBy] = useState<'subject_asc' | 'class_asc' | 'questions_desc' | 'status'>('subject_asc');
  const [selectedTokenIds, setSelectedTokenIds] = useState<string[]>([]);

  const [questionSearch, setQuestionSearch] = useState('');
  const [questionTypeFilter, setQuestionTypeFilter] = useState('');
  const [questionSemesterFilter, setQuestionSemesterFilter] = useState<'' | SemesterType>('');
  const [questionAcademicYearFilter, setQuestionAcademicYearFilter] = useState('');
  const [questionSortBy, setQuestionSortBy] = useState<'newest' | 'oldest' | 'class' | 'type'>('class');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [expandedSubjects, setExpandedSubjects] = useState<Record<string, boolean>>({});

  // Bulk Action Modals & Monitoring Action Busy States
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteModal, setBulkDeleteModal] = useState<{
    kind: 'teachers' | 'students' | 'tokens' | 'questions';
    ids: string[];
    label: string;
  } | null>(null);
  const [moveStudentsModal, setMoveStudentsModal] = useState<{
    ids: string[];
    targetClass: string;
    singleName?: string;
  } | null>(null);
  const [moveQuestionsModal, setMoveQuestionsModal] = useState<{
    ids: string[];
    targetSubject: string;
    targetClasses: string[];
    targetSemester?: '' | SemesterType;
    targetAcademicYear?: string;
    sourceLabel?: string;
  } | null>(null);
  const [assignClassesModal, setAssignClassesModal] = useState<{
    ids: string[];
    targetClasses: string[];
    sourceLabel?: string;
  } | null>(null);
  const [busyAttemptIds, setBusyAttemptIds] = useState<Record<string, boolean>>({});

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
  const monitorReqSeqRef = useRef(0);
  const monitorInFlightRef = useRef(false);
  const rekapReqSeqRef = useRef(0);
  const wsReloadTimerRef = useRef<number | null>(null);
  const monitorWsTimerRef = useRef<number | null>(null);
  const deletedIdsSessionRef = useRef<Set<string>>(new Set());
  const onUserUpdatedRef = useRef(onUserUpdated);
  onUserUpdatedRef.current = onUserUpdated;
  const onSettingsUpdatedRef = useRef(onSettingsUpdated);
  onSettingsUpdatedRef.current = onSettingsUpdated;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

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
          remedialRequests?: RemedialRequest[];
        };
        diagnostics: { healthy: boolean; issues: SyncDiagnosticIssue[] };
        dbMeta: DbInstanceMeta;
        snapshot: PortableDatabaseSnapshot;
        classes: string[];
        subjects: string[];
        settings?: AssessmentSettings;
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

      onUserUpdatedRef.current(boot.user);
      setUsers(boot.users);
      setQuestions(boot.questions);
      setTokens(boot.tokens);
      setMonitorStudents(boot.monitor.students);
      setCheatLogs(boot.monitor.cheatLogs);
      setLastMonitorSyncAt(new Date().toISOString());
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
      if (boot.settings) {
        setSettings(boot.settings);
        onSettingsUpdatedRef.current?.(boot.settings);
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
        if (isUnauthorized && onSessionExpiredRef.current) {
          // Verify once against /api/auth/me after brief pause before kicking out in case of transient serverless sync
          try {
            await new Promise((r) => window.setTimeout(r, 450));
            await apiFetch('/api/auth/me', token);
            showToast('err', 'Sinkronisasi server tertunda sejenak. Memuat ulang data...');
            return;
          } catch (verifyErr) {
            const stillUnauthorized =
              (verifyErr instanceof ApiError && verifyErr.status === 401) ||
              (verifyErr instanceof Error &&
                /sesi tidak valid|telah berakhir|\b401\b/i.test(verifyErr.message));
            if (stillUnauthorized) {
              onSessionExpiredRef.current(err instanceof Error ? err.message : undefined);
              return;
            }
          }
        }
        showToast('err', err instanceof Error ? err.message : 'Gagal memuat data.');
      }
    }
  }, [token, showToast]);

  const refreshMonitorOnly = useCallback(
    async (showSpinner = false) => {
      if (monitorInFlightRef.current && !showSpinner) return;
      monitorInFlightRef.current = true;
      const seq = ++monitorReqSeqRef.current;
      if (showSpinner) setMonitorRefreshing(true);
      try {
        const monRes = await apiFetch<{ students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] }>(
          '/api/monitor',
          token
        );
        if (seq !== monitorReqSeqRef.current) return;
        setMonitorStudents(monRes.students);
        setCheatLogs(monRes.cheatLogs);
        setLastMonitorSyncAt(new Date().toISOString());
      } catch {
        // Ignore transient monitor poll error; full loadAllData handles session verification
      } finally {
        monitorInFlightRef.current = false;
        if (showSpinner) setMonitorRefreshing(false);
      }
    },
    [token]
  );

  const refreshRekapOnly = useCallback(async () => {
    const seq = ++rekapReqSeqRef.current;
    try {
      const rekapRes = await apiFetch<{
        summaries: RekapSummaryRow[];
        attempts: ExamAttempt[];
        questionAnalysis: QuestionAnalysisItem[];
        questions: Question[];
        cheatLogs: CheatLogEntry[];
        remedialRequests?: RemedialRequest[];
      }>('/api/rekap', token);
      if (seq !== rekapReqSeqRef.current) return;
      setRekapData(rekapRes);
    } catch {
      // Ignore transient rekap poll error
    }
  }, [token]);

  const scheduleLoadAllData = useCallback(() => {
    if (wsReloadTimerRef.current) {
      window.clearTimeout(wsReloadTimerRef.current);
    }
    wsReloadTimerRef.current = window.setTimeout(() => {
      wsReloadTimerRef.current = null;
      loadAllData();
    }, 200);
  }, [loadAllData]);

  const scheduleMonitorRefresh = useCallback(() => {
    if (monitorWsTimerRef.current) {
      window.clearTimeout(monitorWsTimerRef.current);
    }
    monitorWsTimerRef.current = window.setTimeout(() => {
      monitorWsTimerRef.current = null;
      refreshMonitorOnly();
    }, 250);
  }, [refreshMonitorOnly]);

  useEffect(() => {
    loadAllData();
    return () => {
      if (wsReloadTimerRef.current) {
        window.clearTimeout(wsReloadTimerRef.current);
      }
      if (monitorWsTimerRef.current) {
        window.clearTimeout(monitorWsTimerRef.current);
      }
    };
  }, [loadAllData]);

  // Real-time WebSocket listener for Monitor, Cheat Alerts, and Admin>Guru>Siswa Sync
  useRealtimeWebSocket(token, (ev) => {
    if (ev.type === 'monitor:update') {
      scheduleMonitorRefresh();
    } else if (ev.type === 'sync:updated') {
      if (ev.area === 'rekap' || ev.area === 'remedial') {
        refreshRekapOnly();
        scheduleMonitorRefresh();
      } else {
        scheduleLoadAllData();
      }
    } else if (ev.type === 'cheat:alert' && ev.log) {
      const log = ev.log as unknown as CheatLogEntry;
      showToast(
        'err',
        `Peringatan Kecurangan: ${log.studentName} (${log.className}) — ${log.detail}`
      );
      scheduleMonitorRefresh();
    }
  });

  // Always run lightweight auto-polling on active Monitoring Live (3s) and Rekap (8s) tabs
  // so multi-container / Shared App URL / disconnected WebSockets never miss active students
  useEffect(() => {
    if (activeTab === 'monitor') {
      refreshMonitorOnly();
      const id = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          refreshMonitorOnly();
        }
      }, 3000);
      const onVisible = () => {
        if (document.visibilityState === 'visible') {
          refreshMonitorOnly();
        }
      };
      window.addEventListener('focus', onVisible);
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        window.clearInterval(id);
        window.removeEventListener('focus', onVisible);
        document.removeEventListener('visibilitychange', onVisible);
      };
    }

    if (activeTab === 'rekap') {
      refreshRekapOnly();
      const id = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          refreshRekapOnly();
        }
      }, 8000);
      const onVisible = () => {
        if (document.visibilityState === 'visible') {
          refreshRekapOnly();
        }
      };
      window.addEventListener('focus', onVisible);
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        window.clearInterval(id);
        window.removeEventListener('focus', onVisible);
        document.removeEventListener('visibilitychange', onVisible);
      };
    }
  }, [activeTab, refreshMonitorOnly, refreshRekapOnly]);

  // Background token/data sync fallback on Serverless when on other tabs
  useEffect(() => {
    if (!serverMeta?.isServerless || activeTab === 'monitor' || activeTab === 'rekap') return;
    const pollId = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const [monRes, tokRes, rekapRes] = await Promise.all([
          apiFetch<{ students: LiveMonitorStudent[]; cheatLogs: CheatLogEntry[] }>('/api/monitor', token),
          apiFetch<{ tokens: SubjectToken[] }>('/api/tokens', token),
          apiFetch<{
            summaries: RekapSummaryRow[];
            attempts: ExamAttempt[];
            questionAnalysis: QuestionAnalysisItem[];
            questions: Question[];
            cheatLogs: CheatLogEntry[];
            remedialRequests?: RemedialRequest[];
          }>('/api/rekap', token),
        ]);
        setMonitorStudents(monRes.students);
        setCheatLogs(monRes.cheatLogs);
        setLastMonitorSyncAt(new Date().toISOString());
        setTokens(tokRes.tokens);
        setRekapData(rekapRes);
      } catch {
        // Ignore transient polling failures
      }
    }, 10000);
    return () => window.clearInterval(pollId);
  }, [serverMeta?.isServerless, activeTab, token]);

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

  const availableAcademicYears = useMemo(() => {
    const set = new Set<string>(settings.academicYears || DEFAULT_ACADEMIC_YEARS);
    if (settings.activeAcademicYear) set.add(settings.activeAcademicYear);
    for (const q of questions) if (q.academicYear) set.add(q.academicYear);
    for (const tk of tokens) if (tk.academicYear) set.add(tk.academicYear);
    return Array.from(set).filter(Boolean);
  }, [settings, questions, tokens]);

  useEffect(() => {
    setTokenSemester(settings.activeSemester);
    setTokenAcademicYear(settings.activeAcademicYear);
  }, [settings.activeSemester, settings.activeAcademicYear]);

  useEffect(() => {
    if (availableSubjects.length > 0 && !availableSubjects.includes(tokenSubject)) {
      setTokenSubject(availableSubjects[0]);
    }
    if (availableClasses.length > 0) {
      const valid = tokenClasses.filter((c) => availableClasses.includes(c));
      if (valid.length === 0) {
        setTokenClasses([availableClasses[0]]);
      } else if (valid.length !== tokenClasses.length) {
        setTokenClasses(valid);
      }
    }
  }, [availableSubjects, availableClasses, tokenSubject, tokenClasses]);

  const filteredSortedTeachers = useMemo(() => {
    const q = teacherSearch.trim().toLowerCase();
    const list = teachers.filter((t) => {
      if (teacherSubjectFilter && !t.subjects.includes(teacherSubjectFilter)) return false;
      if (teacherClassFilter && !t.classes.includes(teacherClassFilter)) return false;
      if (teacherStatusFilter === 'active' && !t.isActive) return false;
      if (teacherStatusFilter === 'inactive' && t.isActive) return false;
      if (q) {
        const hay = `${t.fullName} ${t.username} ${t.subjects.join(' ')} ${t.classes.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (teacherSortBy === 'name_desc') return b.fullName.localeCompare(a.fullName);
      if (teacherSortBy === 'status') {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        return a.fullName.localeCompare(b.fullName);
      }
      return a.fullName.localeCompare(b.fullName);
    });
  }, [teachers, teacherSearch, teacherSubjectFilter, teacherClassFilter, teacherStatusFilter, teacherSortBy]);

  const filteredSortedStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    const list = students.filter((s) => {
      if (studentClassFilter && !s.classes.includes(studentClassFilter)) return false;
      if (studentStatusFilter === 'active' && !s.isActive) return false;
      if (studentStatusFilter === 'inactive' && s.isActive) return false;
      if (q) {
        const hay = `${s.fullName} ${s.username} ${s.classes.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (studentSortBy === 'name_desc') return b.fullName.localeCompare(a.fullName);
      if (studentSortBy === 'username') return a.username.localeCompare(b.username);
      if (studentSortBy === 'class') {
        const ca = a.classes[0] || '';
        const cb = b.classes[0] || '';
        if (ca !== cb) return ca.localeCompare(cb);
        return a.fullName.localeCompare(b.fullName);
      }
      return a.fullName.localeCompare(b.fullName);
    });
  }, [students, studentClassFilter, studentSearch, studentStatusFilter, studentSortBy]);

  const getTokenClasses = (tk: SubjectToken): string[] =>
    tk.targetClasses && tk.targetClasses.length > 0 ? tk.targetClasses : [tk.className];

  const getQuestionClasses = (q: Question): string[] =>
    q.targetClasses && q.targetClasses.length > 0 ? q.targetClasses : [q.className];

  const filteredSortedTokens = useMemo(() => {
    const q = tokenSearch.trim().toLowerCase();
    const list = tokens.filter((tk) => {
      const tkClasses = getTokenClasses(tk);
      const tkSem = normalizeSemester(tk.semester || DEFAULT_SEMESTER);
      const tkYear = tk.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (tokenSubjectFilter && tk.subject !== tokenSubjectFilter) return false;
      if (tokenClassFilter && !tkClasses.includes(tokenClassFilter)) return false;
      if (tokenSemesterFilter && tkSem !== tokenSemesterFilter) return false;
      if (tokenAcademicYearFilter && tkYear !== tokenAcademicYearFilter) return false;
      if (tokenStatusFilter === 'active' && !tk.isActive) return false;
      if (tokenStatusFilter === 'inactive' && tk.isActive) return false;
      if (q) {
        const hay = `${tk.token} ${tk.subject} ${tkClasses.join(' ')} ${tk.teacherName || ''} ${tkSem} ${tkYear}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const ca = getTokenClasses(a).join(', ');
      const cb = getTokenClasses(b).join(', ');
      if (tokenSortBy === 'class_asc') {
        if (ca !== cb) return ca.localeCompare(cb);
        return a.subject.localeCompare(b.subject);
      }
      if (tokenSortBy === 'questions_desc') {
        return (b.questionCount ?? 0) - (a.questionCount ?? 0);
      }
      if (tokenSortBy === 'status') {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        return a.subject.localeCompare(b.subject);
      }
      if (a.subject !== b.subject) return a.subject.localeCompare(b.subject);
      return ca.localeCompare(cb);
    });
  }, [tokens, tokenSearch, tokenSubjectFilter, tokenClassFilter, tokenSemesterFilter, tokenAcademicYearFilter, tokenStatusFilter, tokenSortBy]);

  const filteredQuestions = useMemo(() => {
    const qText = questionSearch.trim().toLowerCase();
    const list = questions.filter((q) => {
      const qClasses = getQuestionClasses(q);
      const qSem = normalizeSemester(q.semester || DEFAULT_SEMESTER);
      const qYear = q.academicYear || DEFAULT_ACADEMIC_YEAR;
      if (filterTeacherId && q.teacherId !== filterTeacherId) return false;
      if (filterSubject && q.subject !== filterSubject) return false;
      if (filterClass && !qClasses.includes(filterClass)) return false;
      if (questionTypeFilter && q.type !== questionTypeFilter) return false;
      if (questionSemesterFilter && qSem !== questionSemesterFilter) return false;
      if (questionAcademicYearFilter && qYear !== questionAcademicYearFilter) return false;
      if (qText) {
        const plainPrompt = q.promptHtml.replace(/<[^>]+>/g, ' ').toLowerCase();
        const hay = `${plainPrompt} ${q.subject} ${qClasses.join(' ')} ${q.teacherName || ''} ${QUESTION_TYPE_LABELS[q.type]} ${qSem} ${qYear}`.toLowerCase();
        if (!hay.includes(qText)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const ca = getQuestionClasses(a).join(', ');
      const cb = getQuestionClasses(b).join(', ');
      if (questionSortBy === 'newest') return b.updatedAt.localeCompare(a.updatedAt);
      if (questionSortBy === 'oldest') return a.createdAt.localeCompare(b.createdAt);
      if (questionSortBy === 'type') {
        if (a.type !== b.type) return a.type.localeCompare(b.type);
        return ca.localeCompare(cb);
      }
      if (ca !== cb) return ca.localeCompare(cb);
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [questions, filterTeacherId, filterSubject, filterClass, questionTypeFilter, questionSemesterFilter, questionAcademicYearFilter, questionSearch, questionSortBy]);

  const questionsBySubject = useMemo(() => {
    const map = new Map<string, Question[]>();
    for (const q of filteredQuestions) {
      const list = map.get(q.subject) || [];
      list.push(q);
      map.set(q.subject, list);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([subject, items]) => {
        const classCounts = new Map<string, number>();
        for (const item of items) {
          for (const cls of getQuestionClasses(item)) {
            classCounts.set(cls, (classCounts.get(cls) || 0) + 1);
          }
        }
        const classBreakdown = Array.from(classCounts.entries())
          .sort(([ca], [cb]) => ca.localeCompare(cb))
          .map(([className, count]) => ({ className, count }));
        return { subject, items, classBreakdown };
      });
  }, [filteredQuestions]);

  const filteredMonitorStudents = useMemo(() => {
    return monitorStudents.filter((s) => {
      if (monitorFilterSubject && s.subject !== monitorFilterSubject) return false;
      if (monitorFilterClass && s.className !== monitorFilterClass) return false;
      return true;
    });
  }, [monitorStudents, monitorFilterSubject, monitorFilterClass]);

  const filteredMonitorCheatLogs = useMemo(() => {
    return cheatLogs.filter((c) => {
      if (monitorFilterSubject && c.subject !== monitorFilterSubject) return false;
      if (monitorFilterClass && c.className !== monitorFilterClass) return false;
      return true;
    });
  }, [cheatLogs, monitorFilterSubject, monitorFilterClass]);

  const filteredSummaries = useMemo(() => {
    return rekapData.summaries.filter((s) => {
      if (rekapFilterSubject && s.subject !== rekapFilterSubject) return false;
      if (rekapFilterClass && s.className !== rekapFilterClass) return false;
      return true;
    });
  }, [rekapData.summaries, rekapFilterSubject, rekapFilterClass]);

  const pendingRemedialCount = useMemo(
    () => (rekapData.remedialRequests || []).filter((r) => r.status === 'pending').length,
    [rekapData.remedialRequests]
  );

  const openNewUserModal = async (role: 'teacher' | 'student') => {
    const defaultSubject = availableSubjects[0] || DEFAULT_SUBJECTS[0];
    const defaultClass = availableClasses[0] || DEFAULT_CLASSES[0] || 'XA';
    setEditingUser(null);
    setUserModalRole(role);
    setFormFullName('');
    setFormSubjects(role === 'teacher' ? [defaultSubject] : []);
    setFormClasses(
      role === 'teacher'
        ? [defaultClass]
        : [studentClassFilter || currentUser.classes[0] || defaultClass]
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

  const handleSaveSettings = async (nextPatch: Partial<AssessmentSettings>) => {
    if (savingSettings) return;
    setSavingSettings(true);
    try {
      const merged: AssessmentSettings = {
        activeSemester: nextPatch.activeSemester ?? settings.activeSemester,
        activeAcademicYear: nextPatch.activeAcademicYear ?? settings.activeAcademicYear,
        academicYears: nextPatch.academicYears ?? availableAcademicYears,
      };
      const res = await apiFetch<{ settings: AssessmentSettings }>('/api/settings', token, {
        method: 'PUT',
        body: JSON.stringify(merged),
      });
      setSettings(res.settings);
      onSettingsUpdatedRef.current?.(res.settings);
      showToast(
        'ok',
        `Periode berjalan diatur ke ${getAssessmentTitle(res.settings.activeSemester)} · TA ${res.settings.activeAcademicYear}.`
      );
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan semester & tahun ajaran.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tokenClasses.length === 0) {
      showToast('err', 'Pilih minimal satu kelas yang dapat memakai token.');
      return;
    }
    const safeMinutes = Math.min(300, Math.max(1, Math.round(Number(tokenDurationMinutes) || 60)));
    try {
      const res = await apiFetch<{ token: SubjectToken }>('/api/tokens', token, {
        method: 'POST',
        body: JSON.stringify({
          subject: tokenSubject,
          className: tokenClasses[0],
          targetClasses: tokenClasses,
          semester: tokenSemester,
          academicYear: tokenAcademicYear,
          durationMinutes: safeMinutes,
        }),
      });
      showToast(
        'ok',
        `Token ${res.token.token} siap untuk ${tokenSubject} (Kelas ${tokenClasses.join(', ')} · Sem ${tokenSemester} ${tokenAcademicYear}) · Durasi tes ${safeMinutes} menit.`
      );
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal membuat token.');
    }
  };

  const handleRegenerateAllTokens = async () => {
    if (regeneratingAllTokens) return;
    setRegeneratingAllTokens(true);
    try {
      const res = await apiFetch<{ count: number }>('/api/tokens/regenerate-all', token, {
        method: 'POST',
      });
      showToast('ok', `${res.count} token aktif berhasil diperbarui secara manual.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menyegarkan semua token.');
    } finally {
      setRegeneratingAllTokens(false);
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
      setSelectedQuestionIds((prev) => prev.filter((item) => item !== id));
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

  const handleConfirmBulkDelete = async () => {
    if (!bulkDeleteModal || bulkBusy) return;
    setBulkBusy(true);
    try {
      const { kind, ids } = bulkDeleteModal;
      const endpoint =
        kind === 'questions'
          ? '/api/questions/bulk-delete'
          : kind === 'tokens'
            ? '/api/tokens/bulk-delete'
            : '/api/users/bulk-delete';
      const res = await apiFetch<{ deletedCount: number; deletedIds: string[] }>(endpoint, token, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      for (const id of res.deletedIds || ids) {
        deletedIdsSessionRef.current.add(id);
      }
      if (kind === 'teachers') setSelectedTeacherIds([]);
      if (kind === 'students') setSelectedStudentIds([]);
      if (kind === 'tokens') setSelectedTokenIds([]);
      if (kind === 'questions') setSelectedQuestionIds([]);
      setBulkDeleteModal(null);
      showToast('ok', `${res.deletedCount} data berhasil dihapus secara massal dan permanen.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus data terpilih.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmMoveStudents = async () => {
    if (!moveStudentsModal || bulkBusy) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ movedCount: number; targetClassName: string }>(
        '/api/users/bulk-move-class',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            ids: moveStudentsModal.ids,
            targetClassName: moveStudentsModal.targetClass,
          }),
        }
      );
      setSelectedStudentIds((prev) => prev.filter((id) => !moveStudentsModal.ids.includes(id)));
      setMoveStudentsModal(null);
      showToast('ok', `${res.movedCount} murid berhasil dipindahkan ke kelas ${res.targetClassName}.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal memindahkan kelas murid.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmMoveQuestions = async () => {
    if (!moveQuestionsModal || bulkBusy) return;
    if (
      !moveQuestionsModal.targetSubject &&
      moveQuestionsModal.targetClasses.length === 0 &&
      !moveQuestionsModal.targetSemester &&
      !moveQuestionsModal.targetAcademicYear
    ) {
      showToast('err', 'Pilih minimal mata pelajaran, kelas, semester, atau tahun ajaran tujuan.');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ updatedCount: number }>('/api/questions/bulk-move', token, {
        method: 'POST',
        body: JSON.stringify({
          ids: moveQuestionsModal.ids,
          targetSubject: moveQuestionsModal.targetSubject || undefined,
          targetClasses:
            moveQuestionsModal.targetClasses.length > 0
              ? moveQuestionsModal.targetClasses
              : undefined,
          targetSemester: moveQuestionsModal.targetSemester || undefined,
          targetAcademicYear: moveQuestionsModal.targetAcademicYear || undefined,
        }),
      });
      setSelectedQuestionIds((prev) => prev.filter((id) => !moveQuestionsModal.ids.includes(id)));
      setMoveQuestionsModal(null);
      showToast('ok', `${res.updatedCount} soal berhasil diperbarui tujuan mapel/kelas/periodenya.`);
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal memindahkan soal.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmAssignClasses = async () => {
    if (!assignClassesModal || bulkBusy) return;
    if (assignClassesModal.targetClasses.length === 0) {
      showToast('err', 'Pilih minimal 1 kelas yang akan diberikan soal.');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ updatedCount: number; targetClasses: string[] }>(
        '/api/questions/bulk-assign-classes',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            ids: assignClassesModal.ids,
            targetClasses: assignClassesModal.targetClasses,
          }),
        }
      );
      setSelectedQuestionIds((prev) => prev.filter((id) => !assignClassesModal.ids.includes(id)));
      setAssignClassesModal(null);
      showToast(
        'ok',
        `${res.updatedCount} soal berhasil ditetapkan untuk kelas ${res.targetClasses.join(', ')}.`
      );
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal menetapkan kelas soal.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleForceFinishAttempt = async (
    attemptId: string,
    mode: 'finish' | 'kick_cheat',
    studentName: string
  ) => {
    if (busyAttemptIds[attemptId]) return;
    setBusyAttemptIds((prev) => ({ ...prev, [attemptId]: true }));
    try {
      await apiFetch('/api/monitor/force-finish', token, {
        method: 'POST',
        body: JSON.stringify({ attemptId, mode }),
      });
      showToast(
        'ok',
        mode === 'kick_cheat'
          ? `${studentName} dikeluarkan karena kecurangan dan masuk daftar Remedial.`
          : `Jawaban ${studentName} langsung diselesaikan, disimpan ke Rekap, dan hasil asesmen diterbitkan.`
      );
      await loadAllData();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Gagal memproses sesi pengerjaan siswa.');
    } finally {
      setBusyAttemptIds((prev) => {
        const next = { ...prev };
        delete next[attemptId];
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
          mobileSidebarOpen ? 'translate-x-0 w-72' : '-translate-x-full lg:translate-x-0'
        } ${sidebarCollapsed ? 'lg:w-[76px]' : 'lg:w-72'}`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div
            className={`min-h-[68px] border-b-2 border-[#F5B800] bg-gradient-to-r from-[#0B3B8C] via-[#1E3A8A] to-[#4A3880] px-3.5 py-2.5 flex items-center text-white ${
              sidebarCollapsed ? 'lg:justify-center' : 'justify-between gap-2'
            }`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2.5 min-w-0">
                <DualLogoMark size="xs" surface="dark" />
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold tracking-tight text-white truncate">
                    SMAN 1 Batudaa Pantai
                  </p>
                  <p className="text-xs font-semibold text-[#FDE047] truncate">
                    {isAdmin ? 'Admin & Operator' : 'Guru Mata Pelajaran'}
                  </p>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              title={sidebarCollapsed ? 'Perluas bilah menu' : 'Minimize bilah menu'}
              aria-label={sidebarCollapsed ? 'Perluas bilah menu' : 'Minimize bilah menu'}
              className="hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-lg text-white/90 hover:bg-white/15 hover:text-white cursor-pointer shrink-0"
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
              className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg text-white/90 hover:bg-white/15"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="p-2.5 space-y-1 overflow-y-auto flex-1">
            {!sidebarCollapsed && (
              <p className="px-3 pt-1 pb-1.5 text-xs font-bold tracking-wider text-slate-600 uppercase">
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
                  className={`w-full flex items-center gap-3 rounded-xl text-base font-medium transition-colors cursor-pointer ${
                    sidebarCollapsed
                      ? 'lg:justify-center lg:px-0 lg:h-11 px-3.5 py-2.5'
                      : 'px-3.5 py-2.5'
                  } ${
                    isActive
                      ? 'bg-[#0B3B8C] text-white font-semibold border-l-4 border-[#F5B800]'
                      : 'text-slate-800 hover:bg-blue-50/70 hover:text-[#0B3B8C]'
                  }`}
                >
                  <span className="shrink-0 relative">
                    {item.icon}
                    {sidebarCollapsed &&
                      item.id === 'diagnostics' &&
                      diagnostics.issues.length > 0 && (
                        <span className="hidden lg:block absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-500" />
                      )}
                    {sidebarCollapsed &&
                      item.id === 'rekap' &&
                      pendingRemedialCount > 0 && (
                        <span className="hidden lg:block absolute -top-1 -right-1 h-2 w-2 rounded-full bg-amber-500" />
                      )}
                  </span>
                  <span className={`truncate whitespace-nowrap flex-1 text-left ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                    {item.label}
                  </span>
                  {!sidebarCollapsed && item.id === 'rekap' && pendingRemedialCount > 0 && (
                    <span className="inline-flex items-center justify-center rounded-md bg-amber-500 px-2 py-0.5 text-xs font-mono font-bold text-slate-950 shrink-0">
                      {pendingRemedialCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Bottom Profile & Actions */}
        <div className="border-t border-slate-200 p-2.5 space-y-2">
          {!sidebarCollapsed && (
            <div className="px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 mb-1">
              <p className="text-sm font-bold text-slate-900 truncate">
                {currentUser.fullName}
              </p>
              <p className="text-xs font-medium text-slate-700 truncate">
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
            className={`w-full flex items-center gap-2.5 rounded-xl border border-blue-200 bg-blue-50 text-sm font-semibold text-[#0B3B8C] hover:bg-blue-100 cursor-pointer ${
              sidebarCollapsed ? 'lg:justify-center lg:px-0 lg:h-11 px-3 py-2.5' : 'px-3 py-2.5'
            }`}
          >
            <Database className="h-4 w-4 shrink-0" />
            <span className={`whitespace-nowrap truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              Backup Data
            </span>
            {pendingVaultMissingCount > 0 && (
              <span
                className={`h-2.5 w-2.5 rounded-full bg-amber-500 shrink-0 ${
                  sidebarCollapsed ? 'lg:hidden' : 'ml-auto'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={onLogout}
            title="Keluar Portal"
            className={`w-full flex items-center gap-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer ${
              sidebarCollapsed ? 'lg:justify-center lg:px-0 lg:h-11 px-3 py-2.5' : 'px-3 py-2.5'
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
        <header className="min-h-[64px] bg-white border-b-2 border-[#0B3B8C]/15 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Buka menu navigasi"
              className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 text-slate-800 hover:bg-slate-100"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <span className="font-display text-base sm:text-lg font-bold text-slate-900 truncate block">
                {navItems.find((n) => n.id === activeTab)?.label || 'Dasbor Staf'}
              </span>
              <span className="text-xs sm:text-sm font-semibold text-[#0B3B8C] truncate block">
                {getAssessmentTitle(settings.activeSemester)} · TA {settings.activeAcademicYear}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="hidden sm:block text-right">
              <p className="text-sm font-bold text-slate-900 truncate max-w-[240px]">
                {currentUser.fullName}
              </p>
              <p className="text-xs font-medium text-slate-700 truncate max-w-[260px]">
                {isAdmin ? 'Admin / Pengembang' : `Guru · ${currentUser.subjects.join(', ')}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs sm:text-sm font-semibold text-[#0B3B8C]"
            >
              <Database className="h-4 w-4" /> Backup
            </button>
          </div>
        </header>

      {/* Serverless Temporary Storage Notice (shown on Vercel only when Upstash Redis is not yet connected) */}
      {serverMeta?.isServerless && serverMeta?.hasPersistentStorage === false && (
        <div className="max-w-7xl mx-auto w-full px-3 sm:px-6 pt-3 sm:pt-4">
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0 flex-1">
              <p className="font-bold">
                Vercel masih memakai penyimpanan sementara (/tmp) — Database Cloud belum terhubung
              </p>
              <p className="text-xs sm:text-sm text-amber-900">
                Tanpa database cloud, data yang baru dihapus atau ditambah bisa muncul kembali saat server Vercel berpindah kontainer. Hubungkan Upstash Redis gratis (2 klik di Vercel Storage) agar penghapusan &amp; perubahan permanen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBackupModalOpen(true)}
              className="rounded-lg bg-amber-800 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-amber-900 shrink-0 cursor-pointer"
            >
              Lihat Panduan Hubungkan
            </button>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="max-w-7xl mx-auto w-full px-3 sm:px-6 pt-3 sm:pt-4">
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between gap-3 ${
              toast.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            <span className="min-w-0 flex-1">{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="text-xs underline shrink-0">
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* Active Token Quick Bar (Manual Refresh — No Auto-Expiry Timer) */}
      {tokens.some((tk) => tk.isActive) && (
        <div className="max-w-7xl mx-auto w-full px-3 sm:px-6 pt-3 sm:pt-4">
          <div className="bg-slate-900 text-white rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-sky-300 shrink-0">
              <KeyRound className="h-4 w-4" />
              <span>Token Aktif (Segarkan manual oleh Admin/Guru):</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tokens
                .filter((tk) => tk.isActive)
                .map((tk) => {
                  const classLabel = getTokenClasses(tk).join(', ');
                  return (
                    <button
                      key={tk.id}
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(tk.token);
                        showToast('ok', `Token ${tk.token} (${tk.subject} · ${classLabel}) disalin.`);
                      }}
                      title="Klik untuk menyalin token"
                      className="inline-flex items-center gap-2 rounded-lg bg-slate-800 border border-slate-700 hover:border-sky-500 px-3 py-1.5 text-sm cursor-pointer transition-colors"
                    >
                      <span className="text-slate-200">
                        {tk.subject} ({classLabel})
                      </span>
                      <span className="font-mono font-bold tracking-wider text-white text-base">
                        {tk.token}
                      </span>
                    </button>
                  );
                })}
              <button
                type="button"
                disabled={regeneratingAllTokens}
                onClick={handleRegenerateAllTokens}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 px-3 py-1.5 text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${regeneratingAllTokens ? 'animate-spin' : ''}`} />
                Refresh Token
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Teacher Scope Info Banner */}
      {!isAdmin && (
        <div className="max-w-7xl mx-auto w-full px-3 sm:px-6 pt-3 sm:pt-4 space-y-3">
          <div className="bg-white border border-slate-200 rounded-xl px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-slate-700 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-bold text-slate-900">Ruang Lingkup Tugas (Sinkron Admin):</span>
              <span>Mapel: <strong className="text-slate-900">{currentUser.subjects.join(', ') || 'Belum ditentukan'}</strong></span>
              <span aria-hidden="true">·</span>
              <span>Kelas: <strong className="text-slate-900">{currentUser.classes.join(', ') || 'Belum ditentukan'}</strong></span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => openManageModal('subjects')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas &amp; Mata Pelajaran
              </button>
              <button
                type="button"
                onClick={loadAllData}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-sky-800 hover:underline"
              >
                <RefreshCw className="h-4 w-4" /> Segarkan Data
              </button>
            </div>
          </div>

          {pendingRemedialCount > 0 && (
            <div className="rounded-xl border-2 border-amber-400 bg-amber-50 px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
              <div className="space-y-0.5 min-w-0 flex-1">
                <p className="text-sm sm:text-base font-bold text-amber-950">
                  Ada {pendingRemedialCount} Permintaan Remedial Siswa Menunggu Persetujuan Anda
                </p>
                <p className="text-xs sm:text-sm text-amber-900">
                  Murid tidak dapat mengerjakan tes remedial sebelum Anda (Guru Mata Pelajaran) menyetujuinya.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRekapRequestedSubTab({ tab: 'remedial', seq: Date.now() });
                  setActiveTab('rekap');
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 shrink-0 cursor-pointer"
              >
                Tinjau Permintaan Remedial
              </button>
            </div>
          )}
        </div>
      )}

      <main className="flex-1 max-w-7xl mx-auto w-full p-3 sm:p-6 space-y-5 sm:space-y-6">
        {/* ACTIVE SEMESTER & ACADEMIC YEAR CONTROL BAR */}
        <section className="bg-white border-2 border-[#0B3B8C]/20 rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-xs">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <span className="h-10 w-10 rounded-xl bg-gradient-to-br from-[#0B3B8C] to-[#4A3880] text-[#F5B800] flex items-center justify-center shrink-0">
              <Calendar className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-wider text-[#4A3880]">
                Periode Asesmen Berjalan
              </p>
              <p className="font-display text-base sm:text-lg font-bold text-slate-900">
                {getAssessmentTitle(settings.activeSemester)} · Tahun Ajaran {settings.activeAcademicYear}
              </p>
              <p className="text-xs sm:text-sm text-slate-600">
                Semua soal yang sudah ada tersimpan di Semester Ganjil. Ganti ke Semester Genap saat mulai mengunggah &amp; menjalankan Asesmen Sumatif Akhir Tahun.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div>
              <label className="sr-only" htmlFor="active-semester-select">Semester Berjalan</label>
              <select
                id="active-semester-select"
                disabled={savingSettings}
                value={settings.activeSemester}
                onChange={(e) => handleSaveSettings({ activeSemester: normalizeSemester(e.target.value) })}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm sm:text-base font-semibold text-slate-900 cursor-pointer disabled:opacity-60"
              >
                <option value="Ganjil">Semester Ganjil (ASAS)</option>
                <option value="Genap">Semester Genap (ASAT)</option>
              </select>
            </div>

            <div>
              <label className="sr-only" htmlFor="active-year-select">Tahun Ajaran Berjalan</label>
              <select
                id="active-year-select"
                disabled={savingSettings}
                value={settings.activeAcademicYear}
                onChange={(e) => handleSaveSettings({ activeAcademicYear: e.target.value })}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm sm:text-base font-semibold text-slate-900 cursor-pointer disabled:opacity-60"
              >
                {availableAcademicYears.map((y) => (
                  <option key={y} value={y}>
                    TA {y}
                  </option>
                ))}
              </select>
            </div>

            {showAddAcademicYear ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newAcademicYearInput}
                  onChange={(e) => setNewAcademicYearInput(e.target.value)}
                  placeholder="cth: 2027/2028"
                  className="w-32 rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900 bg-white"
                />
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => {
                    const yr = newAcademicYearInput.trim();
                    if (!yr) return;
                    const nextYears = Array.from(new Set([...availableAcademicYears, yr]));
                    handleSaveSettings({ activeAcademicYear: yr, academicYears: nextYears });
                    setNewAcademicYearInput('');
                    setShowAddAcademicYear(false);
                  }}
                  className="rounded-lg bg-[#0B3B8C] px-3 py-2 text-sm font-semibold text-white hover:bg-[#082D6B] cursor-pointer"
                >
                  Simpan
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAddAcademicYear(false);
                    setNewAcademicYearInput('');
                  }}
                  className="rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowAddAcademicYear(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="h-4 w-4 text-[#0B3B8C]" /> Tahun Ajaran
              </button>
            )}
          </div>
        </section>

        {/* 1. DATA GURU (ADMIN ONLY) */}
        {activeTab === 'teachers' && isAdmin && (() => {
          const visibleIds = filteredSortedTeachers.map((t) => t.id);
          const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedTeacherIds.includes(id));
          return (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">Manajemen Data Guru</h1>
                  <p className="text-sm sm:text-base text-slate-700 mt-1">
                    Tetapkan lebih dari 1 mata pelajaran dan lebih dari 1 kelas per guru, aktif/nonaktif akun, atau reset password ke Guru123.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => openManageModal('classes')}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas ({classList.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => openManageModal('subjects')}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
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

              {/* Filter, Search, Sort & Bulk Delete Bar */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
                    <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={teacherSearch}
                      onChange={(e) => setTeacherSearch(e.target.value)}
                      placeholder="Cari nama guru atau username..."
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm sm:text-base text-slate-900 min-h-[42px]"
                    />
                  </div>
                  <select
                    value={teacherSubjectFilter}
                    onChange={(e) => setTeacherSubjectFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Mapel</option>
                    {availableSubjects.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select
                    value={teacherClassFilter}
                    onChange={(e) => setTeacherClassFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Kelas</option>
                    {availableClasses.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  <select
                    value={teacherStatusFilter}
                    onChange={(e) => setTeacherStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="all">Semua Status</option>
                    <option value="active">Aktif</option>
                    <option value="inactive">Nonaktif</option>
                  </select>
                  <select
                    value={teacherSortBy}
                    onChange={(e) => setTeacherSortBy(e.target.value as 'name_asc' | 'name_desc' | 'status')}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="name_asc">Urut: Nama A–Z</option>
                    <option value="name_desc">Urut: Nama Z–A</option>
                    <option value="status">Urut: Status Aktif</option>
                  </select>
                </div>

                {selectedTeacherIds.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5">
                    <span className="text-sm font-semibold text-red-900">
                      {selectedTeacherIds.length} guru dipilih
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedTeacherIds([])}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                      >
                        Batal Pilih
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBulkDeleteModal({
                            kind: 'teachers',
                            ids: selectedTeacherIds,
                            label: `${selectedTeacherIds.length} akun guru beserta soal & tokennya`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-red-800"
                      >
                        <Trash2 className="h-4 w-4" /> Hapus Terpilih ({selectedTeacherIds.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm sm:text-base">
                    <thead className="bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-3 w-10 text-center">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTeacherIds(Array.from(new Set([...selectedTeacherIds, ...visibleIds])));
                              } else {
                                setSelectedTeacherIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                              }
                            }}
                            aria-label="Pilih semua guru"
                            className="rounded border-slate-300"
                          />
                        </th>
                        <th className="px-4 py-3 text-left">Nama Lengkap</th>
                        <th className="px-4 py-3 text-left">Username</th>
                        <th className="px-4 py-3 text-left">Mata Pelajaran Diampu</th>
                        <th className="px-4 py-3 text-left">Kelas Diampu</th>
                        <th className="px-4 py-3 text-left">Status</th>
                        <th className="px-4 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSortedTeachers.map((t) => {
                        const isChecked = selectedTeacherIds.includes(t.id);
                        return (
                          <tr key={t.id} className={`hover:bg-slate-50 ${isChecked ? 'bg-sky-50/60' : ''}`}>
                            <td className="px-3 py-3 text-center">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  setSelectedTeacherIds((prev) =>
                                    e.target.checked
                                      ? [...prev, t.id]
                                      : prev.filter((id) => id !== t.id)
                                  );
                                }}
                                aria-label={`Pilih ${t.fullName}`}
                                className="rounded border-slate-300"
                              />
                            </td>
                            <td className="px-4 py-3 font-semibold text-slate-900">{t.fullName}</td>
                            <td className="px-4 py-3 font-mono text-sm text-slate-800">{t.username}</td>
                            <td className="px-4 py-3 text-sm text-slate-800">
                              {t.subjects.join(' · ') || '-'}
                            </td>
                            <td className="px-4 py-3 text-sm text-slate-800">
                              {t.classes.join(' · ') || '-'}
                            </td>
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => handleToggleActive(t)}
                                className={`inline-flex items-center gap-1 text-sm font-semibold ${
                                  t.isActive ? 'text-emerald-700' : 'text-red-700'
                                }`}
                              >
                                {t.isActive ? (
                                  <>
                                    <UserCheck className="h-4 w-4" /> Aktif
                                  </>
                                ) : (
                                  <>
                                    <UserX className="h-4 w-4" /> Nonaktif
                                  </>
                                )}
                              </button>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditUserModal(t)}
                                  className="px-3 py-1.5 rounded border border-slate-300 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleResetPassword(t)}
                                  title="Reset Password ke Guru123"
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-300 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> Guru123
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(deletingIds[t.id])}
                                  onClick={() => handleDeleteUser(t)}
                                  className="p-2 rounded border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50"
                                  title="Hapus Guru"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredSortedTeachers.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-base text-slate-600">
                            Tidak ada data guru sesuai filter atau pencarian.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          );
        })()}

        {/* 2. DATA MURID (ADMIN & GURU) */}
        {activeTab === 'students' && (() => {
          const visibleIds = filteredSortedStudents.map((s) => s.id);
          const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedStudentIds.includes(id));
          return (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">Data Murid Per Kelas &amp; Pindah Kelas</h1>
                  <p className="text-sm sm:text-base text-slate-700 mt-1">
                    Kelola akun murid SMAN 1 Batudaa Pantai ({students.length} murid), pindahkan kelas siswa, atau hapus massal.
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

              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
                    <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      placeholder="Cari nama murid, kelas, atau username..."
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm sm:text-base text-slate-900 min-h-[42px]"
                    />
                  </div>
                  <select
                    value={studentClassFilter}
                    onChange={(e) => setStudentClassFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Kelas ({students.length} Murid)</option>
                    {availableClasses.map((c) => (
                      <option key={c} value={c}>
                        Kelas {c} ({students.filter((st) => st.classes.includes(c)).length})
                      </option>
                    ))}
                  </select>
                  <select
                    value={studentStatusFilter}
                    onChange={(e) => setStudentStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="all">Semua Status</option>
                    <option value="active">Aktif</option>
                    <option value="inactive">Nonaktif</option>
                  </select>
                  <select
                    value={studentSortBy}
                    onChange={(e) =>
                      setStudentSortBy(e.target.value as 'name_asc' | 'name_desc' | 'class' | 'username')
                    }
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="class">Urut: Kelas lalu Nama</option>
                    <option value="name_asc">Urut: Nama A–Z</option>
                    <option value="name_desc">Urut: Nama Z–A</option>
                    <option value="username">Urut: Username</option>
                  </select>
                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => {
                        const list = filteredSortedStudents;
                        if (list.length === 0) {
                          showToast('err', 'Tidak ada data murid untuk diunduh.');
                          return;
                        }
                        const scope = studentClassFilter ? `Kelas ${studentClassFilter}` : 'Semua Kelas';
                        downloadStudentLoginCardsPdf(list, scope);
                        showToast('ok', `Kartu login PDF untuk ${list.length} murid berhasil diunduh.`);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-sky-800"
                    >
                      <CreditCard className="h-4 w-4" /> Kartu Login PDF ({filteredSortedStudents.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const list = filteredSortedStudents;
                        if (list.length === 0) {
                          showToast('err', 'Tidak ada data murid untuk diunduh.');
                          return;
                        }
                        const scope = studentClassFilter ? `Kelas ${studentClassFilter}` : 'Semua Kelas';
                        downloadStudentAccountsExcel(list, scope);
                        showToast('ok', `File Excel akun untuk ${list.length} murid berhasil diunduh.`);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-800"
                    >
                      <FileSpreadsheet className="h-4 w-4" /> Excel Akun ({filteredSortedStudents.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const list = filteredSortedStudents;
                        const tsv = [
                          'Nama Lengkap\tKelas\tUsername\tPassword Default',
                          ...list.map((u) => `${u.fullName}\t${u.classes.join(', ')}\t${u.username}\tMurid123`),
                        ].join('\n');
                        navigator.clipboard?.writeText(tsv);
                        showToast('ok', `${list.length} akun murid disalin ke clipboard (siap tempel ke Excel).`);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      <Copy className="h-4 w-4" /> Salin ({filteredSortedStudents.length})
                    </button>
                  </div>
                </div>

                {selectedStudentIds.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5">
                    <span className="text-sm font-semibold text-sky-950">
                      {selectedStudentIds.length} murid dipilih
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedStudentIds([])}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                      >
                        Batal Pilih
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const picked = students
                            .filter((st) => selectedStudentIds.includes(st.id))
                            .sort((a, b) =>
                              (a.classes[0] || '').localeCompare(b.classes[0] || '', 'id') ||
                              a.fullName.localeCompare(b.fullName, 'id')
                            );
                          downloadStudentLoginCardsPdf(picked, `${picked.length} Murid Terpilih`);
                          showToast('ok', `Kartu login PDF untuk ${picked.length} murid terpilih berhasil diunduh.`);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-sky-900 hover:bg-sky-100"
                      >
                        <CreditCard className="h-4 w-4" /> Kartu PDF ({selectedStudentIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const picked = students
                            .filter((st) => selectedStudentIds.includes(st.id))
                            .sort((a, b) =>
                              (a.classes[0] || '').localeCompare(b.classes[0] || '', 'id') ||
                              a.fullName.localeCompare(b.fullName, 'id')
                            );
                          downloadStudentAccountsExcel(picked, `${picked.length} Murid Terpilih`);
                          showToast('ok', `Excel akun untuk ${picked.length} murid terpilih berhasil diunduh.`);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs sm:text-sm font-semibold text-emerald-900 hover:bg-emerald-50"
                      >
                        <FileSpreadsheet className="h-4 w-4" /> Excel ({selectedStudentIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMoveStudentsModal({
                            ids: selectedStudentIds,
                            targetClass: availableClasses[0] || DEFAULT_CLASSES[0] || 'XA',
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-white hover:bg-sky-800"
                      >
                        <ArrowRightLeft className="h-4 w-4" /> Pindah Kelas ({selectedStudentIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBulkDeleteModal({
                            kind: 'students',
                            ids: selectedStudentIds,
                            label: `${selectedStudentIds.length} data murid`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-white hover:bg-red-800"
                      >
                        <Trash2 className="h-4 w-4" /> Hapus Terpilih ({selectedStudentIds.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm sm:text-base">
                    <thead className="bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-3 w-10 text-center">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedStudentIds(Array.from(new Set([...selectedStudentIds, ...visibleIds])));
                              } else {
                                setSelectedStudentIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                              }
                            }}
                            aria-label="Pilih semua murid yang tampil"
                            className="rounded border-slate-300"
                          />
                        </th>
                        <th className="px-4 py-3 text-left">Nama Lengkap</th>
                        <th className="px-4 py-3 text-left">Kelas</th>
                        <th className="px-4 py-3 text-left">Username Murid</th>
                        <th className="px-4 py-3 text-left">Password Default</th>
                        <th className="px-4 py-3 text-left">Status</th>
                        <th className="px-4 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredSortedStudents.map((s) => {
                        const isChecked = selectedStudentIds.includes(s.id);
                        return (
                          <tr key={s.id} className={`hover:bg-slate-50 ${isChecked ? 'bg-sky-50/60' : ''}`}>
                            <td className="px-3 py-3 text-center">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  setSelectedStudentIds((prev) =>
                                    e.target.checked
                                      ? [...prev, s.id]
                                      : prev.filter((id) => id !== s.id)
                                  );
                                }}
                                aria-label={`Pilih ${s.fullName}`}
                                className="rounded border-slate-300"
                              />
                            </td>
                            <td className="px-4 py-3 font-semibold text-slate-900">{s.fullName}</td>
                            <td className="px-4 py-3">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded bg-slate-100 text-xs sm:text-sm font-semibold text-slate-900">
                                {s.classes.join(', ') || '-'}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <div className="inline-flex items-center gap-2">
                                <span className="font-mono text-sm font-bold text-slate-900">{s.username}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(s.username);
                                    showToast('ok', `Username ${s.username} disalin.`);
                                  }}
                                  className="text-slate-600 hover:text-slate-900"
                                  title="Salin Username"
                                >
                                  <Copy className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-sm text-slate-700">Murid123</td>
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => handleToggleActive(s)}
                                className={`inline-flex items-center gap-1 text-sm font-semibold ${
                                  s.isActive ? 'text-emerald-700' : 'text-red-700'
                                }`}
                              >
                                {s.isActive ? (
                                  <>
                                    <UserCheck className="h-4 w-4" /> Aktif
                                  </>
                                ) : (
                                  <>
                                    <UserX className="h-4 w-4" /> Nonaktif
                                  </>
                                )}
                              </button>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMoveStudentsModal({
                                      ids: [s.id],
                                      targetClass:
                                        availableClasses.find((c) => !s.classes.includes(c)) ||
                                        s.classes[0] ||
                                        DEFAULT_CLASSES[0] ||
                                        'XA',
                                      singleName: s.fullName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-sky-200 bg-sky-50 text-xs sm:text-sm font-medium text-sky-900 hover:bg-sky-100"
                                  title="Pindah Kelas Murid"
                                >
                                  <ArrowRightLeft className="h-3.5 w-3.5" /> Pindah Kelas
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditUserModal(s)}
                                  className="px-2.5 py-1.5 rounded border border-slate-300 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleResetPassword(s)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-100"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> Murid123
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(deletingIds[s.id])}
                                  onClick={() => handleDeleteUser(s)}
                                  className="p-2 rounded border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50"
                                  title="Hapus Murid"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredSortedStudents.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-base text-slate-600">
                            Tidak ada data murid sesuai filter atau pencarian.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          );
        })()}

        {/* 3. DATA TOKEN MANUAL REFRESH & DURASI PER TES */}
        {activeTab === 'tokens' && (() => {
          const visibleIds = filteredSortedTokens.map((tk) => tk.id);
          const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedTokenIds.includes(id));
          return (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
                    Token Akses &amp; Durasi Tes Mata Pelajaran
                  </h1>
                  <p className="text-sm sm:text-base text-slate-700 mt-1">
                    Token <strong>tidak kedaluwarsa otomatis</strong> dan tetap aktif sampai Anda klik tombol <strong>Refresh Token</strong> secara manual. Durasi tes berlaku untuk timer pengerjaan siswa.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={regeneratingAllTokens || tokens.length === 0}
                    onClick={handleRegenerateAllTokens}
                    className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`h-4 w-4 ${regeneratingAllTokens ? 'animate-spin' : ''}`} /> Refresh Semua Token
                  </button>
                  <button
                    type="button"
                    onClick={() => openManageModal('subjects')}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <FolderKanban className="h-4 w-4 text-sky-700" /> Kelola Kelas &amp; Mapel
                  </button>
                </div>
              </div>

              <form
                onSubmit={handleGenerateToken}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-end gap-4"
              >
                <div className="w-full sm:w-52">
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">Mata Pelajaran</label>
                  <select
                    value={tokenSubject}
                    onChange={(e) => setTokenSubject(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base bg-white text-slate-900"
                  >
                    {availableSubjects.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-full sm:w-44">
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">Semester</label>
                  <select
                    value={tokenSemester}
                    onChange={(e) => setTokenSemester(normalizeSemester(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base bg-white text-slate-900"
                  >
                    <option value="Ganjil">Ganjil (ASAS)</option>
                    <option value="Genap">Genap (ASAT)</option>
                  </select>
                </div>
                <div className="w-full sm:w-40">
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">Tahun Ajaran</label>
                  <select
                    value={tokenAcademicYear}
                    onChange={(e) => setTokenAcademicYear(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base bg-white text-slate-900"
                  >
                    {availableAcademicYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex-1 min-w-[230px]">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-sm font-semibold text-slate-800">
                      Kelas yang Dapat Memakai Token (Pilih 1 atau lebih)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setTokenClasses(
                          tokenClasses.length === availableClasses.length ? [availableClasses[0]].filter(Boolean) : [...availableClasses]
                        )
                      }
                      className="text-xs sm:text-sm font-semibold text-sky-800 hover:underline"
                    >
                      {tokenClasses.length === availableClasses.length ? 'Pilih 1 Saja' : 'Pilih Semua'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {availableClasses.map((c) => {
                      const active = tokenClasses.includes(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() => {
                            setTokenClasses((prev) => {
                              if (prev.includes(c)) {
                                if (prev.length === 1) return prev;
                                return prev.filter((item) => item !== c);
                              }
                              return [...prev, c];
                            });
                          }}
                          className={`px-3.5 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                            active
                              ? 'bg-[#0B3B8C] border-[#0B3B8C] text-white'
                              : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                          }`}
                        >
                          {active ? `✓ ${c}` : c}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="w-40">
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                    Durasi Tes (Menit)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={300}
                    required
                    value={tokenDurationMinutes}
                    onChange={(e) => setTokenDurationMinutes(Number(e.target.value) || 60)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-base font-mono tabular-nums bg-white text-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#0B3B8C] px-5 py-2.5 text-sm sm:text-base font-semibold text-white hover:bg-[#082D6B] whitespace-nowrap shrink-0"
                >
                  <KeyRound className="h-4 w-4" /> Buat / Perbarui Token
                </button>
              </form>

              {/* Filter, Search, Sort & Bulk Delete Tokens */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
                    <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={tokenSearch}
                      onChange={(e) => setTokenSearch(e.target.value)}
                      placeholder="Cari kode token, mapel, atau kelas..."
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm sm:text-base text-slate-900 min-h-[42px]"
                    />
                  </div>
                  <select
                    value={tokenSubjectFilter}
                    onChange={(e) => setTokenSubjectFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Mapel</option>
                    {availableSubjects.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select
                    value={tokenClassFilter}
                    onChange={(e) => setTokenClassFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Kelas</option>
                    {availableClasses.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  <select
                    value={tokenSemesterFilter}
                    onChange={(e) => setTokenSemesterFilter(e.target.value as '' | SemesterType)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Semester</option>
                    <option value="Ganjil">Semester Ganjil</option>
                    <option value="Genap">Semester Genap</option>
                  </select>
                  <select
                    value={tokenAcademicYearFilter}
                    onChange={(e) => setTokenAcademicYearFilter(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="">Semua Tahun Ajaran</option>
                    {availableAcademicYears.map((y) => (
                      <option key={y} value={y}>TA {y}</option>
                    ))}
                  </select>
                  <select
                    value={tokenStatusFilter}
                    onChange={(e) => setTokenStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="all">Semua Status</option>
                    <option value="active">Aktif</option>
                    <option value="inactive">Nonaktif</option>
                  </select>
                  <select
                    value={tokenSortBy}
                    onChange={(e) =>
                      setTokenSortBy(
                        e.target.value as 'subject_asc' | 'class_asc' | 'questions_desc' | 'status'
                      )
                    }
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base bg-white text-slate-800 min-h-[42px]"
                  >
                    <option value="subject_asc">Urut: Mapel A–Z</option>
                    <option value="class_asc">Urut: Kelas</option>
                    <option value="questions_desc">Urut: Jumlah Soal Terbanyak</option>
                    <option value="status">Urut: Status Aktif</option>
                  </select>
                  {visibleIds.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800 px-2">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedTokenIds(Array.from(new Set([...selectedTokenIds, ...visibleIds])));
                          } else {
                            setSelectedTokenIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
                          }
                        }}
                        className="rounded border-slate-300"
                      />
                      Pilih Semua ({visibleIds.length})
                    </label>
                  )}
                </div>

                {selectedTokenIds.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5">
                    <span className="text-sm font-semibold text-red-900">
                      {selectedTokenIds.length} token dipilih
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedTokenIds([])}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                      >
                        Batal Pilih
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBulkDeleteModal({
                            kind: 'tokens',
                            ids: selectedTokenIds,
                            label: `${selectedTokenIds.length} token ujian`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-red-800"
                      >
                        <Trash2 className="h-4 w-4" /> Hapus Terpilih ({selectedTokenIds.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredSortedTokens.map((tk) => {
                  const tkClasses = getTokenClasses(tk);
                  const isEditingDur = editingTokenDurId === tk.id;
                  const isEditingClasses = editingTokenClassesId === tk.id;
                  const isChecked = selectedTokenIds.includes(tk.id);

                  return (
                    <div
                      key={tk.id}
                      className={`bg-white border rounded-xl p-5 space-y-3.5 ${
                        isChecked ? 'border-sky-400 ring-1 ring-sky-200' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              setSelectedTokenIds((prev) =>
                                e.target.checked
                                  ? [...prev, tk.id]
                                  : prev.filter((id) => id !== tk.id)
                              );
                            }}
                            aria-label={`Pilih token ${tk.token}`}
                            className="mt-1.5 rounded border-slate-300"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                              <span className="inline-flex items-center rounded bg-[#0B3B8C]/10 px-2 py-0.5 text-xs font-bold text-[#0B3B8C]">
                                Sem {tk.semester || DEFAULT_SEMESTER} · {tk.academicYear || DEFAULT_ACADEMIC_YEAR}
                              </span>
                            </div>
                            <p className="text-sm font-semibold text-slate-700">
                              {tk.subject} · Kelas {tkClasses.join(', ')}
                            </p>
                            <p className="font-mono text-3xl sm:text-4xl font-bold tracking-wider text-slate-900 mt-1">
                              {tk.token}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(tk.token);
                            showToast('ok', `Token ${tk.token} disalin.`);
                          }}
                          className="p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 shrink-0"
                          title="Salin Token"
                        >
                          <Copy className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-sm space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-700 font-medium">Kelas Pemakai Token</span>
                          {!isEditingClasses && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTokenClassesId(tk.id);
                                setEditingTokenClassesValues(tkClasses);
                              }}
                              className="inline-flex items-center gap-1.5 font-semibold text-sky-800 hover:underline"
                              title="Pilih 1 atau lebih kelas untuk token ini"
                            >
                              {tkClasses.join(', ')} <Edit3 className="h-3.5 w-3.5 text-slate-600" />
                            </button>
                          )}
                        </div>
                        {isEditingClasses && (
                          <div className="pt-1.5 space-y-2 border-t border-slate-200/80">
                            <div className="flex flex-wrap gap-1.5">
                              {availableClasses.map((c) => {
                                const selected = editingTokenClassesValues.includes(c);
                                return (
                                  <button
                                    key={c}
                                    type="button"
                                    onClick={() =>
                                      setEditingTokenClassesValues((prev) =>
                                        prev.includes(c)
                                          ? prev.length === 1
                                            ? prev
                                            : prev.filter((item) => item !== c)
                                          : [...prev, c]
                                      )
                                    }
                                    className={`px-2.5 py-1 rounded text-xs font-semibold border ${
                                      selected
                                        ? 'bg-slate-900 border-slate-900 text-white'
                                        : 'bg-white border-slate-300 text-slate-800'
                                    }`}
                                  >
                                    {selected ? `✓ ${c}` : c}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingTokenClassesId(null)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                              >
                                Batal
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (editingTokenClassesValues.length === 0) return;
                                  try {
                                    await apiFetch(`/api/tokens/${tk.id}/classes`, token, {
                                      method: 'PUT',
                                      body: JSON.stringify({ targetClasses: editingTokenClassesValues }),
                                    });
                                    setEditingTokenClassesId(null);
                                    showToast(
                                      'ok',
                                      `Kelas token ${tk.subject} diperbarui ke: ${editingTokenClassesValues.join(', ')}.`
                                    );
                                    await loadAllData();
                                  } catch (err) {
                                    showToast(
                                      'err',
                                      err instanceof Error ? err.message : 'Gagal mengubah kelas token.'
                                    );
                                  }
                                }}
                                className="rounded bg-sky-700 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-800"
                              >
                                Simpan Kelas
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="flex items-center justify-between pt-1.5 border-t border-slate-200/80">
                          <span className="text-slate-700 font-medium">Mode Token</span>
                          <span className={tk.isActive ? 'font-semibold text-emerald-800' : 'font-semibold text-slate-600'}>
                            {tk.isActive ? 'Aktif · Tanpa Timer' : 'Nonaktif'}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/80">
                          <span className="text-slate-700 font-medium">Durasi Pengerjaan Siswa</span>
                          {isEditingDur ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={1}
                                max={300}
                                value={editingTokenDurValue}
                                onChange={(e) => setEditingTokenDurValue(Number(e.target.value) || 60)}
                                className="w-16 rounded border border-sky-400 px-2 py-1 text-sm font-mono bg-white"
                              />
                              <span className="text-xs font-medium text-slate-700">mnt</span>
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
                                    showToast(
                                      'ok',
                                      `Durasi tes ${tk.subject} (${tkClasses.join(', ')}) diatur menjadi ${safeDur} menit.`
                                    );
                                    await loadAllData();
                                  } catch (err) {
                                    showToast('err', err instanceof Error ? err.message : 'Gagal mengubah durasi tes.');
                                  }
                                }}
                                className="rounded bg-sky-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-800"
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
                              className="inline-flex items-center gap-1.5 font-mono font-bold text-slate-900 hover:text-sky-700"
                              title="Klik untuk ubah durasi tes"
                            >
                              {tk.durationMinutes || 60} Menit <Edit3 className="h-3.5 w-3.5 text-slate-600" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-sm border-t border-slate-200 pt-3">
                        <span className="text-slate-700">
                          Bank Soal: <strong className="font-mono text-slate-900">{tk.questionCount ?? 0}</strong> butir
                        </span>
                        <span className={tk.isActive ? 'font-semibold text-emerald-800' : 'font-semibold text-red-700'}>
                          {tk.isActive ? 'Siap Digunakan' : 'Nonaktif'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/tokens/${tk.id}/toggle`, token, { method: 'PUT' });
                            loadAllData();
                          }}
                          className="flex-1 rounded-lg border border-slate-300 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                        >
                          {tk.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/tokens/${tk.id}/regenerate`, token, { method: 'POST' });
                            showToast(
                              'ok',
                              `Token ${tk.subject} (${tkClasses.join(', ')}) berhasil di-refresh.`
                            );
                            loadAllData();
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 py-2 text-sm font-semibold text-white hover:bg-slate-800"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Refresh Token
                        </button>
                      </div>
                    </div>
                  );
                })}
                {filteredSortedTokens.length === 0 && (
                  <div className="col-span-full bg-white border border-slate-200 rounded-xl p-10 text-center text-base text-slate-700">
                    Tidak ada token sesuai filter atau pencarian.
                  </div>
                )}
              </div>
            </section>
          );
        })()}

        {/* 4. BANK SOAL DIKELOMPOKKAN PER MATA PELAJARAN (ADMIN & GURU) */}
        {activeTab === 'questions' && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
                  {isAdmin ? 'Data Soal Guru Per Mata Pelajaran' : 'Bank Soal Per Mata Pelajaran'}
                </h1>
                <p className="text-sm sm:text-base text-slate-700 mt-0.5">
                  Soal dikelompokkan berdasarkan mata pelajaran. Klik mata pelajaran untuk melihat, mengedit, menghapus massal, atau memindahkan soal ke mata pelajaran dan kelas lain.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setWordModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-slate-900 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <FileUp className="h-4 w-4 text-sky-700" /> Impor Word (.docx)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingQuestion(null);
                    setQModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" /> Tambah Soal Manual
                </button>
              </div>
            </div>

            {/* Filter, Search, Sort & Bulk Action Bar */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
                  <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={questionSearch}
                    onChange={(e) => setQuestionSearch(e.target.value)}
                    placeholder="Cari isi soal, mapel, atau kelas..."
                    className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm sm:text-base text-slate-900 min-h-[42px]"
                  />
                </div>
                {isAdmin && (
                  <select
                    value={filterTeacherId}
                    onChange={(e) => setFilterTeacherId(e.target.value)}
                    className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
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
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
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
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
                >
                  <option value="">Semua Kelas</option>
                  {availableClasses.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  value={questionTypeFilter}
                  onChange={(e) => setQuestionTypeFilter(e.target.value)}
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
                >
                  <option value="">Semua Tipe</option>
                  {Object.entries(QUESTION_TYPE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  value={questionSemesterFilter}
                  onChange={(e) => setQuestionSemesterFilter(e.target.value as '' | SemesterType)}
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
                >
                  <option value="">Semua Semester</option>
                  <option value="Ganjil">Semester Ganjil</option>
                  <option value="Genap">Semester Genap</option>
                </select>
                <select
                  value={questionAcademicYearFilter}
                  onChange={(e) => setQuestionAcademicYearFilter(e.target.value)}
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
                >
                  <option value="">Semua Tahun Ajaran</option>
                  {availableAcademicYears.map((y) => (
                    <option key={y} value={y}>
                      TA {y}
                    </option>
                  ))}
                </select>
                <select
                  value={questionSortBy}
                  onChange={(e) =>
                    setQuestionSortBy(e.target.value as 'newest' | 'oldest' | 'class' | 'type')
                  }
                  className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white min-h-[42px]"
                >
                  <option value="class">Urut: Kelas</option>
                  <option value="newest">Urut: Terbaru</option>
                  <option value="oldest">Urut: Terlama</option>
                  <option value="type">Urut: Tipe Soal</option>
                </select>
                <span className="text-sm text-slate-700 ml-auto">
                  Total: <strong className="font-mono text-slate-900">{filteredQuestions.length}</strong> soal ·{' '}
                  <strong className="font-mono text-slate-900">{questionsBySubject.length}</strong> mapel
                </span>
              </div>

              {selectedQuestionIds.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5">
                  <span className="text-sm font-semibold text-sky-950">
                    {selectedQuestionIds.length} soal dipilih
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedQuestionIds([])}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                    >
                      Batal Pilih
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAssignClassesModal({
                          ids: selectedQuestionIds,
                          targetClasses: [availableClasses[0]].filter(Boolean),
                          sourceLabel: `${selectedQuestionIds.length} soal terpilih`,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800"
                    >
                      <Users className="h-4 w-4" /> Pilih Kelas Diberikan ({selectedQuestionIds.length})
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setMoveQuestionsModal({
                          ids: selectedQuestionIds,
                          targetSubject: availableSubjects[0] || DEFAULT_SUBJECTS[0],
                          targetClasses: [],
                          sourceLabel: `${selectedQuestionIds.length} soal terpilih`,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-sky-800"
                    >
                      <ArrowRightLeft className="h-4 w-4" /> Pindah Mapel / Kelas ({selectedQuestionIds.length})
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setBulkDeleteModal({
                          kind: 'questions',
                          ids: selectedQuestionIds,
                          label: `${selectedQuestionIds.length} butir soal`,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-red-800"
                    >
                      <Trash2 className="h-4 w-4" /> Hapus Terpilih ({selectedQuestionIds.length})
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Subject Folder Cards (Grouped By Subject) */}
            <div className="space-y-4">
              {questionsBySubject.map((group) => {
                const isExpanded = Boolean(expandedSubjects[group.subject]);
                const subjectItemIds = group.items.map((item) => item.id);
                const selectedInSubject = subjectItemIds.filter((id) => selectedQuestionIds.includes(id));
                const allSubjectSelected =
                  subjectItemIds.length > 0 && selectedInSubject.length === subjectItemIds.length;

                return (
                  <div key={group.subject} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSubjects((prev) => ({
                            ...prev,
                            [group.subject]: !isExpanded,
                          }))
                        }
                        className="flex items-start sm:items-center gap-3 text-left min-w-0 flex-1 cursor-pointer"
                      >
                        <span className="h-9 w-9 rounded-xl bg-slate-900 text-white inline-flex items-center justify-center shrink-0">
                          {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                              {group.subject}
                            </h3>
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded bg-sky-100 text-sky-900 text-sm font-mono font-bold">
                              {group.items.length} Soal
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-1.5 text-sm text-slate-700">
                            {group.classBreakdown.map((cb) => (
                              <span
                                key={cb.className}
                                className="inline-flex items-center gap-1 rounded bg-white border border-slate-200 px-2.5 py-0.5 font-medium"
                              >
                                Kelas <strong className="text-slate-900">{cb.className}</strong>: <span className="font-mono">{cb.count}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      </button>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allSubjectSelected}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedQuestionIds(
                                  Array.from(new Set([...selectedQuestionIds, ...subjectItemIds]))
                                );
                              } else {
                                setSelectedQuestionIds((prev) =>
                                  prev.filter((id) => !subjectItemIds.includes(id))
                                );
                              }
                            }}
                            className="rounded border-slate-300"
                          />
                          Pilih Semua ({group.items.length})
                        </label>

                        <button
                          type="button"
                          onClick={() => {
                            const targetIds =
                              selectedInSubject.length > 0 ? selectedInSubject : subjectItemIds;
                            const initialClasses = Array.from(
                              new Set(
                                group.items
                                  .filter((item) => targetIds.includes(item.id))
                                  .flatMap((item) => getQuestionClasses(item))
                              )
                            );
                            setAssignClassesModal({
                              ids: targetIds,
                              targetClasses:
                                initialClasses.length > 0
                                  ? initialClasses
                                  : [availableClasses[0]].filter(Boolean),
                              sourceLabel:
                                selectedInSubject.length > 0
                                  ? `${selectedInSubject.length} soal terpilih di ${group.subject}`
                                  : `Seluruh ${group.items.length} soal di mapel ${group.subject}`,
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-900 hover:bg-emerald-100"
                        >
                          <Users className="h-4 w-4" /> Pilih Kelas Diberikan
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setMoveQuestionsModal({
                              ids: selectedInSubject.length > 0 ? selectedInSubject : subjectItemIds,
                              targetSubject:
                                availableSubjects.find((s) => s !== group.subject) || group.subject,
                              targetClasses: [],
                              sourceLabel:
                                selectedInSubject.length > 0
                                  ? `${selectedInSubject.length} soal terpilih di ${group.subject}`
                                  : `Seluruh ${group.items.length} soal di mapel ${group.subject}`,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-sm font-semibold text-sky-900 hover:bg-sky-100"
                        >
                          <ArrowRightLeft className="h-4 w-4" /> Pindah Mapel / Kelas
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSubjects((prev) => ({
                              ...prev,
                              [group.subject]: !isExpanded,
                            }))
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-slate-800"
                        >
                          {isExpanded ? 'Tutup Soal' : `Lihat Soal (${group.items.length})`}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="p-4 space-y-4 bg-slate-50/30">
                        {group.items.map((q, idx) => {
                          const isChecked = selectedQuestionIds.includes(q.id);
                          const qClasses = getQuestionClasses(q);
                          return (
                            <article
                              key={q.id}
                              className={`bg-white border rounded-xl p-3.5 sm:p-5 space-y-4 min-w-0 ${
                                isChecked ? 'border-sky-400 ring-1 ring-sky-200' : 'border-slate-200'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={(e) => {
                                      setSelectedQuestionIds((prev) =>
                                        e.target.checked
                                          ? [...prev, q.id]
                                          : prev.filter((id) => id !== q.id)
                                      );
                                    }}
                                    aria-label={`Pilih soal ${idx + 1}`}
                                    className="rounded border-slate-300"
                                  />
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
                                  <span className="font-semibold text-slate-800">
                                    {q.subject} / Kelas {qClasses.join(', ')}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center rounded bg-[#0B3B8C]/10 px-2 py-0.5 text-xs font-bold text-[#0B3B8C]">
                                    Sem {q.semester || DEFAULT_SEMESTER} · {q.academicYear || DEFAULT_ACADEMIC_YEAR}
                                  </span>
                                  {q.source === 'word' && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-slate-600">Impor Word</span>
                                    </>
                                  )}
                                  {isAdmin && q.teacherName && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-slate-700">Oleh: {q.teacherName}</span>
                                    </>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setAssignClassesModal({
                                        ids: [q.id],
                                        targetClasses: qClasses,
                                        sourceLabel: `Soal #${idx + 1} (${q.subject})`,
                                      })
                                    }
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-sm font-medium text-emerald-900 hover:bg-emerald-100"
                                  >
                                    <Users className="h-4 w-4" /> Pilih Kelas
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMoveQuestionsModal({
                                        ids: [q.id],
                                        targetSubject:
                                          availableSubjects.find((s) => s !== q.subject) || q.subject,
                                        targetClasses: qClasses,
                                        sourceLabel: `Soal #${idx + 1} (${q.subject} · Kelas ${qClasses.join(', ')})`,
                                      })
                                    }
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-sm font-medium text-sky-900 hover:bg-sky-100"
                                  >
                                    <ArrowRightLeft className="h-4 w-4" /> Pindah
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingQuestion(q);
                                      setQModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-medium text-slate-800 hover:bg-slate-50"
                                  >
                                    <Edit3 className="h-4 w-4" /> Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={Boolean(deletingIds[q.id])}
                                    onClick={() => handleDeleteQuestion(q.id)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                                  >
                                    <Trash2 className="h-4 w-4" /> {deletingIds[q.id] ? 'Menghapus...' : 'Hapus'}
                                  </button>
                                </div>
                              </div>

                              <RichQuestionRenderer
                                html={q.promptHtml}
                                chartConfig={q.chartConfig}
                                className="text-base text-slate-900"
                              />

                              {(q.type === 'PG' || q.type === 'PGK') && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2">
                                  {q.options.map((o) => {
                                    const isKey = q.correctKeys.includes(o.id);
                                    return (
                                      <div
                                        key={o.id}
                                        className={`rounded-lg border px-3.5 py-2.5 text-sm sm:text-base flex items-start gap-2 min-w-0 ${
                                          isKey
                                            ? 'border-emerald-300 bg-emerald-50 text-emerald-950 font-medium'
                                            : 'border-slate-200 bg-slate-50 text-slate-800'
                                        }`}
                                      >
                                        <span className="font-mono font-bold shrink-0">{o.id}.</span>
                                        <div className="min-w-0 flex-1">
                                          <RichQuestionRenderer html={o.textHtml} className="text-sm sm:text-base" />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {q.type === 'BS' && (
                                <div className="rounded-lg border border-slate-200 overflow-hidden text-sm sm:text-base">
                                  {q.bsStatements.map((s, si) => (
                                    <div
                                      key={s.id}
                                      className="px-3.5 py-2.5 border-b last:border-b-0 border-slate-100 flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2"
                                    >
                                      <div className="flex items-start gap-2 min-w-0 flex-1">
                                        <span className="font-mono font-semibold text-slate-600 shrink-0">P{si + 1}.</span>
                                        <div className="min-w-0 flex-1">
                                          <RichQuestionRenderer html={s.textHtml} className="text-sm sm:text-base" />
                                        </div>
                                      </div>
                                      <span className="font-semibold text-emerald-800 shrink-0">
                                        Kunci: {s.correct ? 'Benar' : 'Salah'}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {q.type === 'MENJODOHKAN' && (
                                <div className="rounded-lg border border-slate-200 p-3.5 text-sm sm:text-base space-y-2 bg-slate-50">
                                  {q.matchingStatements.map((ms, mi) => {
                                    const opt = q.options.find((o) => o.id === ms.correctOptionId);
                                    return (
                                      <div key={ms.id} className="flex flex-wrap items-start justify-between gap-2">
                                        <div className="font-medium flex items-start gap-2 min-w-0 flex-1">
                                          <span className="font-mono text-slate-600 shrink-0">P{mi + 1}.</span>
                                          <div className="min-w-0 flex-1">
                                            <RichQuestionRenderer html={ms.textHtml} className="text-sm sm:text-base" />
                                          </div>
                                        </div>
                                        <div className="text-sky-800 font-semibold flex items-start gap-1.5 min-w-0">
                                          <span className="shrink-0">→</span>
                                          <div className="min-w-0">
                                            <RichQuestionRenderer html={opt ? opt.textHtml : ms.correctOptionId} className="text-sm sm:text-base" />
                                          </div>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {q.type === 'ISIAN' && (
                                <p className="text-sm text-slate-700">
                                  Kunci Isian Singkat:{' '}
                                  <span className="font-mono font-semibold text-slate-900">{q.shortAnswerKey}</span>
                                </p>
                              )}

                              {q.type === 'URAIAN' && (
                                <p className="text-sm text-slate-700">
                                  Kunci / Pedoman Jawaban Uraian:{' '}
                                  <span className="font-mono text-slate-900">{q.essayKeywords || '(Penilaian manual guru)'}</span>
                                </p>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {questionsBySubject.length === 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
                  <p className="text-base font-medium text-slate-800">
                    Belum ada soal untuk filter atau pencarian ini.
                  </p>
                  <p className="text-sm text-slate-600 mt-1">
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
            cheatLogs={filteredMonitorCheatLogs}
            subjects={availableSubjects}
            classes={availableClasses}
            filterSubject={monitorFilterSubject}
            filterClass={monitorFilterClass}
            onFilterSubjectChange={setMonitorFilterSubject}
            onFilterClassChange={setMonitorFilterClass}
            onRefreshMonitor={() => refreshMonitorOnly(true)}
            isRefreshing={monitorRefreshing}
            lastSyncedAt={lastMonitorSyncAt}
            onForceFinishAttempt={handleForceFinishAttempt}
            busyAttemptIds={busyAttemptIds}
            activeSemester={settings.activeSemester}
            activeAcademicYear={settings.activeAcademicYear}
          />
        )}

        {/* 6. REKAP NILAI, ANALISIS SOAL, KECURANGAN & CANVA SHEET */}
        {activeTab === 'rekap' && (
          <RekapAndAnalysisView
            token={token}
            currentUserRole={currentUser.role === 'teacher' ? 'teacher' : 'admin'}
            summaries={filteredSummaries}
            attempts={rekapData.attempts}
            questionAnalysis={rekapData.questionAnalysis}
            questions={rekapData.questions}
            teachers={teachers}
            students={students}
            tokens={tokens}
            cheatLogs={rekapData.cheatLogs}
            remedialRequests={rekapData.remedialRequests || []}
            subjects={availableSubjects}
            classes={availableClasses}
            filterSubject={rekapFilterSubject}
            filterClass={rekapFilterClass}
            onFilterSubjectChange={setRekapFilterSubject}
            onFilterClassChange={setRekapFilterClass}
            filterSemester={rekapFilterSemester}
            filterAcademicYear={rekapFilterAcademicYear}
            onFilterSemesterChange={setRekapFilterSemester}
            onFilterAcademicYearChange={setRekapFilterAcademicYear}
            assessmentSettings={settings}
            requestedSubTab={rekapRequestedSubTab}
            onRefresh={loadAllData}
            onDeletedIds={(ids) => {
              for (const id of ids) {
                if (id) deletedIdsSessionRef.current.add(id);
              }
            }}
            onNotify={showToast}
          />
        )}

        {/* 7. DIAGNOSTIK SINKRONISASI ADMIN > GURU > SISWA */}
        {activeTab === 'diagnostics' && isAdmin && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
                  Pemeriksaan Sinkronisasi (Admin &gt; Guru &gt; Siswa)
                </h1>
                <p className="text-sm sm:text-base text-slate-700 mt-0.5">
                  Memastikan mata pelajaran, kelas, token, bank soal, dan akun siswa terhubung tanpa celah.
                </p>
              </div>
              <button
                type="button"
                onClick={loadAllData}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm sm:text-base font-semibold text-slate-800 hover:bg-slate-50"
              >
                <RefreshCw className="h-4 w-4" /> Periksa Ulang
              </button>
            </div>

            {diagnostics.healthy && diagnostics.issues.length === 0 ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-6 flex items-center gap-4">
                <CheckCircle2 className="h-8 w-8 text-emerald-700 shrink-0" />
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-emerald-950">
                    Seluruh Portal Admin &gt; Guru &gt; Siswa Tersinkronisasi Sempurna
                  </h3>
                  <p className="text-sm sm:text-base text-emerald-900 mt-0.5">
                    Semua guru memiliki mapel &amp; kelas, token aktif memiliki soal di Bank Soal, dan seluruh murid siap mengikuti asesmen sumatif.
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
                    <div className="text-sm sm:text-base">
                      <p className="font-bold">{issue.area}</p>
                      <p className="mt-0.5">{issue.message}</p>
                      {issue.fixAction && (
                        <p className="text-sm opacity-90 mt-1">Tindakan: {issue.fixAction}</p>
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
            <h3 className="font-display text-xl font-bold text-slate-900">
              {editingUser
                ? `Edit Data ${userModalRole === 'teacher' ? 'Guru' : 'Murid'}`
                : `Tambah ${userModalRole === 'teacher' ? 'Guru' : 'Murid'} Baru`}
            </h3>

            <form onSubmit={handleSaveUser} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">Nama Lengkap</label>
                <input
                  type="text"
                  required
                  value={formFullName}
                  onChange={(e) => setFormFullName(e.target.value)}
                  placeholder="Nama lengkap beserta gelar / nama siswa"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base text-slate-900"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  Username {userModalRole === 'student' && '(Otomatis Berurut / Bisa Diubah)'}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                    placeholder={userModalRole === 'teacher' ? 'cth: guru_ekonomi' : 'cth: murid01'}
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-base font-mono text-slate-900"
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
                      className="px-3.5 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Otomatis
                    </button>
                  )}
                </div>
              </div>

              {userModalRole === 'teacher' && (
                <div>
                  <label className="block text-sm font-semibold text-slate-800 mb-2">
                    Mata Pelajaran yang Diajar (Boleh lebih dari 1)
                  </label>
                  <div className="flex flex-wrap gap-2 mb-2.5">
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
                          className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                            active
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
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
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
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
                      className="px-3.5 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800"
                    >
                      Tambah
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-2">
                  {userModalRole === 'teacher'
                    ? 'Kelas yang Diajar (Boleh lebih dari 1)'
                    : 'Kelas Murid'}
                </label>
                <div className="flex flex-wrap gap-2 mb-2.5">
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
                        className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                          active
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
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
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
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
                    className="px-3.5 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800"
                  >
                    Tambah
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setUserModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={formSubmitting}
                  className="px-5 py-2 rounded-lg bg-slate-900 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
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
        defaultSemester={settings.activeSemester}
        defaultAcademicYear={settings.activeAcademicYear}
        academicYears={availableAcademicYears}
      />

      {/* WORD IMPORT MODAL */}
      <WordImportModal
        isOpen={wordModalOpen}
        onClose={() => setWordModalOpen(false)}
        onImportConfirm={handleBulkWordImport}
        allowedSubjects={availableSubjects}
        allowedClasses={availableClasses}
        defaultSemester={settings.activeSemester}
        defaultAcademicYear={settings.activeAcademicYear}
        academicYears={availableAcademicYears}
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
                <h3 className="font-display text-xl font-bold text-slate-900">
                  Kelola Kelas &amp; Mata Pelajaran (Tambah, Ubah &amp; Hapus)
                </h3>
                <p className="text-sm text-slate-700 mt-1">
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
                className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex border-b border-slate-200 gap-4">
              <button
                type="button"
                onClick={() => setManageTab('classes')}
                className={`pb-2.5 text-base font-semibold border-b-2 transition-colors cursor-pointer ${
                  manageTab === 'classes'
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Daftar Kelas ({classList.length})
              </button>
              <button
                type="button"
                onClick={() => setManageTab('subjects')}
                className={`pb-2.5 text-base font-semibold border-b-2 transition-colors cursor-pointer ${
                  manageTab === 'subjects'
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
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
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-base text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={classSubmitting || !newClassNameInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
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
                              className="flex-1 min-w-[160px] rounded-lg border border-sky-400 px-3 py-1.5 text-base font-semibold text-slate-900"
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
                              className="rounded-lg bg-sky-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                            >
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingClassTarget(null)}
                              className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-medium text-slate-800"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <>
                            <div>
                              <p className="text-base font-bold text-slate-900">{cls}</p>
                              <p className="text-xs sm:text-sm text-slate-600">
                                {studentCnt} murid · {questionCnt} soal terdaftar
                              </p>
                            </div>

                            {isDeleting ? (
                              <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                <span className="text-xs sm:text-sm font-medium text-red-900">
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
                                      if (monitorFilterClass === cls) setMonitorFilterClass('');
                                      if (rekapFilterClass === cls) setRekapFilterClass('');
                                      await loadAllData();
                                    } catch (err) {
                                      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus kelas.');
                                    } finally {
                                      setClassSubmitting(false);
                                    }
                                  }}
                                  className="rounded bg-red-700 px-3 py-1 text-xs sm:text-sm font-semibold text-white hover:bg-red-800"
                                >
                                  Ya, Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteClass(null)}
                                  className="text-xs sm:text-sm font-medium text-slate-800 px-2"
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
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                                >
                                  <Edit3 className="h-4 w-4" /> Ubah
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingClassTarget(null);
                                    setConfirmDeleteClass(cls);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-4 w-4" /> Hapus
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {classList.length === 0 && (
                    <p className="p-6 text-center text-base text-slate-600">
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
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-base text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={subjectSubmitting || !newSubjectNameInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm sm:text-base font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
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
                              className="flex-1 min-w-[160px] rounded-lg border border-sky-400 px-3 py-1.5 text-base font-semibold text-slate-900"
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
                              className="rounded-lg bg-sky-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                            >
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingSubjectTarget(null)}
                              className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-medium text-slate-800"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <>
                            <div>
                              <p className="text-base font-bold text-slate-900">{subj}</p>
                              <p className="text-xs sm:text-sm text-slate-600">
                                {isAdmin ? `${teacherCnt} guru · ` : ''}
                                {questionCnt} soal terdaftar
                              </p>
                            </div>

                            {isDeleting ? (
                              <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                <span className="text-xs sm:text-sm font-medium text-red-900">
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
                                      if (monitorFilterSubject === subj) setMonitorFilterSubject('');
                                      if (rekapFilterSubject === subj) setRekapFilterSubject('');
                                      await loadAllData();
                                    } catch (err) {
                                      showToast('err', err instanceof Error ? err.message : 'Gagal menghapus mata pelajaran.');
                                    } finally {
                                      setSubjectSubmitting(false);
                                    }
                                  }}
                                  className="rounded bg-red-700 px-3 py-1 text-xs sm:text-sm font-semibold text-white hover:bg-red-800"
                                >
                                  Ya, Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSubject(null)}
                                  className="text-xs sm:text-sm font-medium text-slate-800 px-2"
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
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                                >
                                  <Edit3 className="h-4 w-4" /> Ubah
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSubjectTarget(null);
                                    setConfirmDeleteSubject(subj);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-4 w-4" /> Hapus
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {subjectList.length === 0 && (
                    <p className="p-6 text-center text-base text-slate-600">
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
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl p-4 sm:p-6 space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="font-display text-xl font-bold text-slate-900">
                  Penyimpanan Permanen &amp; Backup Data
                </h3>
                <p className="text-sm text-slate-700 mt-1">
                  Data di Opsi Pengembang otomatis tersimpan ke paket Deploy, dan dicadangkan otomatis di browser ini agar tetap aman setiap kali ada pembaruan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBackupModalOpen(false)}
                className="text-sm font-semibold text-slate-700 hover:text-slate-900 px-2 py-1 rounded-lg hover:bg-slate-100"
              >
                Tutup
              </button>
            </div>

            {latestSnapshot && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-xl font-bold text-slate-900">{latestSnapshot.users.length}</p>
                  <p className="text-xs sm:text-sm font-medium text-slate-700">Guru &amp; Murid</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-xl font-bold text-slate-900">{latestSnapshot.questions.length}</p>
                  <p className="text-xs sm:text-sm font-medium text-slate-700">Butir Soal</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-xl font-bold text-slate-900">{latestSnapshot.tokens.length}</p>
                  <p className="text-xs sm:text-sm font-medium text-slate-700">Token Mapel</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="font-mono text-xl font-bold text-slate-900">{latestSnapshot.examAttempts.length}</p>
                  <p className="text-xs sm:text-sm font-medium text-slate-700">Riwayat Ujian</p>
                </div>
              </div>
            )}

            {pendingVaultEntry && pendingVaultMissingCount > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
                <div className="text-sm text-amber-950">
                  <p className="font-bold">
                    Ditemukan {pendingVaultMissingCount} data tersimpan di browser ini dari versi sebelumnya!
                  </p>
                  <p className="mt-1 text-amber-900">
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
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-60"
                  >
                    <RotateCcw className="h-4 w-4" /> Pulihkan {pendingVaultMissingCount} Data Sekarang
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingVaultEntry(null);
                      setPendingVaultMissingCount(0);
                    }}
                    className="text-sm font-semibold text-amber-900 hover:underline px-2 py-1"
                  >
                    Abaikan
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
              <p className="text-sm sm:text-base font-bold text-slate-900">Transfer / Cadangkan File (.json)</p>
              <p className="text-sm text-slate-700">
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
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-4 w-4" /> Unduh Backup (.json)
                </button>

                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer">
                  <Upload className="h-4 w-4" />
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

              <label className="flex items-center gap-2 text-sm text-slate-700 pt-1">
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
                  <p className="text-sm font-bold text-slate-900">
                    Status Hosting &amp; Konfigurasi Vercel
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-xs sm:text-sm font-semibold ${
                        serverMeta.hasPersistentStorage ? 'text-emerald-800' : 'text-amber-800'
                      }`}
                    >
                      {serverMeta.hasPersistentStorage
                        ? serverMeta.isServerless
                          ? 'Database Cloud Aktif (Permanen)'
                          : 'Disk Lokal Aktif (Permanen)'
                        : 'Database Cloud Belum Terhubung'}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span
                      className={`text-xs sm:text-sm font-semibold ${
                        serverMeta.hasSessionSecret ? 'text-emerald-800' : 'text-amber-800'
                      }`}
                    >
                      {serverMeta.hasSessionSecret
                        ? 'SESSION_SECRET Aktif'
                        : 'SESSION_SECRET Belum Diatur'}
                    </span>
                  </div>
                </div>

                <p className="text-sm text-slate-700">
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
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs sm:text-sm text-amber-950 space-y-1.5 leading-relaxed">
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
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 cursor-pointer"
                  >
                    <Copy className="h-4 w-4" /> Buat &amp; Salin Kunci SESSION_SECRET Acak
                  </button>

                  {generatedSessionSecret && (
                    <div className="rounded-lg border border-slate-300 bg-white p-3 text-xs sm:text-sm font-mono text-slate-900 break-all">
                      {generatedSessionSecret}
                    </div>
                  )}

                  <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                    Untuk kunci sesi Vercel: buka Dashboard Vercel proyek Anda → <strong>Settings</strong> →{' '}
                    <strong>Environment Variables</strong> → tambahkan Name{' '}
                    <span className="font-mono text-slate-900">SESSION_SECRET</span> dengan Value kunci acak di atas, lalu lakukan <strong>Redeploy</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* BULK DELETE CONFIRMATION MODAL */}
      {bulkDeleteModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-xl font-bold text-slate-900">
              Konfirmasi Hapus Massal
            </h3>
            <p className="text-base text-slate-700">
              Anda akan menghapus <strong className="text-slate-900">{bulkDeleteModal.label}</strong> secara permanen. Tindakan ini tidak dapat dibatalkan.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkDeleteModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={handleConfirmBulkDelete}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-700 text-sm sm:text-base font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                <Trash2 className="h-4 w-4" />
                {bulkBusy ? 'Menghapus...' : 'Ya, Hapus Permanen'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MOVE STUDENTS CLASS MODAL */}
      {moveStudentsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-xl font-bold text-slate-900">
              Pindah Kelas Murid
            </h3>
            <p className="text-base text-slate-700">
              {moveStudentsModal.singleName
                ? `Pindahkan murid ${moveStudentsModal.singleName} ke kelas tujuan:`
                : `Pindahkan ${moveStudentsModal.ids.length} murid terpilih ke kelas tujuan:`}
            </p>
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                Kelas Tujuan
              </label>
              <select
                value={moveStudentsModal.targetClass}
                onChange={(e) =>
                  setMoveStudentsModal((prev) =>
                    prev ? { ...prev, targetClass: e.target.value } : null
                  )
                }
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base text-slate-900 bg-white"
              >
                {availableClasses.map((c) => (
                  <option key={c} value={c}>
                    Kelas {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setMoveStudentsModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={bulkBusy || !moveStudentsModal.targetClass}
                onClick={handleConfirmMoveStudents}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-700 text-sm sm:text-base font-semibold text-white hover:bg-sky-800 disabled:opacity-60"
              >
                <ArrowRightLeft className="h-4 w-4" />
                {bulkBusy ? 'Memindahkan...' : 'Pindahkan Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MOVE QUESTIONS SUBJECT / CLASS MODAL */}
      {moveQuestionsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-xl font-bold text-slate-900">
              Pindah Mata Pelajaran &amp; Kelas Soal
            </h3>
            <p className="text-base text-slate-700">
              Target yang dipindahkan:{' '}
              <strong className="text-slate-900">{moveQuestionsModal.sourceLabel || `${moveQuestionsModal.ids.length} soal`}</strong>.
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  Mata Pelajaran Tujuan
                </label>
                <select
                  value={moveQuestionsModal.targetSubject}
                  onChange={(e) =>
                    setMoveQuestionsModal((prev) =>
                      prev ? { ...prev, targetSubject: e.target.value } : null
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-base text-slate-900 bg-white"
                >
                  <option value="">(Pertahankan Mata Pelajaran Saat Ini)</option>
                  {availableSubjects.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-semibold text-slate-800">
                    Kelas Tujuan (Opsional · Bisa Pilih 1 atau Lebih)
                  </label>
                  {moveQuestionsModal.targetClasses.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setMoveQuestionsModal((prev) =>
                          prev ? { ...prev, targetClasses: [] } : null
                        )
                      }
                      className="text-xs sm:text-sm font-medium text-slate-700 hover:underline"
                    >
                      Pertahankan Kelas Saat Ini
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {availableClasses.map((c) => {
                    const selected = moveQuestionsModal.targetClasses.includes(c);
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() =>
                          setMoveQuestionsModal((prev) => {
                            if (!prev) return null;
                            const exists = prev.targetClasses.includes(c);
                            return {
                              ...prev,
                              targetClasses: exists
                                ? prev.targetClasses.filter((item) => item !== c)
                                : [...prev.targetClasses, c],
                            };
                          })
                        }
                        className={`px-3 py-1.5 rounded-lg text-sm font-semibold border transition-colors ${
                          selected
                            ? 'bg-sky-700 border-sky-700 text-white'
                            : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        {selected ? `✓ Kelas ${c}` : `Kelas ${c}`}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs sm:text-sm text-slate-600 mt-1.5">
                  {moveQuestionsModal.targetClasses.length === 0
                    ? 'Tidak dipilih = kelas masing-masing soal saat ini tetap dipertahankan.'
                    : `Soal akan diberikan ke kelas: ${moveQuestionsModal.targetClasses.join(', ')}.`}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                    Semester Tujuan (Opsional)
                  </label>
                  <select
                    value={moveQuestionsModal.targetSemester || ''}
                    onChange={(e) =>
                      setMoveQuestionsModal((prev) =>
                        prev ? { ...prev, targetSemester: e.target.value as '' | SemesterType } : null
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white"
                  >
                    <option value="">(Pertahankan Semester Saat Ini)</option>
                    <option value="Ganjil">Semester Ganjil (ASAS)</option>
                    <option value="Genap">Semester Genap (ASAT)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                    Tahun Ajaran Tujuan (Opsional)
                  </label>
                  <select
                    value={moveQuestionsModal.targetAcademicYear || ''}
                    onChange={(e) =>
                      setMoveQuestionsModal((prev) =>
                        prev ? { ...prev, targetAcademicYear: e.target.value } : null
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:text-base text-slate-900 bg-white"
                  >
                    <option value="">(Pertahankan Tahun Ajaran Saat Ini)</option>
                    {availableAcademicYears.map((y) => (
                      <option key={y} value={y}>
                        TA {y}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setMoveQuestionsModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={
                  bulkBusy ||
                  (!moveQuestionsModal.targetSubject &&
                    moveQuestionsModal.targetClasses.length === 0 &&
                    !moveQuestionsModal.targetSemester &&
                    !moveQuestionsModal.targetAcademicYear)
                }
                onClick={handleConfirmMoveQuestions}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B3B8C] text-sm sm:text-base font-semibold text-white hover:bg-[#082D6B] disabled:opacity-60"
              >
                <ArrowRightLeft className="h-4 w-4" />
                {bulkBusy ? 'Memindahkan...' : 'Pindahkan Soal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ASSIGN TARGET CLASSES TO QUESTIONS MODAL */}
      {assignClassesModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-xl font-bold text-slate-900">
              Pilih Kelas yang Diberikan Soal
            </h3>
            <p className="text-base text-slate-700">
              Atur kelas penerima untuk{' '}
              <strong className="text-slate-900">{assignClassesModal.sourceLabel || `${assignClassesModal.ids.length} soal`}</strong>.
              Anda dapat memilih lebih dari 1 kelas (misalnya XA dan XB untuk token Kelas X yang sama).
            </p>
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-sm font-semibold text-slate-800">
                  Pilih Kelas Penerima Soal (Minimal 1)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setAssignClassesModal((prev) =>
                      prev
                        ? {
                            ...prev,
                            targetClasses:
                              prev.targetClasses.length === availableClasses.length
                                ? [availableClasses[0]].filter(Boolean)
                                : [...availableClasses],
                          }
                        : null
                    )
                  }
                  className="text-xs sm:text-sm font-semibold text-sky-700 hover:underline"
                >
                  {assignClassesModal.targetClasses.length === availableClasses.length
                    ? 'Pilih 1 Saja'
                    : 'Pilih Semua Kelas'}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {availableClasses.map((c) => {
                  const selected = assignClassesModal.targetClasses.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setAssignClassesModal((prev) => {
                          if (!prev) return null;
                          const exists = prev.targetClasses.includes(c);
                          if (exists && prev.targetClasses.length === 1) return prev;
                          return {
                            ...prev,
                            targetClasses: exists
                              ? prev.targetClasses.filter((item) => item !== c)
                              : [...prev.targetClasses, c],
                          };
                        })
                      }
                      className={`px-3.5 py-2 rounded-lg text-sm font-semibold border transition-colors ${
                        selected
                          ? 'bg-emerald-700 border-emerald-700 text-white'
                          : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                      }`}
                    >
                      {selected ? `✓ Kelas ${c}` : `Kelas ${c}`}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setAssignClassesModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm sm:text-base font-medium text-slate-800 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={bulkBusy || assignClassesModal.targetClasses.length === 0}
                onClick={handleConfirmAssignClasses}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 text-sm sm:text-base font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                {bulkBusy ? 'Menyimpan...' : 'Simpan Kelas Soal'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
