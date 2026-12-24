/**
 * Bonus: voice "Ask the match" for browsers without speech recognition (Firefox, Safari).
 * The browser records <= 8 s of audio; we transcribe it with Groq Whisper and run the
 * normal (grounded) Ask pipeline. Signed-in fans only, 5 per minute, 1 MB max.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { foldGame } from '../cricket/game';
import type { AppContext } from '../context';
import { HttpError, clientNetwork, rateLimit, requireUser } from '../http';
import { gameBalls } from '../matches/repo';
import { requireMatch } from './matches';

const AUDIO_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-m4a', 'audio/aac'];

export function voiceRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post<{ Params: { id: string } }>('/api/matches/:id/ask/voice', async (req) => {
    const user = await requireUser(ctx, req);
    if (!ctx.config.groqApiKey) throw new HttpError(503, 'VOICE_UNAVAILABLE', 'Voice questions are not configured; type your question instead');
    await rateLimit(ctx, `voice:${user.id}`, 5, 60_000, 'At most 5 voice questions a minute');
    await rateLimit(ctx, `voice-ip:${clientNetwork(req)}`, 10, 60_000, 'Too many voice questions from this network');
    await rateLimit(ctx, 'voice-global', 60, 60_000, 'Voice questions are busy right now; type your question instead');
    const row = await requireMatch(ctx, req.params.id);
    if (!req.isMultipart()) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the audio as multipart/form-data');
    const file = await req.file({ limits: { fileSize: 1024 * 1024, files: 1 } });
    if (!file) throw new HttpError(400, 'VALIDATION_ERROR', 'audio file is required');
    const type = file.mimetype.split(';')[0];
    if (!AUDIO_TYPES.includes(type)) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported audio type');
    const audio = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Audio must be under 1 MB (about 15 seconds)');

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type }), `question.${type.split('/')[1]}`);
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'en');
    form.append('response_format', 'json');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10_000);
    let transcript = '';
    try {
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: `Bearer ${ctx.config.groqApiKey}` },
        body: form,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`whisper ${res.status}`);
      transcript = String(((await res.json()) as { text?: string }).text ?? '').trim().slice(0, 500);
    } catch {
      throw new HttpError(502, 'TRANSCRIPTION_FAILED', "Couldn't understand the audio; try again or type your question");
    } finally {
      clearTimeout(t);
    }
    if (!transcript) throw new HttpError(422, 'NO_SPEECH', "Didn't catch a question; try again");

    const balls = await gameBalls(ctx.db, row.id, row.current_game_no);
    const game = balls.length ? foldGame(row.id, row.current_game_no, balls) : null;
    const llm = await ctx.bus.rateReserve(`rl:ask-llm:${clientNetwork(req)}`, randomUUID(), 5, 60_000);
    const answer = await ctx.ask.answer(transcript, game, balls.length ? balls[balls.length - 1].seq : row.last_seq, llm.ok);
    return { transcript, ...answer };
  });
}
