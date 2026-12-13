import { useCallback, useEffect, useState } from 'react';
import { LoginPortal } from './components/LoginPortal';
import { StaffDashboard } from './components/StaffDashboard';
import { StudentAssessmentPortal } from './components/StudentAssessmentPortal';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_ACADEMIC_YEARS,
  DEFAULT_SEMESTER,
  getAssessmentTitle,
  type AssessmentSettings,
  type UserAccount,
} from './types';
import { apiFetch } from './utils/api';

const DEFAULT_SETTINGS: AssessmentSettings = {
  activeSemester: DEFAULT_SEMESTER,
  activeAcademicYear: DEFAULT_ACADEMIC_YEAR,
  academicYears: [...DEFAULT_ACADEMIC_YEARS],
};

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string>('');
  const [assessmentSettings, setAssessmentSettings] = useState<AssessmentSettings>(DEFAULT_SETTINGS);

  const loadPublicSettings = useCallback(async () => {
    try {
      const res = await apiFetch<{ settings: AssessmentSettings }>('/api/settings/public', null);
      if (res.settings) {
        setAssessmentSettings(res.settings);
      }
    } catch {
      // keep default settings when offline or initial boot fails
    }
  }, []);

  useEffect(() => {
    document.title = `${getAssessmentTitle(assessmentSettings.activeSemester)} · ${assessmentSettings.activeAcademicYear} — SMAN 1 Batudaa Pantai`;
  }, [assessmentSettings.activeSemester, assessmentSettings.activeAcademicYear]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [meRes, settingsRes] = await Promise.allSettled([
          apiFetch<{ user: UserAccount; token?: string }>('/api/auth/me', null),
          apiFetch<{ settings: AssessmentSettings }>('/api/settings/public', null),
        ]);
        if (!active) return;
        if (settingsRes.status === 'fulfilled' && settingsRes.value.settings) {
          setAssessmentSettings(settingsRes.value.settings);
        }
        if (meRes.status === 'fulfilled' && meRes.value.user) {
          setUser(meRes.value.user);
          setToken(meRes.value.token || 'cookie-session');
        }
      } catch {
        // No active session cookie yet
      } finally {
        if (active) setRestoring(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleLoginSuccess = useCallback(
    (newToken: string, loggedUser: UserAccount) => {
      setSessionNotice('');
      setToken(newToken);
      setUser(loggedUser);
      void loadPublicSettings();
    },
    [loadPublicSettings]
  );

  const handleSessionExpired = useCallback((reason?: string) => {
    setToken(null);
    setUser(null);
    setSessionNotice(reason || 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.');
  }, []);

  const handleUserUpdated = useCallback((updated: UserAccount) => {
    setUser((prev) => {
      if (
        prev &&
        prev.id === updated.id &&
        prev.username === updated.username &&
        prev.fullName === updated.fullName &&
        prev.role === updated.role &&
        prev.isActive === updated.isActive &&
        prev.subjects.join('|') === updated.subjects.join('|') &&
        prev.classes.join('|') === updated.classes.join('|')
      ) {
        return prev;
      }
      return updated;
    });
  }, []);

  const handleSettingsUpdated = useCallback((nextSettings: AssessmentSettings) => {
    setAssessmentSettings(nextSettings);
  }, []);

  const handleLogout = useCallback(async () => {
    if (token) {
      try {
        await apiFetch('/api/auth/logout', token === 'cookie-session' ? null : token, {
          method: 'POST',
        });
      } catch {
        // ignore logout error
      }
    }
    setSessionNotice('');
    setToken(null);
    setUser(null);
  }, [token]);

  if (restoring) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-base font-semibold text-slate-700">Memulihkan sesi portal SMAN 1 Batudaa Pantai...</p>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <LoginPortal
        onLoginSuccess={handleLoginSuccess}
        initialError={sessionNotice}
        assessmentSettings={assessmentSettings}
      />
    );
  }

  if (user.role === 'student') {
    return (
      <StudentAssessmentPortal
        token={token}
        currentUser={user}
        assessmentSettings={assessmentSettings}
        onSettingsUpdated={handleSettingsUpdated}
        onLogout={handleLogout}
        onSessionExpired={handleSessionExpired}
      />
    );
  }

  return (
    <StaffDashboard
      token={token}
      currentUser={user}
      assessmentSettings={assessmentSettings}
      onSettingsUpdated={handleSettingsUpdated}
      onLogout={handleLogout}
      onSessionExpired={handleSessionExpired}
      onUserUpdated={handleUserUpdated}
    />
  );
}
