import { useEffect, useState } from 'react';
import { api } from '../lib/api';

/**
 * Bonus: opt in to a push notification for every wicket (even with the tab closed).
 *
 * iPhone rules this code follows:
 *  - Web push exists only for sites added to the Home Screen (iOS 16.4+), so in a Safari
 *    tab we explain how to install instead of hiding the button.
 *  - Notification.requestPermission() must be called directly in the tap: any `await`
 *    before it makes iOS ignore the request. So the server key is fetched in advance.
 */
export function WicketAlerts({ matchId }: { matchId: string }) {
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true);

  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [vapidKey, setVapidKey] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((s) => setOn(!!s)).catch(() => {});
    api<{ publicKey: string | null; enabled: boolean }>('/api/push/vapid')
      .then((r) => setVapidKey(r.enabled ? r.publicKey : null))
      .catch(() => {});
  }, [supported]);

  if (!supported && !(isIOS && !standalone)) return null;

  function toggle() {
    if (!supported) {
      setNote(
        'On iPhone, alerts work only for apps on the Home Screen: open this page in Safari (not inside WhatsApp), tap Share, then "Add to Home Screen". Open Krikbuzz from the Home Screen and tap "Get wicket alerts" there.',
      );
      return;
    }
    if (on) {
      void turnOff();
      return;
    }
    if (!vapidKey) {
      setNote('Wicket alerts are not available right now. Try again in a moment.');
      return;
    }
    // First thing in the tap (no await before it), as iOS requires.
    const permission = Notification.permission === 'granted' ? Promise.resolve('granted' as NotificationPermission) : Notification.requestPermission();
    void turnOn(permission, vapidKey);
  }

  async function turnOn(permissionPromise: Promise<NotificationPermission>, key: string) {
    setBusy(true);
    setNote(null);
    try {
      const permission = await permissionPromise;
      if (permission !== 'granted') {
        setNote(
          isIOS
            ? 'Notifications are off for Krikbuzz. Turn them on in Settings > Notifications > Krikbuzz, then try again.'
            : 'Notifications are blocked for this site. Allow them in your browser settings (private windows can’t receive them).',
        );
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      // Some browsers (or blocked push services) never answer: give up after 15 s with a clear message.
      const sub = await Promise.race([
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key).buffer as ArrayBuffer }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 15_000)),
      ]);
      await api('/api/push/subscribe', { body: { matchId, subscription: sub.toJSON() } });
      setOn(true);
      setNote("Done. You'll get a notification for every wicket.");
    } catch {
      setNote('Could not turn on wicket alerts in this browser.');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await api('/api/push/unsubscribe', { body: { endpoint: existing.endpoint } }).catch(() => {});
        await existing.unsubscribe();
      }
      setOn(false);
      setNote('Wicket alerts turned off.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-pressed={supported ? on : undefined}
        className={`min-h-11 shrink-0 rounded-full px-3 text-sm whitespace-nowrap disabled:opacity-60 ${on ? 'bg-turf/25 text-turf-ink' : 'bg-stand text-floodlight hover:bg-stand-2'}`}
      >
        {busy ? 'Working…' : on ? 'Alerts on' : 'Get wicket alerts'}
      </button>
      {/* Full-width message above the mobile tab bar: never widens the header row. */}
      {note && (
        <div role="status" className="fixed inset-x-3 bottom-20 z-50 flex items-start gap-3 rounded-xl border border-line bg-stand-2 p-3 text-sm shadow-lg sm:bottom-6 sm:left-auto sm:right-6 sm:max-w-sm">
          <p className="flex-1">{note}</p>
          <button type="button" onClick={() => setNote(null)} className="min-h-9 shrink-0 rounded-lg px-2 text-haze underline underline-offset-4">
            Close
          </button>
        </div>
      )}
    </>
  );
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
