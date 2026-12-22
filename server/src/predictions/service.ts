/**
 * Over-by-over predictions.
 *
 * Locking:  a fan may predict any over of the CURRENT game that has not started.
 *           The insert runs in a transaction that reads the match row FOR SHARE,
 *           which serialises it with the simulator's (fenced) ball insert, so a
 *           pick can never sneak in after the over's first ball is committed.
 * One pick: UNIQUE (match, game, user, innings, over) -> 409 ALREADY_PREDICTED,
 *           safe even for two simultaneous requests.
 * Scoring:  when an over ends (6 legal balls, or the innings ends early), runs
 *           conceded (extras included) -> bucket; exact = 10 points, adjacent = 3.
 *           Idempotent: over_results has a primary key, so a replayed hook (e.g.
 *           after leader failover) can never score an over twice.
 * Void:     predictions for overs that will never be bowled (innings ended early).
 */
import { randomUUID } from 'node:crypto';
import { BUCKETS, bucketForRuns, type Ball, type Bucket, type LeaderboardRow } from '@krikbuzz/shared';
import type { Db, Queryable } from '../db';
import { isUniqueViolation } from '../db';
import type { GameState } from '../cricket/game';
import { HttpError } from '../http';
import type { MatchRow } from '../matches/repo';

export interface PlacedPrediction {
  id: string;
  innings: number;
  over: number;
  bucket: Bucket;
  gameNo: number;
}

