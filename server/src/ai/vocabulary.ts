/**
 * Words a fan can use in a question about THIS match. Any other word (after removing our
 * own player and team names) means the question mentions something we don't know, e.g.
 * "Kohli" or "Pakistan", so the router must not answer it with some other statistic.
 * A list instead of "looks like a name" because voice input has no capital letters.
 */
const WORDS = new Set(
  `a an the this that these those it its he she they them their his her him we us our you your i me my mine
  is are was were be been being am do does did done doing has have had having can could would will may might
  who whos whose whom what whats which when where why how and or but so if then than as at by for from in into of off on onto to with
  about after before during between over under up down out through till until per each every any all some no not dont isnt arent wasnt hasnt havent
  please pls tell show give say get got gets getting find know want see check explain describe let lets
  hey hi hello ok okay bro bhai yaar mate sir thanks thank hmm um uh well just only also too very really quite actually exactly
  now right currently current still yet so far today tonight latest recent recently moment present ongoing live going go goes went gone on happening happen happened
  match game games matches innings inning side sides team teams first second third fourth fifth sixth seventh eighth ninth tenth 1st 2nd 3rd
  one two three four five six seven eight nine ten eleven twelve last previous next final finally end ended ending finish finished start started starting begin began
  score scores scored scoring scorer scorers scorecard scoreboard situation status update updates summary recap state position
  run runs rate rr rrr crr nrr target chase chasing chased required require requires asking need needs needed win wins winning won winner lose losing lost loser ahead behind lead leads leading leader result results tied tie draw
  bat bats batted batting batter batters batsman batsmen striker strike nonstriker opener openers opening crease facing face faced faces playing play played plays
  bowl bowls bowled bowler bowlers bowling spell figures figure economy economical econ expensive costly costliest cheap cheapest conceded concede concedes given gave leaked spent maiden maidens
  wicket wickets wkt wkts taken take takes took fall fallen fell falls dismissed dismissal dismissals dismiss caught lbw stumped fielder catch catches caused
  over overs ball balls delivery deliveries dot dots legal remaining left remain bowlout
  boundary boundaries fours sixes maximum maximums hit hits hitting struck smashed made makes make
  extra extras wide wides noball noballs bye byes legbye legbyes leg
  partnership partnerships stand stands pair together added
  powerplay death middle
  top highest high higher best better good most more many much maximum max least lowest low fewest less biggest big largest longest long fastest quickest slowest great worst
  total totals number numbers count overall combined both either other others same against vs versus there here ever player players man guy people person anyone somebody someone nobody stat stats data
  taker takers name names named called cricket demo performer performers performing performance runrate strikerate didnt theyre theres heres cant wont
  s t re ve ll m d st nd rd th`.split(/\s+/),
);

/** Words of the question that are neither match vocabulary nor in `known` (lower-case name parts). */
export function unknownWords(question: string, known: Set<string>): string[] {
  const words = question.toLowerCase().replace(/['’]s\b/g, '').replace(/['’]/g, '').match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  return words.filter((w) => !WORDS.has(w) && !known.has(w));
}
