/**
 * Regression evals from the 22 Dec audit of the live link. Every case here once gave
 * a confident WRONG answer (or let an ungrounded AI sentence through).
 */
import { describe, expect, it } from 'vitest';
import { AiGateway } from '../../server/src/ai/gateway';
import { AskService, REFUSAL, buildAnswer, factsForGuard, route, type Intent } from '../../server/src/ai/ask';
import { BLOCK_OVERS, ballFacts, Commentator } from '../../server/src/ai/commentary';
import { groundingGuard } from '../../server/src/ai/guard';
import { buildInningsSummary } from '../../server/src/ai/summary';
import { templateLine } from '../../server/src/ai/templates';
import { MemoryBus } from '../../server/src/bus/memory';
import { loadConfig } from '../../server/src/config';
import { nextBall } from '../../server/src/cricket/game';
import { TEAMS } from '../../server/src/cricket/players';
import { createRng } from '../../server/src/sim/rng';
import { fakeAi, noAi, play } from './fixtures';

const chase = play('eval-seed', 190);
const { game, balls } = chase;
const first = balls.filter((b) => b.innings === 1);
const [inn1, inn2] = game.innings;
const answerTo = (q: string) => {
  const r = route(q, game);
  return { r, a: buildAnswer(r.intent, game, r) };
};

describe('Ask: people and matches that are not in the data are refused', () => {
  it.each([
    'How many runs did Virat Kohli score?',
    'how many runs did virat kohli score',
    'How many sixes has MS Dhoni hit?',
    'How many fours did Rohit Sharma hit?',
    'How did Virat Kohli get out?',
    'kohli score?',
    'What is the score in the India vs Pakistan match?',
    'Tell me the score of the 2011 final',
    'What is the projected score?',
    'विराट ने कितने रन बनाए score',
  ])('%s', async (q) => {
    const r = await new AskService(noAi).answer(q, game, 190);
    expect(r).toMatchObject({ refused: true, answer: REFUSAL });
  });

  it('a real player who only shares a surname with ours is not answered as ours', async () => {
    const ours = inn1.batters[0].name;
    const surname = ours.split(' ')[1];
    expect((await new AskService(noAi).answer(`How many runs did Shardul ${surname} score?`, game, 190)).refused).toBe(true);
    expect((await new AskService(noAi).answer(`How many runs did ${surname} score?`, game, 190)).refused).toBe(false);
  });

  it('a team that is not playing this game is refused; a playing team gets its own innings', () => {
    const absent = ['Coastal Cyclones', 'Highland Hawks', 'Thar Falcons'].find((t) => !game.teams.includes(t))!;
    expect(route(`what is the ${absent} score`, game).intent).toBe('refuse');
    expect(answerTo(`what did ${inn1.battingTeam} score?`).a!.template).toContain(`${inn1.runs}/${inn1.wickets}`);
  });

  it('when the LLM classifier sees an unknown person, code refuses whatever intent it picked', async () => {
    const ai = fakeAi(() => '{"intent":"score","n":null,"person":"Virat Kohli"}');
    expect((await new AskService(ai).answer('How many runs did Virat Kohli score?', game, 190)).refused).toBe(true);
    const lazy = fakeAi(() => '{"intent":"score","n":null}'); // forgot to say whether a person was named
    expect((await new AskService(lazy).answer('How many runs did Virat Kohli score?', game, 190)).refused).toBe(true);
  });

  it('the classifier still rescues an oddly worded but answerable question', async () => {
    const ai = fakeAi((b) => (b.messages[0].content.includes('Classify') ? '{"intent":"top_scorer","n":null,"person":null}' : null));
    expect(await new AskService(ai).answer('whos the top scorrer yaar', game, 190)).toMatchObject({ refused: false, intent: 'top_scorer' });
  });
});

