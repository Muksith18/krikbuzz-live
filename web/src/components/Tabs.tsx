import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabDef {
  id: string;
  label: string;
  /** Short label + icon used in the mobile bottom bar. */
  short?: string;
  icon?: ReactNode;
}

/**
 * WAI-ARIA tabs (arrow keys, Home/End, automatic activation).
 * On phones the tab list becomes an app-style bottom bar (thumb-reachable, all 6 visible);
 * from the `sm` breakpoint up it is a regular row above the content.
 */
export function Tabs({ tabs, active, onChange, label }: { tabs: TabDef[]; active: string; onChange(id: string): void; label: string }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      onChange(tabs[next].id);
      refs.current[next]?.focus();
    }
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-line bg-night/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:static sm:flex sm:gap-1 sm:border-0 sm:bg-transparent sm:pb-0 sm:backdrop-blur-none"
    >
      {tabs.map((t, i) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={selected}
            aria-controls={`panel-${t.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
            className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold sm:min-h-11 sm:flex-row sm:rounded-lg sm:px-4 sm:font-score sm:text-lg ${
              selected ? 'text-rope sm:bg-floodlight sm:text-night' : 'text-haze hover:text-floodlight sm:hover:bg-stand'
            }`}
          >
            <span aria-hidden="true" className="sm:hidden">
              {t.icon}
            </span>
            <span className="sm:hidden">{t.short ?? t.label}</span>
            <span className="hidden sm:inline">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({ id, active, children }: { id: string; active: string; children: ReactNode }) {
  if (id !== active) return null;
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0} className="mt-3 rounded-xl focus-visible:outline-offset-4 sm:mt-4">
      {children}
    </div>
  );
}

/** Small stroke icons for the mobile tab bar (decorative; the label carries the meaning). */
const I = (d: string) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
export const TAB_ICONS = {
  live: I('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5v4l3 2'),
  scorecard: I('M4 5h16M4 10h16M4 15h10M4 20h7'),
  predict: I('M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'),
  table: I('M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 6h3v2a3 3 0 0 1-3 3M7 6H4v2a3 3 0 0 0 3 3'),
  chat: I('M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z'),
  ask: I('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z'),
};
