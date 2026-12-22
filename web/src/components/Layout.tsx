import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // On route change, move focus to the page heading so screen-reader users hear where they are.
  useEffect(() => {
    const h1 = mainRef.current?.querySelector('h1');
    if (h1) {
      h1.setAttribute('tabindex', '-1');
      h1.focus({ preventScroll: true });
    }
  }, [location.pathname]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col px-3 pb-24 sm:px-5 sm:pb-10">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="flex items-center justify-between gap-3 py-3">
        <Link to="/" className="flex items-center gap-2 rounded-lg font-score text-2xl font-bold tracking-tight">
          <img src="/icon.svg" alt="" width={28} height={28} />
          Krikbuzz<span className="font-medium text-haze">live</span>
        </Link>
        <nav aria-label="Account" className="flex items-center gap-2 text-sm">
          {user ? (
            <>
              {user.role === 'admin' && (
                <Link to="/admin" className="min-h-11 content-center rounded-lg px-3 hover:bg-stand">
                  Admin
                </Link>
              )}
              <span className="hidden text-haze sm:inline">Signed in as {user.name}</span>
              <button type="button" onClick={logout} className="min-h-11 rounded-lg px-3 hover:bg-stand">
                Sign out
              </button>
            </>
          ) : (
            <>
              <Link to="/login" state={{ from: location.pathname }} className="min-h-11 content-center rounded-lg px-3 hover:bg-stand">
                Sign in
              </Link>
              <Link to="/signup" state={{ from: location.pathname }} className="min-h-11 content-center rounded-lg bg-floodlight px-3 font-semibold text-night">
                Join
              </Link>
            </>
          )}
        </nav>
      </header>
      <main id="main" ref={mainRef} className="flex-1">
        {children}
      </main>
      <footer className="mt-10 text-sm text-haze">
        <p>
          Krikbuzz Live is a demo match centre. Teams and players are fictional; the AI only answers from this match&apos;s data.{' '}
          <Link to="/status" className="underline underline-offset-4">
            System status
          </Link>
        </p>
      </footer>
    </div>
  );
}
