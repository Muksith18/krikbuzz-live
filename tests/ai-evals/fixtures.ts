/** Shared fixtures for the AI evals: seeded games and a scripted (fake) LLM. */
import type { Ball } from '@krikbuzz/shared';
import { AiGateway } from '../../server/src/ai/gateway';
import { loadConfig } from '../../server/src/config';
import { newGame, nextBall, type GameState } from '../../server/src/cricket/game';
import { createRng } from '../../server/src/sim/rng';

export function play(secret: string, upToBalls: number): { game: GameState; balls: Ball[] } {
  let game = newGame('demo', 1);
  const balls: Ball[] = [];
  for (let seq = 1; seq <= upToBalls && !game.complete; seq++) {
    const r = nextBall(game, createRng(secret, 'demo', 1, seq), { matchId: 'demo', seq, ts: seq });
    balls.push(r.ball);
    game = r.next;
  }
  return { game, balls };
}

/**
 * A fake LLM: returns whatever the test scripts, through the real gateway code path.
 * `reply` always gets the OpenAI-style body ({messages:[system, user]}), for both providers.
 */
export function fakeAi(reply: (body: any) => string | null): AiGateway {
  const config = loadConfig({ NODE_ENV: 'test', GROQ_API_KEY: 'fake', GEMINI_API_KEY: 'fake' });
  const fetchImpl = (async (url: string, init: any) => {
    const raw = JSON.parse(init.body);
    const gemini = url.includes('googleapis');
    const text = reply(gemini ? { messages: [{ content: raw.systemInstruction.parts[0].text }, { content: raw.contents[0].parts[0].text }] } : raw);
    if (text === null) return new Response('{}', { status: 503 });
    const body = gemini ? { candidates: [{ content: { parts: [{ text }] } }] } : { choices: [{ message: { content: text } }] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return new AiGateway(config, null, fetchImpl);
}
export const noAi = new AiGateway(loadConfig({ NODE_ENV: 'test' }), null);
