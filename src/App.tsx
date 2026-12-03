import { useEffect, useState } from 'react';
import { LoginPortal } from './components/LoginPortal';
import { StaffDashboard } from './components/StaffDashboard';
import { StudentAssessmentPortal } from './components/StudentAssessmentPortal';
import type { UserAccount } from './types';
import { apiFetch } from './utils/api';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [restoring, setRestoring] = useState(true);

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

  const handleLoginSuccess = (newToken: string, loggedUser: UserAccount) => {
    setToken(newToken);
    setUser(loggedUser);
  };

  const handleLogout = async () => {
    if (token) {
      try {
        await apiFetch('/api/auth/logout', token === 'cookie-session' ? null : token, {
          method: 'POST',
        });
      } catch {
        // ignore logout error
      }
    }
    setToken(null);
    setUser(null);
  };

  if (restoring) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm font-medium text-slate-600">Memulihkan sesi portal SMAN 1 Batudaa Pantai...</p>
      </div>
    );
  }

  if (!token || !user) {
    return <LoginPortal onLoginSuccess={handleLoginSuccess} />;
  }

  if (user.role === 'student') {
    return <StudentAssessmentPortal token={token} currentUser={user} onLogout={handleLogout} />;
  }

  return (
    <StaffDashboard
      token={token}
      currentUser={user}
      onLogout={handleLogout}
      onUserUpdated={(updated) => setUser(updated)}
    />
  );
}