describe('Ask: the right statistic, checked against the raw balls', () => {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('first innings score is the first innings, not the live one', () => {
    for (const q of ['What was the first innings score?', 'score in the 1st innings']) {
      expect(answerTo(q).a!.template).toContain(`${sum(first.map((b) => b.runs))}/${first.filter((b) => b.isWicket).length}`);
    }
  });

  it('a statistic asked about one innings only uses that innings', () => {
    const top = Math.max(...inn1.batters.map((b) => b.runs));
    expect((answerTo('top scorer in the first innings').a!.facts as any).runs).toBe(top);
  });

  it('powerplay runs are overs 1 to 6', () => {
    const live = balls.filter((b) => b.innings === 2 && b.over <= 6);
    expect(answerTo('How many runs were scored in the powerplay?').a!.facts).toMatchObject({ runs: sum(live.map((b) => b.runs)) });
  });

  it('bowler questions name a bowler', () => {
    const all = game.innings.flatMap((i) => i.bowlers);
    expect((answerTo('Which bowler conceded the most runs?').a!.facts as any).runs).toBe(Math.max(...all.map((b) => b.runs)));
    const b = inn1.bowlers[0];
    expect(answerTo(`How many runs has ${b.name} conceded?`).r).toMatchObject({ intent: 'bowler_figures', player: b.name });
  });

  const CASES: Array<[string, Intent]> = [
    ['Who has the best economy?', 'best_economy'],
    ['Who has the best strike rate?', 'best_strike_rate'],
    ['Who hit the most sixes?', 'most_sixes'],
    ['who has hit the most fours', 'most_fours'],
    ['Which was the most expensive over?', 'costly_over'],
    ['which over went for the most runs', 'costly_over'],
    ['What was the highest partnership?', 'best_partnership'],
    ['Who took the last wicket?', 'last_wicket'],
    ['Who is bowling now?', 'current_bowler'],
    ['How many dot balls?', 'dots'],
    ['How many balls are left?', 'balls_left'],
    ['How many wickets have fallen?', 'score'],
    ['Who is winning?', 'score'],
  ];
  it.each(CASES)('%s -> %s, and its template is grounded', (q, intent) => {
    const { r, a } = answerTo(q);
    expect(r.intent).toBe(intent);
    const v = groundingGuard(a!.template, factsForGuard(a!), 'facts');
    expect(v, `${a!.template} -> ${v.reason}`).toMatchObject({ ok: true });
  });

  it('those answers match the balls', () => {
    const f = (q: string) => answerTo(q).a!.facts as any;
    const batters = game.innings.flatMap((i) => i.batters);
    expect(f('Who hit the most sixes?').sixes).toBe(Math.max(...batters.map((b) => b.sixes)));
    expect(f('How many dot balls?').dots).toBe(balls.filter((b) => b.innings === 2 && b.isLegal && b.runs === 0).length);
    expect(f('How many balls are left?').ballsLeft).toBe(120 - inn2.legalBalls);
    expect(f('What was the highest partnership?').runs).toBe(Math.max(...game.innings.flatMap((i) => i.partnerships.map((p) => p.runs))));
    expect(f('Which was the most expensive over?').runs).toBe(Math.max(...game.innings.flatMap((i) => i.overRuns.map((r) => r ?? 0))));
  });

  it.each(['how many sixes in the powerplay', 'who hit the last six', 'sixes in the last 5 overs', 'top scorer in the powerplay', 'how many wickets fell in over 5'])(
    'refuses a part-of-the-game statistic we do not compute, instead of giving a different one: %s',
    (q) => expect(route(q, game)).toMatchObject({ intent: 'refuse', confidence: 1 }),
  );
  it.each<[string, Intent]>([['how many wickets fell in the last 3 overs', 'last_overs'], ['which team is batting', 'score'], ['how many runs in the last over', 'last_overs']])('%s -> %s', (q, intent) => expect(route(q, game).intent).toBe(intent));
  it('team names read correctly in the possessive', () => {
    for (const q of ['Which was the most expensive over?', 'How many balls are left?']) expect(answerTo(q).a!.template).not.toContain("s's");
  });

  it.each<[string, Intent]>([
    ['who is the leading wicket taker', 'best_bowler'],
    ['highest wicket taker?', 'best_bowler'],
    ['top bowler', 'best_bowler'],
    ['name the top scorer', 'top_scorer'],
    ['what is the score of the demo match', 'score'],
    ['tell me the cricket score', 'score'],
    ['how much do they need to win', 'required_rate'],
    ['whats the runrate', 'run_rate'],
    ['who got out last?', 'fall_of_wickets'],
    ['who is winning right now', 'score'],
    ["what's the current score?", 'score'],
    ['how are they doing', 'score'],
    ['who has bowled the best so far', 'best_bowler'],
    ['how many no balls were bowled', 'extras'],
  ])('everyday wording: %s -> %s', (q, intent) => expect(route(q, game).intent).toBe(intent));

  it('a player who has not batted gets a straight answer, never the team total', () => {
    const benched = play('eval-seed', 30).game;
    const no11 = TEAMS.find((t) => t.name === benched.teams[0])!.players[10].name;
    for (const q of [`How many sixes has ${no11} hit?`, `How did ${no11} get out?`]) {
      const r = route(q, benched);
      expect(buildAnswer(r.intent, benched, r)!.template).toBe(`${no11} hasn't batted in this game yet.`);
    }
  });

  it('a player plus a statistic we only have for the team is refused', async () => {
    const bat = inn1.batters[0].name;
    const bowl = inn1.bowlers[0].name;
    for (const q of [`How many runs did ${bat} score in over 5?`, `How many runs did ${bat} score in the powerplay?`, `${bat} runs in the last 3 overs`, `How many dot balls has ${bowl} bowled?`, `How many wides has ${bowl} bowled?`]) {
      expect(await new AskService(noAi).answer(q, game, 190), q).toMatchObject({ refused: true });
    }
  });

  it('a named team means its own bowlers in a bowling question, and its own batters in a batting one', () => {
    expect((answerTo(`best ${inn1.bowlingTeam} bowler`).a!.facts as any).team).toBe(inn1.bowlingTeam);
    expect((answerTo(`${inn1.battingTeam} top scorer`).a!.facts as any).team).toBe(inn1.battingTeam);
    const b = inn1.bowlers[0];
    expect((answerTo(`figures of ${b.name} of ${inn1.bowlingTeam}`).a!.facts as any).runs).toBe(b.runs);
  });

  it('knows both players when a question names two in full', () => {
    const [a, b] = inn1.batters;
    expect(route(`how big was the partnership between ${a.name} and ${b.name}?`, game).intent).toBe('partnership');
  });

  it('every intent copes with a game that has only just started', () => {
    const start = play('eval-seed', 1).game;
    for (const [q] of CASES) {
      const r = route(q, start);
      expect(buildAnswer(r.intent, start, r)!.template.length).toBeGreaterThan(5);
    }
  });
});

