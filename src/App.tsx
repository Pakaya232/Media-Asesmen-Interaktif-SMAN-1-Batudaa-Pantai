import { useCallback, useEffect, useState } from 'react';
import { LoginPortal } from './components/LoginPortal';
import { StaffDashboard } from './components/StaffDashboard';
import { StudentAssessmentPortal } from './components/StudentAssessmentPortal';
import type { UserAccount } from './types';
import { apiFetch } from './utils/api';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string>('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ user: UserAccount; token?: string }>('/api/auth/me', null);
        if (!active) return;
        if (res.user) {
          setUser(res.user);
          setToken(res.token || 'cookie-session');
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

  const handleLoginSuccess = useCallback((newToken: string, loggedUser: UserAccount) => {
    setSessionNotice('');
    setToken(newToken);
    setUser(loggedUser);
  }, []);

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
        <p className="text-sm font-medium text-slate-600">Memulihkan sesi portal SMAN 1 Batudaa Pantai...</p>
      </div>
    );
  }

  if (!token || !user) {
    return <LoginPortal onLoginSuccess={handleLoginSuccess} initialError={sessionNotice} />;
  }

  if (user.role === 'student') {
    return (
      <StudentAssessmentPortal
        token={token}
        currentUser={user}
        onLogout={handleLogout}
        onSessionExpired={handleSessionExpired}
      />
    );
  }

  return (
    <StaffDashboard
      token={token}
      currentUser={user}
      onLogout={handleLogout}
      onSessionExpired={handleSessionExpired}
      onUserUpdated={handleUserUpdated}
    />
  );
}
