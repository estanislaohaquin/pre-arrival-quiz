export const MAX_SCORE = 4;
export const WEIGHT_GROWTH = 1.1;

/** Weight of the question at a 0-based position: 1, 1.1, 1.21, ... Rounded to remove float noise. */
export function weightAt(position: number): number {
  return Number((WEIGHT_GROWTH ** position).toFixed(8));
}

/**
 * 4 × (correct options selected ÷ correct options).
 * A guest can never select more options than there are correct ones, so ticking
 * every box is not a way to score 4. Callers must reject longer selections.
 */
export function scoreAnswer(correct: readonly string[], selected: readonly string[]): number {
  const picked = new Set(selected);
  if (correct.length === 0) throw new Error("a question needs at least one correct option");
  if (picked.size > correct.length) throw new Error("more options selected than allowed");
  const hits = correct.filter((id) => picked.has(id)).length;
  return (MAX_SCORE * hits) / correct.length;
}

export function finalScore(items: readonly { score: number; weight: number }[]): number {
  if (items.length === 0) throw new Error("cannot score an empty quiz");
  const total = items.reduce((sum, i) => sum + i.score * i.weight, 0);
  const weights = items.reduce((sum, i) => sum + i.weight, 0);
  // Rounded so that float noise can never decide a pass or a fail.
  return Number((total / weights).toFixed(6));
}
