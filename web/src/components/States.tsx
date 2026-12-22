import type { ReactNode } from 'react';
import type { ConnState } from '../realtime/socket';

const CONN_TEXT: Record<ConnState, string> = {
  connecting: 'Connecting',
  'catching-up': 'Catching up',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

/** Connection status pill. The text (not colour) carries the meaning. */
export function ConnectionPill({ state, fans }: { state: ConnState; fans: number | null }) {
  const ok = state === 'live';
  return (
    <p role="status" className="inline-flex items-center gap-2 rounded-full bg-stand px-3 py-1 text-sm">
      <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${ok ? 'live-dot bg-turf-ink' : state === 'offline' ? 'bg-leather-ink' : 'bg-rope'}`} />
      <span>{CONN_TEXT[state]}</span>
      {fans !== null && fans > 0 && <span className="text-haze">{fans.toLocaleString()} watching</span>}
    </p>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-leather/60 bg-stand p-4">
      <p className="font-semibold text-leather-ink">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="mt-3 min-h-11 rounded-lg bg-floodlight px-4 font-semibold text-night">
          Try again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl bg-stand p-5">
      <p className="font-score text-xl font-semibold">{title}</p>
      {children && <div className="mt-1 text-haze">{children}</div>}
    </div>
  );
}
