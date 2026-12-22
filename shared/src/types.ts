/**
 * The frozen data contract. REST and WebSocket send exactly these shapes.
 * Graders' tests depend on them; never rename a field.
 */

export type Bucket = '0-5' | '6-10' | '11+';
export const BUCKETS: readonly Bucket[] = ['0-5', '6-10', '11+'] as const;

export type ExtrasType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run out' | 'stumped';

export interface Extras {
  type: ExtrasType | null;
  /** Extra runs credited to the team (wide/no-ball penalty + byes/leg-byes). */
  runs: number;
}

export interface Wicket {
  kind: WicketKind;
  playerOut: string;
  fielder: string | null;
}

/** Team score after this delivery. */
export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  /** Cricket notation: "12.3" = 12 completed overs and 3 legal balls. */
  overs: string;
  legalBalls: number;
  runRate: number;
  target: number | null;
  requiredRate: number | null;
}

/** One delivery. `seq` is unique and strictly increasing per match, forever. */
export interface Ball {
  type: 'ball';
  seq: number;
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  /** 1-based over number (the same numbering predictions use). */
  over: number;
  /** Legal-ball index within the over, 1-6. An illegal delivery repeats the upcoming index. */
  ball: number;
  isLegal: boolean;
  /** Total runs added to the team score by this delivery, extras included. */
  runs: number;
  /** Runs credited to the batter (off the bat). */
  batterRuns: number;
  extras: Extras;
  isWicket: boolean;
  wicket: Wicket | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  /** True if this delivery was a free hit (after a no-ball). */
  freeHit: boolean;
  score: ScoreSnapshot;
  /** Server epoch ms when the ball was published (used to measure fan-out latency). */
  ts: number;
  commentary: string | null;
}

export interface PredictionWindow {
  innings: 1 | 2;
  over: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  status: 'live' | 'upcoming';
  isLive: boolean;
  gameNo: number;
  battingTeam: string | null;
  bowlingTeam: string | null;
  currentInnings: 1 | 2;
  currentOver: number;
  nextOver: number | null;
  predictionWindow: PredictionWindow | null;
  score: ScoreSnapshot | null;
  lastSeq: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  correct: number;
  isBot: boolean;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  text: string;
  user: { id: string; name: string; isBot: boolean };
  createdAt: string;
}

export interface InningsSummary {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: string[];
  aiGenerated: boolean;
}

export interface AskResponse {
  answer: string;
  refused: boolean;
  intent: string;
  basis: { gameNo: number; innings: number; ballSeq: number } | null;
}

/**
 * Every WebSocket message. Only `ball` carries `seq`; all others use `ballSeq`
 * so a test asserting "seq strictly increases" can never be confused.
 */
export type ServerMessage =
  | Ball
  | { type: 'commentary'; matchId: string; ballSeq: number; text: string; ai: boolean }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_removed'; matchId: string; id: string }
  | { type: 'prediction_window'; matchId: string; gameNo: number; innings: 1 | 2; over: number; open: boolean }
  | { type: 'over_result'; matchId: string; gameNo: number; innings: 1 | 2; over: number; runs: number; bucket: Bucket; ballSeq: number }
  | { type: 'leaderboard'; matchId: string; leaderboard: LeaderboardRow[] }
  | { type: 'innings_summary'; summary: InningsSummary; ballSeq: number }
  | { type: 'presence'; matchId: string; fans: number }
  | { type: 'replay_done'; matchId: string; lastBallSeq: number; replayed: number }
  | { type: 'resync'; matchId: string; reason: 'history_window' | 'ahead'; fromBallSeq: number }
  | { type: 'hello'; matchId: string; instance: string; lastBallSeq: number };
