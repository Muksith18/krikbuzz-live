import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ApiError } from '../lib/api';

/** Sign-in and join share one accessible form. */
export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { login, signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/match/demo';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === 'signup';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isSignup) await signup(name, email, password);
      else await login(email, password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const field = 'mt-1 block min-h-11 w-full rounded-lg border border-line bg-night px-3 text-floodlight placeholder:text-haze/70';
  return (
    <div className="mx-auto max-w-sm space-y-5 pt-4">
      <h1 className="font-score text-4xl font-bold">{isSignup ? 'Join Krikbuzz' : 'Sign in'}</h1>
      <p className="text-haze">{isSignup ? 'An account lets you predict overs, climb the leaderboard and chat.' : 'Welcome back.'}</p>
      <form onSubmit={submit} noValidate className="space-y-4" aria-describedby={error ? 'auth-error' : undefined}>
        {isSignup && (
          <label className="block">
            <span className="text-sm">Display name</span>
            <input className={field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" maxLength={60} />
          </label>
        )}
        <label className="block">
          <span className="text-sm">Email</span>
          <input className={field} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <label className="block">
          <span className="text-sm">Password</span>
          <input
            className={field}
            type="password"
            required
            minLength={isSignup ? 8 : 1}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            aria-describedby={isSignup ? 'pw-hint' : undefined}
          />
          {isSignup && (
            <span id="pw-hint" className="mt-1 block text-sm text-haze">
              At least 8 characters.
            </span>
          )}
        </label>
        {error && (
          <p id="auth-error" role="alert" className="rounded-lg bg-leather/20 px-3 py-2 text-leather-ink">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className="min-h-11 w-full rounded-lg bg-floodlight font-semibold text-night disabled:opacity-60">
          {busy ? 'Please wait…' : isSignup ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="text-sm text-haze">
        {isSignup ? 'Already have an account? ' : 'New here? '}
        <Link to={isSignup ? '/login' : '/signup'} state={{ from }} className="text-floodlight underline underline-offset-4">
          {isSignup ? 'Sign in' : 'Create an account'}
        </Link>
      </p>
    </div>
  );
}
