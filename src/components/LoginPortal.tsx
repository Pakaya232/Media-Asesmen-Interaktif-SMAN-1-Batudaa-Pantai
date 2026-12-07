import React, { useState } from 'react';
import { Eye, EyeOff, Lock, LogIn, ShieldCheck, User } from 'lucide-react';
import type { UserAccount } from '../types';
import { apiFetch } from '../utils/api';

interface LoginPortalProps {
  onLoginSuccess: (token: string, user: UserAccount) => void;
  initialError?: string;
}

export function LoginPortal({ onLoginSuccess, initialError = '' }: LoginPortalProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const [imgFailed, setImgFailed] = useState(false);
  const [missingServerlessSecret, setMissingServerlessSecret] = useState(false);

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
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar Contract: 3 clean zones */}
      <header className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            SMAN 1 Batudaa Pantai
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <span className="whitespace-nowrap shrink-0">Portal Asesmen TKA</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Bank Soal & Impor Word</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Monitoring Live</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">Rekap & Kartu PDF</span>
          </nav>
          <div className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
            Tes Kemampuan Akademik
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6 md:p-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          {/* Left Institutional Brief */}
          <section className="lg:col-span-7 bg-slate-900 text-white rounded-2xl p-8 md:p-10 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-4 mb-8">
                {!imgFailed ? (
                  <img
                    src="/src/assets/images/school_emblem_batudaa_1796278720127.jpg"
                    alt="Logo SMAN 1 Batudaa Pantai"
                    referrerPolicy="no-referrer"
                    onError={() => setImgFailed(true)}
                    className="h-16 w-16 rounded-xl object-cover bg-white p-1 shrink-0"
                  />
                ) : (
                  <div className="h-16 w-16 rounded-xl bg-sky-600 flex items-center justify-center shrink-0">
                    <ShieldCheck className="h-8 w-8 text-white" />
                  </div>
                )}
                <div>
                  <p className="text-xs font-medium tracking-wide text-sky-300">
                    Kabupaten Gorontalo · Media Asesmen Digital
                  </p>
                  <h1 className="font-display text-2xl md:text-3xl font-bold tracking-tight text-white">
                    Media Asesmen Interaktif TKA
                  </h1>
                </div>
              </div>

              <p className="text-slate-300 text-base leading-relaxed max-w-xl mb-8">
                Platform evaluasi akademik terpadu SMAN 1 Batudaa Pantai dengan format soal Tes Kemampuan Akademik (TKA), pemantauan peserta secara langsung di seluruh perangkat dan papan interaktif digital, serta rekap nilai permanen.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-800 pt-6">
                <div>
                  <p className="text-sm font-semibold text-white">Admin & Operator</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Kelola guru multi-mapel, data siswa, seluruh bank soal, & sinkronisasi.
                  </p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">Guru Mata Pelajaran</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Buat soal manual/Word, token kelas, analisis butir soal, & koreksi uraian.
                  </p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">Peserta Didik</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Soal & opsi acak, lanjut otomatis saat terputus, remedial, & kartu PDF.
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-8 pt-5 border-t border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400">
              <span>6 Bentuk Soal TKA</span>
              <span aria-hidden="true">·</span>
              <span>Anti Copy-Paste & Screenshot</span>
              <span aria-hidden="true">·</span>
              <span>Batas 3x Keluar Tab</span>
              <span aria-hidden="true">·</span>
              <span>Canva Sheet Export</span>
            </div>
          </section>

          {/* Right Login Card */}
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-8 flex flex-col justify-center">
            <div className="mb-6">
              <h2 className="font-display text-2xl font-bold text-slate-900">Masuk Portal</h2>
              <p className="text-sm text-slate-500 mt-1">
                Masukkan Username dan Password akun Admin, Guru, atau Siswa.
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 space-y-1.5"
              >
                <p>{error}</p>
                {missingServerlessSecret && (
                  <p className="text-xs text-red-700">
                    Tip Vercel: Tambahkan Environment Variable <span className="font-mono font-semibold">SESSION_SECRET</span> (atau Upstash Redis) di Settings Vercel lalu Redeploy agar sesi login tidak terputus antar server.
                  </p>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="login-username" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Username
                </label>
                <div className="relative">
                  <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="login-username"
                    type="text"
                    required
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Masukkan username akun"
                    className="w-full rounded-lg border border-slate-300 bg-white pl-10 pr-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="login-password" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan password akun"
                    className="w-full rounded-lg border border-slate-300 bg-white pl-10 pr-11 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full mt-2 inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <LogIn className="h-4 w-4" />
                {loading ? 'Memverifikasi...' : 'Masuk ke Portal'}
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
