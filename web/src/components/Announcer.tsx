import { useEffect, useRef, useState } from 'react';
import type { Ball } from '@krikbuzz/shared';

/**
 * Screen-reader announcements for the moments that matter (wickets, boundaries,
 * end of over), not every dot ball. Throttled so it never floods the reader,
 * and fans can mute it.
 */
export function Announcer({ balls }: { balls: Ball[] }) {
  const [muted, setMuted] = useState(() => localStorage.getItem('kb_announce_muted') === '1');
  const [text, setText] = useState('');
  const lastSeq = useRef<number | null>(null);
  const lastAt = useRef(0);

  useEffect(() => {
    const b = balls[balls.length - 1];
    if (!b) return;
    if (lastSeq.current === null) {
      lastSeq.current = b.seq; // don't announce history on first load
      return;
    }
    if (b.seq === lastSeq.current) return;
    lastSeq.current = b.seq;
    if (muted) return;
    const score = `${b.battingTeam} ${b.score.runs} for ${b.score.wickets} after ${b.score.overs} overs`;
    let msg = '';
    if (b.isWicket && b.wicket) msg = `Wicket. ${b.wicket.playerOut} is out, ${b.wicket.kind}. ${score}.`;
    else if (b.batterRuns === 6) msg = `Six by ${b.batter}. ${score}.`;
    else if (b.batterRuns === 4) msg = `Four by ${b.batter}. ${score}.`;
    else if (b.isLegal && b.ball === 6) msg = `End of over ${b.over}. ${score}.`;
    const now = Date.now();
    if (msg && (b.isWicket || now - lastAt.current > 4000)) {
      lastAt.current = now;
      setText(msg);
    }
  }, [balls, muted]);

  return (
    <>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {text}
      </div>
      <button
        type="button"
        aria-pressed={muted}
        onClick={() => {
          setMuted((m) => {
            localStorage.setItem('kb_announce_muted', m ? '0' : '1');
            return !m;
          });
        }}
        className="min-h-11 rounded-lg px-3 text-sm text-haze underline-offset-4 hover:underline"
      >
        {muted ? 'Turn on screen reader updates' : 'Mute screen reader updates'}
      </button>
    </>
  );
}
