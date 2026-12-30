import { describe, expect, it } from "vitest";
import { finalScore, scoreAnswer, weightAt } from "../src/scoring.js";

describe("scoreAnswer", () => {
  it("gives 4 or 0 on a single-answer question", () => {
    expect(scoreAnswer(["b"], ["b"])).toBe(4);
    expect(scoreAnswer(["b"], ["a"])).toBe(0);
  });

  it("is proportional to the correct options selected on a multiple-answer question", () => {
    expect(scoreAnswer(["a", "c"], ["a", "c"])).toBe(4);
    expect(scoreAnswer(["a", "c"], ["a", "b"])).toBe(2);
    expect(scoreAnswer(["a", "c"], ["a"])).toBe(2);
    expect(scoreAnswer(["a", "c"], ["b", "d"])).toBe(0);
    expect(scoreAnswer(["a", "b", "c"], ["a", "d", "c"])).toBeCloseTo(8 / 3);
  });

  it("ignores order and does not count the same option twice", () => {
    expect(scoreAnswer(["a", "c"], ["c", "a"])).toBe(4);
    expect(scoreAnswer(["a", "c"], ["a", "a"])).toBe(2);
  });

  it("does not let a guest tick every box", () => {
    expect(() => scoreAnswer(["a", "c"], ["a", "b", "c", "d"])).toThrow();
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
