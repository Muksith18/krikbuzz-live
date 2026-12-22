import { useEffect, useState } from 'react';
import { api } from '../lib/api';

/** Bonus: opt in to a push notification for every wicket (even with the tab closed). */
export function WicketAlerts({ matchId }: { matchId: string }) {
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((s) => setOn(!!s)).catch(() => {});
  }, [supported]);

  // iPhone/iPad: Safari only offers web push to sites added to the Home Screen (iOS 16.4+).
  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true);
  if (!supported && isIOS && !standalone) {
    return (
      <div className="flex flex-col items-end gap-1">
        <button
          type="button"
          onClick={() =>
            setNote('iPhone only allows alerts for apps on the Home Screen: open this page in Safari (not inside WhatsApp), tap Share, then "Add to Home Screen". Open Krikbuzz from the Home Screen and tap "Get wicket alerts" there.')
          }
          className="min-h-11 rounded-full bg-stand px-3 text-sm text-floodlight hover:bg-stand-2"
        >
          Get wicket alerts
        </button>
        {note && (
          <p role="status" className="max-w-xs text-right text-xs text-haze">
            {note}
          </p>
        )}
      </div>
    );
  }
  if (!supported) return null;

  async function toggle() {
    setNote(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await api('/api/push/unsubscribe', { body: { endpoint: existing.endpoint } }).catch(() => {});
        await existing.unsubscribe();
        setOn(false);
        setNote('Wicket alerts turned off.');
        return;
      }
      const { publicKey, enabled } = await api<{ publicKey: string | null; enabled: boolean }>('/api/push/vapid');
      if (!enabled || !publicKey) {
        setNote('Wicket alerts are not available right now.');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setNote('Notifications are blocked for this site. Allow them in your browser settings (private windows can’t receive them).');
        return;
      }
      setNote('Turning on wicket alerts…');
      // Some browsers (or blocked push services) never answer: give up after 15 s with a clear message.
      const sub = await Promise.race([
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey).buffer as ArrayBuffer }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 15_000)),
      ]);
      await api('/api/push/subscribe', { body: { matchId, subscription: sub.toJSON() } });
      setOn(true);
      setNote("You'll get a notification for every wicket.");
    } catch {
      setNote('Could not turn on wicket alerts in this browser.');
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" onClick={toggle} aria-pressed={on} className={`min-h-11 rounded-full px-3 text-sm ${on ? 'bg-turf/25 text-turf-ink' : 'bg-stand text-floodlight hover:bg-stand-2'}`}>
        {on ? 'Wicket alerts on' : 'Get wicket alerts'}
      </button>
      {note && (
        <p role="status" className="max-w-xs text-right text-xs text-haze">
          {note}
        </p>
      )}
    </div>
  );
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
