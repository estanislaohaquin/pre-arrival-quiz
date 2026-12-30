import { describe, expect, it } from "vitest";
import { finalScore, missedRules, percentOf, scoreAnswer, weightAt } from "../src/scoring.js";

describe("scoreAnswer", () => {
  it("gives 4 or 0 on a single-answer question", () => {
    expect(scoreAnswer(["b"], ["b"])).toBe(4);
    expect(scoreAnswer(["b"], ["a"])).toBe(0);
  });

  it("is proportional to the correct options selected on a multiple-answer question", () => {
    expect(scoreAnswer(["a", "c"], ["a", "c"])).toBe(4);
    expect(scoreAnswer(["a", "c"], ["a"])).toBe(2);
    expect(scoreAnswer(["a", "c"], ["b"])).toBe(0);
  });

  it("takes away the same for a wrong option as it gives for a correct one, never below 0", () => {
    expect(scoreAnswer(["a", "c"], ["a", "b", "c"])).toBe(2);
    expect(scoreAnswer(["a", "c"], ["a", "b"])).toBe(0);
    expect(scoreAnswer(["a", "c"], ["b", "d"])).toBe(0);
  });

  it("gives nothing for selecting everything", () => {
    expect(scoreAnswer(["a", "c"], ["a", "b", "c", "d"])).toBe(0);
  });

  it("ignores order and does not count the same option twice", () => {
    expect(scoreAnswer(["a", "c"], ["c", "a"])).toBe(4);
    expect(scoreAnswer(["a", "c"], ["a", "a"])).toBe(2);
  });
});

describe("missedRules", () => {
  const about = { a: { key: "R1" }, b: { key: "R1" }, c: { key: "R2" } };
  const missed = (selected: string[]) => [...missedRules(["R1", "R2"], about, ["a", "c"], selected)];

  it("counts each rule of a question on its own", () => {
    expect(missed(["a", "c"])).toEqual([]);
    expect(missed(["a"])).toEqual(["R2"]);
    expect(missed(["c"])).toEqual(["R1"]);
  });

  it("counts a wrong option against its rule, even when the correct one was also selected", () => {
    expect(missed(["a", "b", "c"])).toEqual(["R1"]);
  });

  it("blames no rule for a wrong option about something else", () => {
    expect(missed(["a", "c", "d"])).toEqual([]);
  });
});

describe("weights and final score", () => {
  it("grows 10% per question, starting at 1.0", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(weightAt)).toEqual([
      1, 1.1, 1.21, 1.331, 1.4641, 1.61051, 1.771561, 1.9487171,
    ]);
  });

  it("is a weighted average, checked by hand", () => {
    // (4×1 + 0×1.1 + 2×1.21) ÷ (1 + 1.1 + 1.21) = 6.42 ÷ 3.31
    const scores = [4, 0, 2].map((score, i) => ({ score, weight: weightAt(i) }));
    expect(finalScore(scores)).toBeCloseTo(6.42 / 3.31, 6);
  });

  it("shows a percentage that never makes a fail look like a pass", () => {
    expect([0, 1.11, 2.79, 2.799659, 2.8, 4].map(percentOf)).toEqual([0, 27, 69, 69, 70, 100]);
  });

  it("stays between 0 and 4", () => {
    const all = (score: number) => finalScore([0, 1, 2, 3, 4, 5].map((i) => ({ score, weight: weightAt(i) })));
    expect(all(4)).toBe(4);
    expect(all(0)).toBe(0);
  });

  it("makes a late mistake cost more than an early one", () => {
    const missing = (wrong: number) =>
      finalScore([0, 1, 2, 3, 4, 5].map((i) => ({ score: i === wrong ? 0 : 4, weight: weightAt(i) })));
    expect(missing(0)).toBeCloseTo(3.48, 2);
    expect(missing(5)).toBeCloseTo(3.17, 2);
  });
});
