/** Data access for matches and balls. Plain SQL, one function per question. */
import type { Ball, MatchSummary, PredictionWindow } from '@krikbuzz/shared';
import type { Queryable } from '../db';

export interface MatchRow {
  id: string;
  title: string;
  listed: boolean;
  sort_order: number;
  simulated: boolean;
  last_seq: number;
  leader_epoch: number;
  current_game_no: number;
  current_innings: number;
  current_over: number;
  over_started: boolean;
}

export const SEED_MATCHES = [
  { id: 'demo', title: 'Krikbuzz T20 Live (always on)', listed: true, sort: 0, simulated: true },
  { id: 'upcoming', title: 'Krikbuzz T20 Night Match (coming soon)', listed: true, sort: 10, simulated: false },
  // Hidden match used only by the scheduled live smoke test, so it never pollutes `demo`.
  { id: 'smoke', title: 'Smoke test match', listed: false, sort: 999, simulated: true },
];

export async function seedMatches(db: Queryable): Promise<void> {
  for (const m of SEED_MATCHES) {
    await db.query(
      `INSERT INTO matches (id, title, listed, sort_order, simulated) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO NOTHING`,
      [m.id, m.title, m.listed, m.sort, m.simulated],
    );
  }
}

export async function getMatchRow(db: Queryable, id: string): Promise<MatchRow | null> {
  const rows = await db.query<MatchRow>('SELECT * FROM matches WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export function rowToBall(r: { data: Ball; commentary: string | null }): Ball {
  return { ...r.data, commentary: r.commentary ?? r.data.commentary ?? null };
}

/** Every ball with seq > since, ascending, at most `limit`. */
export async function ballsSince(db: Queryable, matchId: string, since: number, limit: number, upTo?: number): Promise<Ball[]> {
  const rows = await db.query<{ data: Ball; commentary: string | null }>(
    `SELECT data, commentary FROM balls
      WHERE match_id = $1 AND seq > $2 AND ($4::int IS NULL OR seq <= $4)
      ORDER BY seq ASC LIMIT $3`,
    [matchId, since, limit, upTo ?? null],
  );
  return rows.map(rowToBall);
}

export async function gameBalls(db: Queryable, matchId: string, gameNo: number): Promise<Ball[]> {
  const rows = await db.query<{ data: Ball; commentary: string | null }>(
    'SELECT data, commentary FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq ASC',
    [matchId, gameNo],
  );
  return rows.map(rowToBall);
}

export async function lastBall(db: Queryable, matchId: string): Promise<Ball | null> {
  const rows = await db.query<{ data: Ball; commentary: string | null }>(
    'SELECT data, commentary FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
    [matchId],
  );
  return rows[0] ? rowToBall(rows[0]) : null;
}

export async function gameStartSeq(db: Queryable, matchId: string, gameNo: number): Promise<number | null> {
  const rows = await db.query<{ start_seq: number }>('SELECT start_seq FROM games WHERE match_id = $1 AND game_no = $2', [
    matchId,
    gameNo,
  ]);
  return rows[0]?.start_seq ?? null;
}

/**
 * The next over fans can still predict. Predictions lock when an over's first
 * delivery is bowled, so while over N is in progress the window is over N+1.
 */
export function predictionWindowFor(row: Pick<MatchRow, 'current_innings' | 'current_over' | 'over_started'>): PredictionWindow | null {
  let innings = row.current_innings as 1 | 2;
  let over = row.over_started ? row.current_over + 1 : row.current_over;
  if (over > 20) {
    if (innings === 2) return null; // the game is about to end; next game opens after it
    innings = 2;
    over = 1;
  }
  return { innings, over };
}

export function toSummary(row: MatchRow, last: Ball | null): MatchSummary {
  const live = row.simulated && row.last_seq > 0;
  const lastInGame = last && last.gameNo === row.current_game_no ? last : null;
  const window = row.simulated ? predictionWindowFor(row) : null;
  return {
    id: row.id,
    title: row.title,
    status: row.simulated ? 'live' : 'upcoming',
    isLive: live,
    gameNo: row.current_game_no,
    battingTeam: lastInGame?.battingTeam ?? null,
    bowlingTeam: lastInGame?.bowlingTeam ?? null,
    currentInnings: row.current_innings as 1 | 2,
    currentOver: row.current_over,
    nextOver: window?.over ?? null,
    predictionWindow: window,
    score: lastInGame?.score ?? null,
    lastSeq: row.last_seq,
  };
}

export async function listMatches(db: Queryable): Promise<MatchSummary[]> {
  const rows = await db.query<MatchRow>('SELECT * FROM matches WHERE listed = TRUE ORDER BY sort_order ASC, id ASC');
  return Promise.all(rows.map(async (r) => toSummary(r, await lastBall(db, r.id))));
}
