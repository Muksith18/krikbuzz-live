/**
 * One hook = the whole live state of a match page:
 * initial REST load (summary + recent balls) then the WebSocket for everything new.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Ball, MatchSummary, PredictionWindow, ServerMessage } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { MatchSocket, type ConnState } from '../realtime/socket';

export type FeedMessage = Exclude<ServerMessage, Ball>;
const KEEP = 400;

/** After any delivery of over N the next open over is N+1 (predictions lock when an over starts). */
export function windowAfter(b: Ball): PredictionWindow | null {
  const inningsOver = b.score.legalBalls >= 120 || (b.isWicket && b.score.wickets >= 10);
  const chased = b.innings === 2 && b.score.target !== null && b.score.runs >= b.score.target;
  if (b.innings === 2 && (inningsOver || chased)) return null;
  if (inningsOver || b.over >= 20) return b.innings === 1 ? { innings: 2, over: 1 } : null;
  return { innings: b.innings, over: b.over + 1 };
}

export function useMatchFeed(matchId: string) {
  const [summary, setSummary] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [fans, setFans] = useState<number | null>(null);
  const [caughtUp, setCaughtUp] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const listeners = useRef(new Set<(m: FeedMessage) => void>());

  useEffect(() => {
    let cancelled = false;
    let sock: MatchSocket | null = null;
    setError(null);

    void (async () => {
      try {
        const s = await api<MatchSummary>(`/api/matches/${encodeURIComponent(matchId)}`);
        if (cancelled) return;
        const since = Math.max(0, s.lastSeq - 300);
        const { balls: recent } = await api<{ balls: Ball[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
        if (cancelled) return;
        // Set summary and balls together: one render, no intermediate layout (avoids layout shift).
        setSummary(s);
        setBalls(recent.slice(-KEEP));
        const last = recent.length ? recent[recent.length - 1].seq : s.lastSeq;

        sock = new MatchSocket(matchId, last, {
          onBall(b) {
            setBalls((prev) => [...prev.slice(-(KEEP - 1)), b]);
            setSummary((prev) =>
              prev
                ? {
                    ...prev,
                    isLive: true,
                    lastSeq: b.seq,
                    gameNo: b.gameNo,
                    score: b.score,
                    battingTeam: b.battingTeam,
                    bowlingTeam: b.bowlingTeam,
                    currentInnings: b.innings,
                    currentOver: b.over,
                    predictionWindow: windowAfter(b),
                    nextOver: windowAfter(b)?.over ?? null,
                  }
                : prev,
            );
          },
          onMessage(m) {
            if (m.type === 'presence') setFans(m.fans);
            if (m.type === 'commentary') {
              setBalls((prev) => prev.map((b) => (b.seq === m.ballSeq ? { ...b, commentary: m.text } : b)));
            }
            listeners.current.forEach((l) => l(m));
          },
          onState(state, info) {
            setConn(state);
            if (state === 'live' && info?.replaying) setCaughtUp(info.replaying);
          },
        });
        sock.connect();
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Something went wrong loading this match.');
      }
    })();

    const onOnline = () => sock?.nudge();
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      sock?.close();
    };
  }, [matchId, reloadKey]);

  /** Subscribe to non-ball events (chat, leaderboard, summaries…). */
  const subscribe = useCallback((fn: (m: FeedMessage) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  const retry = useCallback(() => setReloadKey((k) => k + 1), []);
  const dismissCaughtUp = useCallback(() => setCaughtUp(null), []);

  return { summary, balls, conn, error, fans, caughtUp, dismissCaughtUp, subscribe, retry };
}
