/**
 * Stage 1 of moderation: a local, instant blocklist. It runs before the LLM so
 * obvious abuse is blocked (HTTP 422) even if the LLM is slow, rate-limited or down.
 *
 * Normalisation defeats simple evasion: lower-case, leetspeak (1->i, 0->o, @->a, $->s…),
 * punctuation between letters removed ("i.d.i.o.t" -> "idiot"), repeated letters
 * collapsed ("iddiooot" -> "idiot").
 * An allowlist of cricket slang prevents false positives ("he killed it", "murdered that six").
 * Milder, context-dependent words ("stupid shot", "pathetic bowling") are left to the LLM,
 * which can tell criticism of play from insults aimed at a person.
 */

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };

/** Cyrillic/Greek look-alikes commonly used to dodge filters ("іdіot" with Cyrillic і). */
const CONFUSABLES: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ӏ: 'l', к: 'k', м: 'm', т: 't', н: 'h',
  α: 'a', ο: 'o', ι: 'i', ν: 'v', τ: 't', κ: 'k', ρ: 'p', ε: 'e',
};

export function normalise(text: string): string {
  return text
    .normalize('NFKD') // decompose first (fullwidth/compatibility forms -> ASCII), then lower-case
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, '') // combining marks, zero-width and other format characters
    .replace(/[^\x00-\x7f]/gu, (c) => CONFUSABLES[c] ?? c)
    .replace(/(\p{L}|\d)[.\-_*]+(?=\p{L}|\d)/gu, '$1') // i.d.i.o.t -> idiot
    .replace(/[013457@$!]/g, (c) => LEET[c] ?? c)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cricket phrases that contain "violent" words but are harmless. */
const ALLOW_PHRASES = [
  'killed it',
  'kill it',
  'killing it',
  'murdered that',
  'murdered it',
  'murdered the',
  'destroyed the bowling',
  'kill the chase',
  'killer yorker',
];

/** Whole words (after normalisation) that are always blocked. */
const BLOCK_WORDS = [
  // profanity
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bullshit', 'bitch', 'bastard', 'asshole', 'dick', 'cunt', 'slut', 'whore',
  'wanker', 'prick', 'twat',
  // masked spellings (normalise() drops the * in "f*ck" -> "fck")
  'fck', 'fk', 'fuk', 'fking', 'fcking', 'fukin', 'sht', 'btch', 'biatch', 'ahole', 'azzhole', 'mf', 'stfu', 'wtf',
  // strong insults
  'idiot', 'idiots', 'moron', 'morons', 'dumbass', 'retard', 'retarded', 'imbecile', 'cretin', 'scumbag',
  // Hinglish abuse (romanised)
  'chutiya', 'chutiye', 'chutia', 'bhenchod', 'behenchod', 'madarchod', 'bsdk', 'bhosdike', 'bhosdi', 'gandu', 'gaandu',
  // ("chakka" is deliberately absent: in cricket Hindi it means a six.)
  'harami', 'kamina', 'kamine', 'randi', 'lavde', 'lund', 'lodu', 'kutta', 'kutte', 'kutti', 'ullu', 'gadha',
];

/** Phrases (matched on word boundaries after normalisation): threats, self-harm, insults aimed at "you". */
const BLOCK_PHRASES = [
  'kill yourself', 'kys', 'go die', 'hope you die', 'i will kill you', 'ill kill you', 'gonna kill you', 'kill you',
  'i will find you', 'i know where you live', 'rape', 'go back to your country',
  'you are stupid', 'you stupid', 'ur stupid', 'youre stupid', 'you are dumb', 'youre dumb', 'you loser', 'you are a loser',
  'you are trash', 'youre trash', 'shut up',
  'teri maa', 'teri behen', 'maa ki', 'behen ki', 'tera baap',
];

const WORD_SET = new Set(BLOCK_WORDS);
const PHRASE_RES = BLOCK_PHRASES.map((p) => new RegExp(`(^|[^a-z])${p.replace(/'/g, '').replace(/\s+/g, '\\s+')}([^a-z]|$)`));

export interface BlockResult {
  blocked: boolean;
  reason: string | null;
}

export function checkBlocklist(raw: string): BlockResult {
  let text = normalise(raw).replace(/'/g, '');
  for (const phrase of ALLOW_PHRASES) text = text.split(phrase).join(' ');
  if (PHRASE_RES.some((re) => re.test(text))) return { blocked: true, reason: 'threat or targeted insult' };
  const words = text.split(/[^\p{L}]+/u).filter(Boolean);
  for (const w of words) {
    const collapsed = w.replace(/(\p{L})\1+/gu, '$1');
    if (WORD_SET.has(w) || WORD_SET.has(collapsed)) return { blocked: true, reason: 'abusive language' };
  }
  return { blocked: false, reason: null };
}

/**
 * Degraded mode: used only when the LLM moderator is unavailable (outage or quota).
 * Milder, context-dependent insults that we normally leave to the LLM are blocked too,
 * so running out of AI quota makes moderation stricter, never looser.
 */
const MILD = new Set([
  'stupid', 'dumb', 'useless', 'clown', 'clowns', 'blind', 'sheep', 'brainless', 'trash', 'garbage', 'pathetic', 'loser', 'losers',
  'fool', 'fools', 'joker', 'idiotic', 'worthless', 'shameless', 'disgrace', 'hate', 'ugly', 'fat', 'noob', 'bakwas', 'pagal', 'bekaar',
]);

const collapse = (w: string) => w.replace(/(\p{L})\1+/gu, '$1');
const MILD_COLLAPSED = new Set([...MILD].map(collapse));

export function checkStrict(raw: string): BlockResult {
  const base = checkBlocklist(raw);
  if (base.blocked) return base;
  const words = normalise(raw).replace(/'/g, '').split(/[^\p{L}]+/u).filter(Boolean);
  return words.some((w) => MILD.has(w) || MILD_COLLAPSED.has(collapse(w))) ? { blocked: true, reason: 'strict mode (AI moderator unavailable)' } : { blocked: false, reason: null };
}
