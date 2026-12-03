import { useState } from 'react';
import { LoginPortal } from './components/LoginPortal';
import { StaffDashboard } from './components/StaffDashboard';
import { StudentAssessmentPortal } from './components/StudentAssessmentPortal';
import type { UserAccount } from './types';
import { apiFetch } from './utils/api';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);

  const handleLoginSuccess = (newToken: string, loggedUser: UserAccount) => {
    setToken(newToken);
    setUser(loggedUser);
  };

  const handleLogout = async () => {
    if (token) {
      try {
        await apiFetch('/api/auth/logout', token, { method: 'POST' });
      } catch {
        // ignore logout error
      }
    }
    setToken(null);
    setUser(null);
  };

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