export async function placePrediction(
  db: Db,
  matchId: string,
  userId: string,
  pick: { innings: number; over: number; bucket: Bucket },
): Promise<PlacedPrediction> {
  try {
    return await db.tx(async (q) => {
      const rows = await q.query<MatchRow>('SELECT * FROM matches WHERE id = $1 FOR SHARE', [matchId]);
      const m = rows[0];
      if (!m) throw new HttpError(404, 'MATCH_NOT_FOUND', `No match with id "${matchId}"`);
      if (!m.simulated) throw new HttpError(409, 'PREDICTIONS_CLOSED', 'Predictions open when this match starts');
      const started =
        pick.innings < m.current_innings ||
        (pick.innings === m.current_innings && (pick.over < m.current_over || (pick.over === m.current_over && m.over_started)));
      if (started) {
        throw new HttpError(409, 'PREDICTION_LOCKED', `Innings ${pick.innings} over ${pick.over} has already started; predictions are locked`);
      }
      const id = randomUUID();
      await q.query(
        `INSERT INTO predictions (id, match_id, game_no, user_id, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, matchId, m.current_game_no, userId, pick.innings, pick.over, pick.bucket],
      );
      return { id, innings: pick.innings, over: pick.over, bucket: pick.bucket, gameNo: m.current_game_no };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'ALREADY_PREDICTED', `You already predicted innings ${pick.innings} over ${pick.over}`);
    }
    throw err;
  }
}

function adjacent(b: Bucket): Bucket[] {
  const i = BUCKETS.indexOf(b);
  return BUCKETS.filter((_, j) => Math.abs(i - j) === 1);
}

export interface OverResult {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  runs: number;
  bucket: Bucket;
  ballSeq: number;
}

/**
 * Called by the simulator leader after every ball. Scores the over if this ball
 * ended it, and voids picks for overs that will never be bowled.
 * Returns the over result if one was (newly) scored.
 */
export async function scoreAfterBall(db: Db, ball: Ball, after: GameState): Promise<OverResult | null> {
  const inn = after.innings[ball.innings - 1];
  const overEnded = (ball.isLegal && inn.legalInOver === 0) || inn.complete;
  if (!overEnded) return null;

  const runs = inn.overRuns[ball.over - 1] ?? 0;
  const bucket = bucketForRuns(runs);
  const result = await db.tx(async (q: Queryable) => {
    const inserted = await q.query(
      `INSERT INTO over_results (match_id, game_no, innings, over_no, runs, bucket, ball_seq) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING RETURNING over_no`,
      [ball.matchId, ball.gameNo, ball.innings, ball.over, runs, bucket, ball.seq],
    );
    if (!inserted.length) return null; // already scored (idempotent)
    await q.query(
      `UPDATE predictions
          SET points = CASE WHEN bucket = $5 THEN 10 WHEN bucket = ANY($6::text[]) THEN 3 ELSE 0 END,
              status = 'scored', scored_at = now()
        WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4 AND status = 'pending'`,
      [ball.matchId, ball.gameNo, ball.innings, ball.over, bucket, adjacent(bucket)],
    );
    if (inn.complete) {
      // The innings ended early: later overs of this innings will never be bowled.
      await q.query(
        `UPDATE predictions SET status = 'void', scored_at = now()
          WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no > $4 AND status = 'pending'`,
        [ball.matchId, ball.gameNo, ball.innings, ball.over],
      );
    }
    return { matchId: ball.matchId, gameNo: ball.gameNo, innings: ball.innings, over: ball.over, runs, bucket, ballSeq: ball.seq };
  });
  return result;
}

interface LbRow {
  user_id: string;
  name: string;
  is_bot: boolean;
  points: number;
  predictions: number;
  correct: number;
  rank: number;
}

/**
 * Leaderboard straight from SQL (the source of truth): SUM(points) per fan.
 * scope 'all' = every game of this match (default), 'game' = current game only.
 */
export async function leaderboard(
  db: Queryable,
  matchId: string,
  opts: { scope: 'all' | 'game'; gameNo: number; limit: number; userId?: string | null },
): Promise<{ rows: LeaderboardRow[]; me: LeaderboardRow | null }> {
  const all = await db.query<LbRow>(
    `WITH totals AS (
       SELECT p.user_id, u.name, u.is_bot,
              COALESCE(SUM(p.points), 0)::int AS points,
              COUNT(*)::int AS predictions,
              COUNT(*) FILTER (WHERE p.points = 10)::int AS correct
         FROM predictions p JOIN users u ON u.id = p.user_id
        WHERE p.match_id = $1 AND ($2::int IS NULL OR p.game_no = $2) AND p.status <> 'void'
        GROUP BY p.user_id, u.name, u.is_bot
     )
     SELECT *, RANK() OVER (ORDER BY points DESC, correct DESC)::int AS rank
       FROM totals ORDER BY rank ASC, predictions ASC, name ASC`,
    [matchId, opts.scope === 'game' ? opts.gameNo : null],
  );
  const map = (r: LbRow): LeaderboardRow => ({
    rank: r.rank,
    userId: r.user_id,
    name: r.name,
    points: r.points,
    predictions: r.predictions,
    correct: r.correct,
    isBot: r.is_bot,
  });
  const mine = opts.userId ? all.find((r) => r.user_id === opts.userId) : undefined;
  const rows = all.slice(0, opts.limit).map(map);
  // A signed-in caller always finds their own row in the array, even outside the top N.
  if (mine && !rows.some((r) => r.userId === mine.user_id)) rows.push(map(mine));
  return { rows, me: mine ? map(mine) : null };
}

export async function myPredictions(db: Queryable, matchId: string, userId: string, gameNo: number) {
  const rows = await db.query<{ id: string; innings: number; over_no: number; bucket: Bucket; points: number; status: string; game_no: number }>(
    `SELECT id, innings, over_no, bucket, points, status, game_no FROM predictions
      WHERE match_id = $1 AND user_id = $2 AND game_no = $3 ORDER BY innings, over_no`,
    [matchId, userId, gameNo],
  );
  const results = await db.query<{ innings: number; over_no: number; runs: number; bucket: Bucket }>(
    'SELECT innings, over_no, runs, bucket FROM over_results WHERE match_id = $1 AND game_no = $2',
    [matchId, gameNo],
  );
  const byOver = new Map(results.map((r) => [`${r.innings}-${r.over_no}`, r]));
  return rows.map((r) => ({
    id: r.id,
    gameNo: r.game_no,
    innings: r.innings,
    over: r.over_no,
    bucket: r.bucket,
    points: r.points,
    status: r.status,
    actual: byOver.get(`${r.innings}-${r.over_no}`) ?? null,
  }));
}