describe('groundingGuard: a number must describe the right thing', () => {
  const facts = { name: 'Vihaan Mukherjee', team: 'Coastal Cyclones', runs: 21, balls: 9, fours: 3, sixes: 1, strikeRate: 233.33 };
  const g = factsForGuard({ facts, template: '', names: [facts.name, facts.team] });
  const ok = (t: string) => groundingGuard(t, g, 'facts').ok;
  it.each(['Vihaan Mukherjee has 21 off 9 balls.', 'Mukherjee has twenty-one runs from just nine balls, with three fours.', 'Mukherjee is striking at 233.3.'])('accepts: %s', (t) => expect(ok(t)).toBe(true));
  it.each([
    'Vihaan Mukherjee has 9 off 21 balls.',
    'Vihaan Mukherjee has 21 off 9 balls with 9 fours.',
    'Mukherjee has nine runs from twenty-one balls.',
    'Mukherjee has hit 3 sixes.',
    'Mukherjee took 3 wickets.',
    'Mukherjee broke the first record of the season.',
  ])('rejects: %s', (t) => expect(ok(t)).toBe(false));
  it('checks wickets/runs figures', () => {
    const b = factsForGuard({ facts: { name: 'Dev Tambe', wickets: 3, runs: 34, overs: '4.0', economy: 8.5 }, template: '', names: ['Dev Tambe'] });
    expect(groundingGuard('Dev Tambe has 3/34 from four overs.', b, 'facts').ok).toBe(true);
    expect(groundingGuard('Dev Tambe has 4/34 from 3 overs.', b, 'facts').ok).toBe(false);
    expect(groundingGuard('Dev Tambe took 4 wickets.', b, 'facts').ok).toBe(false);
  });
});

