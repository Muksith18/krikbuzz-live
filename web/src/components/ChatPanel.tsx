import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ChatMessage } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth';
import type { FeedMessage } from '../hooks/useMatchFeed';
import { ErrorState, Skeleton } from './States';

export function ChatPanel({ matchId, subscribe }: { matchId: string; subscribe: (fn: (m: FeedMessage) => void) => () => void }) {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    api<{ messages: ChatMessage[] }>(`/api/matches/${matchId}/chat?limit=60`)
      .then((r) => setMessages(r.messages))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load chat.'));
  }, [matchId]);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.type === 'chat') setMessages((prev) => (prev && !prev.some((x) => x.id === m.message.id) ? [...prev.slice(-199), m.message] : prev));
        if (m.type === 'chat_removed') setMessages((prev) => prev?.filter((x) => x.id !== m.id) ?? prev);
      }),
    [subscribe],
  );

  // Keep the newest message in view unless the fan scrolled up to read history.
  useEffect(() => {
    const el = listRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || cooldown > 0) return;
    setSending(true);
    setSendError(null);
    try {
      const r = await api<{ message: ChatMessage }>(`/api/matches/${matchId}/chat`, { body: { text } });
      setMessages((prev) => (prev && !prev.some((x) => x.id === r.message.id) ? [...prev, r.message] : prev));
      setText('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setCooldown(err.retryAfter ?? 5);
        setSendError('Slow down: 5 messages every 10 seconds.');
      } else if (err instanceof ApiError && err.status === 422) {
        setSendError("That message wasn't posted: keep it about the cricket and be kind to other fans.");
      } else {
        setSendError(err instanceof ApiError ? err.message : 'Message not sent. Try again.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="chat-h" className="flex flex-col gap-3">
      <h2 id="chat-h" className="font-score text-2xl font-semibold">
        Fan chat
      </h2>
      {error && <ErrorState message={error} />}
      {!messages && !error && <Skeleton className="h-64" />}
      {messages && (
        <ol ref={listRef} aria-label="Chat messages" aria-live="off" className="max-h-[55vh] min-h-48 space-y-2 overflow-y-auto rounded-xl bg-stand p-3">
          {messages.length === 0 && <li className="p-2 text-haze">Be the first to say something about the match.</li>}
          {messages.map((m) => (
            <li key={m.id} className={`rounded-lg px-3 py-2 ${m.user.id === user?.id ? 'bg-stand-2' : ''}`}>
              <p className="text-sm">
                <span className="font-semibold">{m.user.name}</span>
                {m.user.isBot && <span className="ml-1.5 rounded bg-night px-1 text-xs text-haze">bot</span>}
                <time className="ml-2 text-xs text-haze" dateTime={m.createdAt}>
                  {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </time>
              </p>
              <p className="break-words">{m.text}</p>
            </li>
          ))}
        </ol>
      )}
      {user ? (
        <form onSubmit={send} className="flex flex-col gap-2" aria-describedby={sendError ? 'chat-error' : undefined}>
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <div className="flex gap-2">
            <input
              id="chat-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={280}
              placeholder="Say something about the match"
              autoComplete="off"
              className="min-h-11 flex-1 rounded-lg border border-line bg-night px-3 placeholder:text-haze/70"
            />
            <button type="submit" disabled={sending || cooldown > 0 || !text.trim()} className="min-h-11 rounded-lg bg-floodlight px-4 font-semibold text-night disabled:opacity-50">
              {cooldown > 0 ? `Wait ${cooldown}s` : 'Send'}
            </button>
          </div>
          <div className="flex justify-between text-xs text-haze">
            <span id="chat-error" role={sendError ? 'alert' : undefined} className={sendError ? 'text-leather-ink' : ''}>
              {sendError ?? 'Messages are checked by moderation before they appear.'}
            </span>
            <span aria-hidden="true">{text.length}/280</span>
          </div>
        </form>
      ) : (
        <p className="rounded-lg bg-stand p-3 text-sm">
          <Link to="/login" state={{ from: `/match/${matchId}` }} className="font-semibold underline underline-offset-4">
            Sign in
          </Link>{' '}
          to join the chat.
        </p>
      )}
    </section>
  );
}
