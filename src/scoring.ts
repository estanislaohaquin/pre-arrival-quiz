export const MAX_SCORE = 4;
const WEIGHT_GROWTH = 1.1;

/** Weight of the question at a 0-based position: 1, 1.1, 1.21, ... Rounded to remove float noise. */
export function weightAt(position: number): number {
  return Number((WEIGHT_GROWTH ** position).toFixed(8));
}

/**
 * 4 × (correct options selected − wrong options selected) ÷ correct options, never below 0.
 * A guest can select any number of options, so wrong ones must cost points: otherwise
 * selecting everything would always score 4. With one correct answer this gives 4 or 0.
 */
export function scoreAnswer(correct: readonly string[], selected: readonly string[]): number {
  if (correct.length === 0) throw new Error("a question needs at least one correct option");
  const picked = [...new Set(selected)];
  const right = picked.filter((id) => correct.includes(id)).length;
  const wrong = picked.length - right;
  return (MAX_SCORE * Math.max(0, right - wrong)) / correct.length;
}

/**
 * Which of a question's rules the guest got wrong. A rule is missed when its correct option was not
 * selected, or when a wrong option about it was. A wrong option about no known rule costs points,
 * but is not blamed on any rule.
 */
export function missedRules(
  ruleKeys: readonly string[],
  ruleOfOption: Readonly<Record<string, { key: string } | undefined>>,
  correct: readonly string[],
  selected: readonly string[],
): Set<string> {
  const mistakes = [...correct.filter((id) => !selected.includes(id)), ...selected.filter((id) => !correct.includes(id))];
  const keys = mistakes.map((id) => ruleOfOption[id]?.key);
  return new Set(ruleKeys.filter((key) => keys.includes(key)));
}

/** Rounded down, so 69.9% is never shown as the 70% needed to pass. */
export function percentOf(score: number): number {
  return Math.floor(Number(((100 * score) / MAX_SCORE).toFixed(4)));
}

/** Average of the question scores by weight, so it stays between 0 and 4 for any number of questions. */
export function finalScore(items: readonly { score: number; weight: number }[]): number {
  if (items.length === 0) throw new Error("cannot score an empty quiz");
  const total = items.reduce((sum, i) => sum + i.score * i.weight, 0);
  const weights = items.reduce((sum, i) => sum + i.weight, 0);
  // Rounded so that float noise can never decide a pass or a fail.
  return Number((total / weights).toFixed(6));
}