describe('commentary only says what this ball shows (real lines from the live link)', () => {
  const single = balls.find((b) => b.isLegal && b.batterRuns === 1)!;
  const bat = single.batter.split(' ')[1];
  const bowl = single.bowler.split(' ')[1];
  const ok = (t: string) => groundingGuard(t, ballFacts(single), 'ball').ok;
  it.each([`${bat} gets off the mark with a single.`, `${bowl} begins his spell with a single to ${bat}.`, `Another single added by ${bat}.`, `${bat} rotates the strike once more.`, `A quick single finishes ${bowl}'s over.`])('rejects: %s', (t) => expect(ok(t)).toBe(false));
  it.each([`${bat} picks up a single.`, `Easy single taken by ${bat}.`])('accepts: %s', (t) => expect(ok(t)).toBe(true));
});

describe('AI commentary fits the free tier', () => {
  const scripted = (calls: { n: number }) =>
    fakeAi((body) => {
      calls.n += 1;
      const d = JSON.parse(body.messages[1].content) as Array<{ i: number; batter: string; bowler: string }>;
      return JSON.stringify({ lines: d.map((x) => ({ i: x.i, t: `${x.bowler} steams in to ${x.batter}.` })) });
    });
  const tick = () => new Promise((r) => setTimeout(r, 15));

  it('one call covers a block of overs, and consecutive balls all get AI lines', async () => {
    const calls = { n: 0 };
    const c = new Commentator(scripted(calls), new MemoryBus(), 'block-seed');
    let { game: g } = play('block-seed', 1);
    c.maybePreRoll('demo', g, 2);
    await tick();
    let ai = 0;
    for (let seq = 2; seq <= 111; seq++) {
      const r = nextBall(g, createRng('block-seed', 'demo', 1, seq), { matchId: 'demo', seq, ts: 0 });
      if ((await c.lineFor(r.ball)).ai) ai += 1;
      g = r.next;
      c.maybePreRoll('demo', g, seq + 1);
      if (seq % 5 === 0) await tick();
    }
    expect(ai).toBe(110);
    expect(BLOCK_OVERS).toBeGreaterThanOrEqual(10);
    expect(calls.n).toBeLessThanOrEqual(3); // was 1 per over: 18 calls
  });

  it('a reply cut off half-way still gives the lines it finished', async () => {
    const ai = fakeAi((body) => {
      const d = JSON.parse(body.messages[1].content) as Array<{ i: number; bowler: string }>;
      const full = JSON.stringify({ lines: d.map((x) => ({ i: x.i, t: `In comes ${x.bowler}.` })) });
      return full.slice(0, Math.floor(full.length / 2));
    });
    const c = new Commentator(ai, new MemoryBus(), 'block-seed');
    const { game: g } = play('block-seed', 1);
    c.maybePreRoll('demo', g, 2);
    await tick();
    const ball = nextBall(g, createRng('block-seed', 'demo', 1, 2), { matchId: 'demo', seq: 2, ts: 0 }).ball;
    expect(await c.lineFor(ball)).toEqual({ text: `In comes ${ball.bowler}.`, ai: true });
  });

  it('a failed commentary call costs one request, not a second one on a model with a small limit', async () => {
    let n = 0;
    const config = loadConfig({ NODE_ENV: 'test', GROQ_API_KEY: 'fake', GEMINI_API_KEY: 'fake' });
    const ai = new AiGateway(config, null, (async () => ((n += 1), new Response('{}', { status: 503 }))) as any);
    await ai.complete({ purpose: 'commentary', tier: 'fast', system: '', user: '', timeoutMs: 100 });
    expect(n).toBe(1);
  });

  it('a changed ball drops the stale plan, and re-planning cannot be spammed', async () => {
    const calls = { n: 0 };
    const c = new Commentator(scripted(calls), new MemoryBus(), 'block-seed');
    let { game: g } = play('block-seed', 1);
    c.maybePreRoll('demo', g, 2);
    await tick();
    for (let seq = 2; seq < 8; seq++) {
      const forced = nextBall(g, createRng('block-seed', 'demo', 1, seq), { matchId: 'demo', seq, ts: 0, force: 'wicket' });
      expect((await c.lineFor(forced.ball)).ai).toBe(false);
      g = forced.next;
      c.maybePreRoll('demo', g, seq + 1);
      await tick();
    }
    expect(calls.n).toBe(1);
  });

  it('a quota refusal is visible in the stats (it used to be silent)', async () => {
    const config = { ...loadConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'fake' }), aiDailyCapCommentary: 0 };
    const ai = new AiGateway(config, null, (async () => new Response('{}')) as any, new MemoryBus());
    expect(await ai.complete({ purpose: 'commentary', tier: 'fast', system: '', user: '', timeoutMs: 100 })).toBeNull();
    expect(ai.stats.skippedDaily).toBe(1);
  });

  it('innings summaries use Gemini first, so they do not use up the model Ask needs', async () => {
    const hosts: string[] = [];
    const config = loadConfig({ NODE_ENV: 'test', GROQ_API_KEY: 'fake', GEMINI_API_KEY: 'fake' });
    const ai = new AiGateway(config, null, (async (u: string) => (hosts.push(new URL(u).host), new Response('{}', { status: 400 }))) as any);
    await buildInningsSummary(ai, play('eval-seed', 400).game, 1);
    expect(hosts[0]).toBe('generativelanguage.googleapis.com');
  });

  it('with nobody watching, a summary is written without the LLM', async () => {
    expect((await buildInningsSummary(null, play('eval-seed', 400).game, 1)).aiGenerated).toBe(false);
  });
});

