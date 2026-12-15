import React, { useState } from 'react';
import { Eye, EyeOff, Lock, LogIn, User } from 'lucide-react';
import {
  DEFAULT_ACADEMIC_YEAR,
  DEFAULT_SEMESTER,
  getAssessmentShortTitle,
  getAssessmentTitle,
  type AssessmentSettings,
  type UserAccount,
} from '../types';
import { apiFetch } from '../utils/api';
import { DualLogoMark } from './DualLogoMark';

interface LoginPortalProps {
  onLoginSuccess: (token: string, user: UserAccount) => void;
  initialError?: string;
  assessmentSettings?: AssessmentSettings;
}

export function LoginPortal({
  onLoginSuccess,
  initialError = '',
  assessmentSettings,
}: LoginPortalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const [missingServerlessSecret, setMissingServerlessSecret] = useState(false);

  const activeSemester = assessmentSettings?.activeSemester || DEFAULT_SEMESTER;
  const activeAcademicYear = assessmentSettings?.activeAcademicYear || DEFAULT_ACADEMIC_YEAR;
  const dynamicTitle = getAssessmentTitle(activeSemester);
  const shortTitle = getAssessmentShortTitle(activeSemester);

  React.useEffect(() => {
    setError(initialError);
  }, [initialError]);

  React.useEffect(() => {
    if (!error) return;
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { isServerless?: boolean; hasSessionSecret?: boolean } | null) => {
        if (data?.isServerless && data.hasSessionSecret === false) {
          setMissingServerlessSecret(true);
        } else {
          setMissingServerlessSecret(false);
        }
      })
      .catch(() => {
        // ignore health check error
      });
  }, [error]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: UserAccount }>('/api/auth/login', null, {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      onLoginSuccess(data.token, data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke portal.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FC] flex flex-col">
      {/* Branded Institutional Top Header: SMA Royal Cobalt & Provinsi Gorontalo Indigo + Gold Accent */}
      <header className="bg-gradient-to-r from-[#0B3B8C] via-[#17469E] to-[#4A3880] text-white border-b-4 border-[#F5B800] px-4 sm:px-6 py-3.5 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <DualLogoMark size="md" surface="dark" />
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider text-amber-300 truncate">
                Pemerintah Provinsi Gorontalo · Dinas Pendidikan
              </p>
              <span className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-white block truncate">
                SMAN 1 Batudaa Pantai
              </span>
            </div>
          </div>

          <nav className="hidden lg:flex items-center gap-5 text-sm font-semibold text-blue-100">
            <span className="whitespace-nowrap shrink-0">Portal Asesmen Digital</span>
            <span className="text-amber-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Bank Soal &amp; Impor Word</span>
            <span className="text-amber-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Monitoring Live</span>
            <span className="text-amber-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Rekap &amp; Hasil PDF</span>
          </nav>

          <div className="text-right shrink-0">
            <p className="text-sm font-bold text-white whitespace-nowrap">{shortTitle}</p>
            <p className="text-xs font-semibold text-amber-200 whitespace-nowrap">
              Semester {activeSemester} · TA {activeAcademicYear}
            </p>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-3 sm:p-8">
        <div className="w-full max-w-xl">
          {/* Login Card */}
          <section className="bg-white border border-blue-200/80 rounded-2xl shadow-lg overflow-hidden">
            {/* Institutional Emblem Masthead Inside Login Card */}
            <div className="bg-gradient-to-r from-[#0B3B8C] via-[#1D4ED8] to-[#4A3880] px-4 sm:px-8 py-4 sm:py-5 text-white border-b-2 border-[#F5B800]">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-4">
                <DualLogoMark size="lg" surface="dark" />
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-bold uppercase tracking-wide text-amber-300">
                    Provinsi Gorontalo · SMAN 1 Batudaa Pantai
                  </p>
                  <h1 className="font-display text-xl sm:text-2xl font-extrabold text-white leading-snug mt-0.5">
                    {dynamicTitle}
                  </h1>
                  <p className="text-sm font-semibold text-blue-100 mt-0.5">
                    Tahun Ajaran {activeAcademicYear}
                  </p>
                </div>
              </div>
            </div>

            <div className="p-5 sm:p-8 flex flex-col justify-center">
              <div className="mb-6">
                <h2 className="font-display text-2xl font-bold text-[#0B3B8C]">Masuk Portal</h2>
                <p className="text-base text-slate-700 mt-1">
                  Masukkan Username dan Password akun Admin, Guru, atau Siswa.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 rounded-lg border border-red-300 bg-red-50 px-4 py-3.5 text-base font-medium text-red-900 space-y-1.5"
                >
                  <p>{error}</p>
                  {missingServerlessSecret && (
                    <p className="text-sm text-red-800">
                      Tip Vercel: Tambahkan Environment Variable <span className="font-mono font-semibold">SESSION_SECRET</span> (atau Upstash Redis) di Settings Vercel lalu Redeploy agar sesi login tidak terputus antar server.
                    </p>
                  )}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label htmlFor="login-username" className="block text-base font-semibold text-slate-800 mb-1.5">
                    Username
                  </label>
                  <div className="relative">
                    <User className="h-5 w-5 text-[#0B3B8C] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Masukkan username akun"
                      className="w-full rounded-lg border-2 border-slate-300 bg-white pl-11 pr-4 py-3 text-base font-medium text-slate-900 placeholder:text-slate-500 focus:border-[#0052CC] focus:outline-none focus:ring-2 focus:ring-[#0052CC]/20"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-base font-semibold text-slate-800 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="h-5 w-5 text-[#4A3880] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan password akun"
                      className="w-full rounded-lg border-2 border-slate-300 bg-white pl-11 pr-12 py-3 text-base font-medium text-slate-900 placeholder:text-slate-500 focus:border-[#0052CC] focus:outline-none focus:ring-2 focus:ring-[#0052CC]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-600 hover:text-slate-900 p-1.5 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full mt-2 inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B3B8C] hover:bg-[#0052CC] px-5 py-3.5 text-base font-bold text-white border-b-2 border-[#F5B800] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B3B8C] focus-visible:ring-offset-2 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <LogIn className="h-5 w-5" />
                  {loading ? 'Memverifikasi...' : 'Masuk ke Portal'}
                </button>
              </form>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
