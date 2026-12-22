/**
 * Fictional teams and players. Deliberately not real cricketers, so an LLM has
 * no "career stats" in its training data to leak into commentary or answers.
 */

export interface Player {
  name: string;
  /** 0.4 (tail-ender) .. 1.3 (top-order star) */
  batSkill: number;
  /** 0.7 (anchor) .. 1.4 (big hitter) */
  aggression: number;
  /** 0 = does not bowl; otherwise 0.8 .. 1.3 */
  bowlSkill: number;
}

export interface Team {
  name: string;
  short: string;
  /** Batting order, 11 players. Index 4 keeps wicket. Indices 5..10 bowl. */
  players: Player[];
}

const TEAM_NAMES: Array<[string, string]> = [
  ['Coastal Cyclones', 'CYC'],
  ['Highland Hawks', 'HAW'],
  ['Monsoon Mavericks', 'MAV'],
  ['Riverside Rhinos', 'RHI'],
  ['Thar Falcons', 'FAL'],
  ['Ghats Panthers', 'PAN'],
];

const FIRST = [
  'Aarav', 'Vihaan', 'Kabir', 'Ishaan', 'Reyansh', 'Advait', 'Dhruv', 'Arnav', 'Ayaan', 'Krish', 'Rudra',
  'Neel', 'Tejas', 'Omkar', 'Siddhant', 'Pranav', 'Harsh', 'Aniket', 'Kunal', 'Nikhil', 'Ritwik', 'Samar',
  'Tanmay', 'Vedant', 'Zubin', 'Farhan', 'Devansh', 'Parth', 'Shaurya', 'Atharv', 'Lakshay', 'Mihir',
  'Nachiket', 'Ojas', 'Pratyush', 'Raghav', 'Sahil', 'Tushar', 'Uday', 'Viraj', 'Yuvan', 'Aditya',
  'Chirag', 'Darsh', 'Eshan', 'Gaurang', 'Hrithik', 'Jatin', 'Kushal', 'Lohit', 'Madhav', 'Naman',
  'Orion', 'Pallav', 'Rohan', 'Sarthak', 'Trilok', 'Ujjwal', 'Vatsal', 'Yashas', 'Zoravar', 'Abhay',
  'Bhavin', 'Chaitanya', 'Dev', 'Ekansh', 'Girish',
];

const LAST = [
  'Varkey', 'Menon', 'Kulkarni', 'Bhatnagar', 'Saxena', 'Rathore', 'Deshpande', 'Mukherjee', 'Nair',
  'Pillai', 'Joshi', 'Hegde', 'Bhosale', 'Kamath', 'Ranade', 'Malhotra', 'Bajwa', 'Chatterjee', 'Talwar',
  'Sethi', 'Gokhale', 'Shetty', 'Desai', 'Pathak', 'Bhandari', 'Dutta', 'Kelkar', 'Mahajan', 'Naidu',
  'Purohit', 'Rege', 'Sabnis', 'Thakur', 'Upadhyay', 'Vaidya', 'Wagle', 'Agashe', 'Barve', 'Chitnis',
  'Dalvi', 'Ghosal', 'Hingorani', 'Ingle', 'Jambhekar', 'Karnik', 'Lele', 'Mhatre', 'Nadkarni',
  'Oak', 'Paranjpe', 'Raje', 'Sathe', 'Tambe', 'Ubale', 'Vartak', 'Wadkar', 'Apte', 'Bapat', 'Chavan',
  'Damle', 'Gadre', 'Haldankar', 'Inamdar', 'Joglekar', 'Khare', 'Limaye',
];

// Batting order profiles: [batSkill, aggression, bowlSkill]
const PROFILE: Array<[number, number, number]> = [
  [1.2, 1.15, 0], // opener
  [1.15, 1.0, 0], // opener
  [1.3, 1.05, 0], // No.3 star
  [1.1, 1.2, 0],
  [1.0, 1.25, 0], // keeper-batter
  [0.95, 1.3, 0.9], // all-rounder
  [0.85, 1.2, 1.0], // all-rounder
  [0.6, 1.1, 1.15],
  [0.5, 1.0, 1.2],
  [0.45, 0.9, 1.3],
  [0.4, 0.8, 1.25],
];

export const TEAMS: Team[] = TEAM_NAMES.map(([name, short], t) => ({
  name,
  short,
  players: PROFILE.map(([batSkill, aggression, bowlSkill], i) => ({
    // 11 consecutive first names per team (66 names) and a co-prime stride on surnames
    // keeps every full name unique.
    name: `${FIRST[t * 11 + i]} ${LAST[(t * 11 + i * 7) % LAST.length]}`,
    batSkill,
    aggression,
    bowlSkill,
  })),
}));

export const KEEPER_INDEX = 4;

/** Which two teams play game N, and who bats first. Deterministic from gameNo. */
export function teamsForGame(gameNo: number): { batFirst: Team; bowlFirst: Team } {
  const n = TEAMS.length;
  const a = (gameNo - 1) % n;
  const b = (a + 1 + Math.floor((gameNo - 1) / n)) % n;
  const t1 = TEAMS[a];
  const t2 = TEAMS[b === a ? (a + 1) % n : b];
  return gameNo % 2 === 1 ? { batFirst: t1, bowlFirst: t2 } : { batFirst: t2, bowlFirst: t1 };
}

export function findTeam(name: string): Team {
  const t = TEAMS.find((x) => x.name === name);
  if (!t) throw new Error(`unknown team ${name}`);
  return t;
}

/** Every proper noun the AI may legitimately use (players, teams, short codes). */
export const ROSTER_NAMES: string[] = TEAMS.flatMap((t) => [t.name, t.short, ...t.players.map((p) => p.name)]);