describe('the fallback line bank (AI-written ahead of time)', () => {
  const all = Array.from({ length: 30 }, (_, i) => play(`bank-${i}`, 400).balls).flat().map((b, i) => ({ ...b, seq: i }));
  it('every line passes the same grounding guard as live AI lines', () => {
    for (const b of all) {
      const v = groundingGuard(templateLine(b), ballFacts(b), 'ball');
      expect(v, `${templateLine(b)} -> ${v.reason}`).toMatchObject({ ok: true });
    }
  });
  it('has enough variety not to read like a template', () => {
    const shapes = (pick: (b: (typeof all)[0]) => boolean) =>
      new Set(all.filter(pick).map((b) => [b.batter, b.bowler, b.nonStriker, b.wicket?.playerOut, b.wicket?.fielder].reduce<string>((t, n) => (n ? t.split(n.split(' ')[1]).join('#') : t), templateLine(b)).replace(/\d+/g, 'N'))).size;
    expect(shapes((b) => b.runs === 0 && !b.isWicket)).toBeGreaterThanOrEqual(12);
    expect(shapes((b) => b.isLegal && b.batterRuns === 1)).toBeGreaterThanOrEqual(12);
    expect(shapes((b) => b.isLegal && b.batterRuns === 4)).toBeGreaterThanOrEqual(10);
    expect(shapes((b) => b.isLegal && b.batterRuns === 6)).toBeGreaterThanOrEqual(10);
  });
});
