// T068 — Admin sign-in page (contract 6.1, decisions d1-d4).
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../lib/api';
import { adminApi, ME_KEY, minutesText } from './api';

function failureText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'حدث خطأ، حاول مرة أخرى.';
  switch (e.code) {
    case 'LOCKED':
      return `الحساب مقفل مؤقتاً بعد محاولات خاطئة متتالية. حاول بعد ${minutesText(e.retryAfter ?? 900)}.`;
    case 'BAD_CREDENTIALS':
      return 'اسم المستخدم أو كلمة المرور غير صحيحة.';
    case 'VALIDATION':
      return 'اكتب اسم المستخدم وكلمة المرور.';
    case 'FORBIDDEN':
      return 'لوحة الإدارة تُفتح من السيرفر نفسه فقط.';
    default:
      return e.message;
  }
}

export function Login() {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const signIn = useMutation({
    mutationFn: (v: { username: string; password: string }) => adminApi.post<{ username: string }>('/api/admin/login', v),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
    onError: () => setPassword(''),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (signIn.isPending) return;
    const u = username.trim();
    if (!u || !password) {
      setLocal('اكتب اسم المستخدم وكلمة المرور.');
      return;
    }
    setLocal(null);
    signIn.mutate({ username: u, password });
  };

  const message = local ?? (signIn.isError ? failureText(signIn.error) : null);
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 rounded-card border border-line bg-surface p-6" aria-labelledby="admin-login-title" noValidate>
        <div className="space-y-1">
          <h1 id="admin-login-title" className="text-xl font-bold">
            لوحة الإدارة
          </h1>
          <p className="text-sm text-muted">
            استراحة <span className="text-accent">نت صح</span>
          </p>
        </div>

        <label className="block space-y-1.5">
          <span className="text-sm text-muted">اسم المستخدم</span>
          <input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            dir="ltr"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 outline-none focus:border-accent"
            autoFocus
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm text-muted">كلمة المرور</span>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            dir="auto"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 outline-none focus:border-accent"
          />
        </label>

        {message && (
          <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {message}
          </p>
        )}

        <button type="submit" disabled={signIn.isPending} className="w-full rounded-full bg-accent py-2.5 font-medium text-accent-ink disabled:opacity-60">
          {signIn.isPending ? 'جارٍ الدخول…' : 'دخول'}
        </button>
      </form>
    </main>
  );
}
