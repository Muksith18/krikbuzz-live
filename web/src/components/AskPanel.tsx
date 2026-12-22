import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AskResponse } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth';

interface QA {
  q: string;
  a: AskResponse | null;
  error?: string;
}

const SUGGESTIONS = ['Who is the top scorer?', "What's the score?", 'Who is the best bowler?', 'What is the required run rate?', 'How many sixes so far?', 'Runs in the last 5 overs?'];

type SR = { start(): void; stop(): void; onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null; lang: string; interimResults: boolean };
const SpeechRecognitionCtor: (new () => SR) | undefined =
  typeof window !== 'undefined' ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : undefined;
const canRecord = typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

export function AskPanel({ matchId }: { matchId: string }) {
  const { user } = useAuth();
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<QA[]>([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(() => localStorage.getItem('kb_speak') === '1');
  const recRef = useRef<SR | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);

  useEffect(() => () => recRef.current?.stop(), []);

  function say(text: string) {
    if (!speak || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-IN';
    window.speechSynthesis.speak(u);
  }

  async function ask(q: string) {
    const clean = q.trim();
    if (!clean || busy) return;
    setBusy(true);
    setQuestion('');
    setHistory((h) => [{ q: clean, a: null }, ...h].slice(0, 20));
    try {
      const a = await api<AskResponse>(`/api/matches/${matchId}/ask`, { body: { question: clean } });
      setHistory((h) => h.map((x, i) => (i === 0 ? { ...x, a } : x)));
      say(a.answer);
    } catch (err) {
      const error = err instanceof ApiError ? err.message : 'No answer right now. Try again.';
      setHistory((h) => h.map((x, i) => (i === 0 ? { ...x, error } : x)));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  /** Voice input: the browser's speech recognition, or record + server-side transcription. */
  async function voice() {
    if (listening) {
      recRef.current?.stop();
      mediaRef.current?.stop();
      return;
    }
    if (SpeechRecognitionCtor) {
      const rec = new SpeechRecognitionCtor();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.onresult = (e: any) => {
        const text = e.results?.[0]?.[0]?.transcript ?? '';
        setQuestion(text);
        void ask(text);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recRef.current = rec;
      setListening(true);
      rec.start();
      return;
    }
    if (!canRecord || !user) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const form = new FormData();
        form.append('audio', blob, 'question');
        setBusy(true);
        try {
          const res = await fetch(`/api/matches/${matchId}/ask/voice`, { method: 'POST', body: form, headers: { authorization: `Bearer ${localStorage.getItem('kb_token')}` } });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error ?? 'Voice question failed');
          setHistory((h) => [{ q: data.transcript, a: data }, ...h].slice(0, 20));
          say(data.answer);
        } catch (err) {
          setHistory((h) => [{ q: 'Voice question', a: null, error: (err as Error).message }, ...h]);
        } finally {
          setBusy(false);
        }
      };
      mediaRef.current = recorder;
      setListening(true);
      recorder.start();
      setTimeout(() => recorder.state === 'recording' && recorder.stop(), 8000);
    } catch {
      setListening(false);
    }
  }

  const voiceAvailable = !!SpeechRecognitionCtor || (canRecord && !!user);
  return (
    <section aria-labelledby="ask-h" className="space-y-3">
      <h2 id="ask-h" className="font-score text-2xl font-semibold">
        Ask the match
      </h2>
      <p className="text-sm text-haze">Answers come only from this match's ball-by-ball data. If the data can't answer it, you'll be told so.</p>
      <form onSubmit={submit} className="flex gap-2">
        <label htmlFor="ask-input" className="sr-only">
          Your question
        </label>
        <input
          id="ask-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="Who is the top scorer?"
          className="min-h-11 flex-1 rounded-lg border border-line bg-night px-3 placeholder:text-haze/70"
        />
        {voiceAvailable && (
          <button
            type="button"
            onClick={voice}
            aria-pressed={listening}
            aria-label={listening ? 'Stop listening' : 'Ask with your voice'}
            className={`min-h-11 min-w-11 rounded-lg border px-3 ${listening ? 'live-dot border-leather bg-leather text-white' : 'border-line bg-stand'}`}
          >
            {listening ? (
              <span aria-hidden="true">■</span>
            ) : (
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mx-auto">
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
            )}
          </button>
        )}
        <button type="submit" disabled={busy || !question.trim()} className="min-h-11 rounded-lg bg-floodlight px-4 font-semibold text-night disabled:opacity-50">
          Ask
        </button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" onClick={() => void ask(s)} className="min-h-9 rounded-full bg-stand px-3 text-sm hover:bg-stand-2">
            {s}
          </button>
        ))}
        {'speechSynthesis' in window && (
          <label className="ml-auto flex min-h-9 items-center gap-2 text-sm text-haze">
            <input
              type="checkbox"
              checked={speak}
              onChange={(e) => {
                setSpeak(e.target.checked);
                localStorage.setItem('kb_speak', e.target.checked ? '1' : '0');
              }}
            />
            Read answers aloud
          </label>
        )}
      </div>
      <ol aria-live="polite" className="space-y-3">
        {history.length === 0 && <li className="rounded-xl bg-stand p-4 text-haze">Ask anything about this match: scores, players, overs, partnerships.</li>}
        {history.map((x, i) => (
          <li key={`${x.q}-${history.length - i}`} className="rounded-xl bg-stand p-4">
            <p className="text-sm text-haze">You asked: {x.q}</p>
            {x.error ? (
              <p role="alert" className="mt-1 text-leather-ink">
                {x.error}
              </p>
            ) : x.a ? (
              <>
                <p className={`mt-1 leading-snug ${x.a.refused ? 'text-haze' : ''}`}>{x.a.answer}</p>
                {x.a.basis && (
                  <p className="mt-1 text-xs text-haze">
                    Based on game {x.a.basis.gameNo}, innings {x.a.basis.innings}, up to ball {x.a.basis.ballSeq}
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-haze">Checking the match data…</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
