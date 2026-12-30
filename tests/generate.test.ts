import { describe, expect, it } from "vitest";
import { generateQuiz, valuesIn, type GeneratedQuestion } from "../src/generate.js";
import type { Llm } from "../src/llm.js";
import { seeded } from "../src/random.js";
import { sha } from "../src/rules.js";
import { BUILDINGS, docOf, fakeLlm, goodQuestion } from "./helpers.js";

const run = (llm: Llm | null, id: string = "harbor-lofts", seed = "1", budgetMs = 5000) =>
  generateQuiz({
    doc: docOf(id), size: 6, rng: seeded(sha(seed)), llm, budgetMs,
    asked: { sections: new Map(), rules: new Map() },
  });

/** What must be true of any quiz, no matter what the LLM did. */
function expectUsable(questions: GeneratedQuestion[]) {
  expect(questions.length).toBe(6);
  for (const q of questions) {
    expect(new Set(q.options.map((o) => o.text)).size).toBe(4);
    const correct = q.options.filter((o) => o.correct).length;
    // One correct option per rule, so that every rule can be counted on its own.
    expect(correct).toBe(q.rules.length);
    expect(new Set(q.options.filter((o) => o.correct).map((o) => o.rule)).size).toBe(q.rules.length);
  }
}

describe.each(BUILDINGS)("without an LLM, %s", (id) => {
  it("always gets a full quiz, and its answers come from the rules", async () => {
    for (let i = 0; i < 100; i++) {
      const { questions } = await run(null, id, String(i));
      expectUsable(questions);
      for (const q of questions) {
        const source = q.rules.map((r) => r.text).join(" ");
        for (const o of q.options.filter((o) => o.correct)) expect(source).toContain(o.text);
      }
    }
  });

  it("never alters a limit, because the altered sentence could still be true", async () => {
    for (let i = 0; i < 100; i++) {
      for (const q of (await run(null, id, String(i))).questions.filter((q) => q.text.startsWith("Which of these"))) {
        for (const o of q.options.filter((o) => !o.correct)) {
          expect(o.text).not.toMatch(/taller than (?!2\.0 m)|staying past (?!10:00 PM)|come until (?!9:00 PM)/);
        }
      }
    }
  });
});

describe("with an LLM", () => {
  it("uses its questions when the checks and the verifier agree", async () => {
    const { llm, calls } = fakeLlm();
    const { questions, report } = await run(llm);
    expectUsable(questions);
    expect(report).toEqual({ llmQuestions: 6, fallbackQuestions: 0, rejections: [], errors: [] });
    expect(calls.map((c) => c.purpose)).toEqual(["write", "verify"]);
    // The verifier must not be told which options were marked as correct.
    expect(calls[1]!.user).not.toMatch(/"correct"/);
  });

  it.each<[string, (q: ReturnType<typeof goodQuestion>) => unknown, RegExp]>([
    ["a value that is not in the rules", (q) => ({ ...q, options: q.options.map((o, i) => (i === 0 ? { ...o, text: "You pay $999" } : o)) }), /\$999/],
    ["an invented quote", (q) => ({ ...q, options: q.options.map((o) => ({ ...o, evidence: "Breakfast is included every day." })) }), /not a quote/],
    ["repeated options", (q) => ({ ...q, options: q.options.map((o, i) => (i > 1 ? { ...o, text: "Same" } : o)) }), /same/],
    ["a correct option much longer than the others", (q) => ({ ...q, options: q.options.map((o, i) => (o.correct ? { ...o, text: "It is allowed, but only for guests who asked for it in advance" } : { ...o, text: `Never ${i}` })) }), /longer/],
    ["no correct option", (q) => ({ ...q, options: q.options.map((o) => ({ ...o, correct: false })) }), /correct option/],
    ["three options", (q) => ({ ...q, options: q.options.slice(1) }), /malformed/],
    ["a question with missing fields", (q) => ({ taskId: q.taskId }), /malformed/],
    ["null", () => null, /malformed/],
  ])("rejects %s, retries only that question and says why", async (_name, breakIt, reason) => {
    const { llm, calls } = fakeLlm({
      write: (t, round) => (t.taskId === "t1" && round === 1 ? breakIt(goodQuestion(t)) : goodQuestion(t)),
    });
    const { questions, report } = await run(llm);
    expectUsable(questions);
    expect(report.llmQuestions).toBe(6);
    expect(report.rejections).toHaveLength(1);
    expect(report.rejections[0]!.reason).toMatch(reason);
    const secondTry = JSON.parse(calls.filter((c) => c.purpose === "write")[1]!.user).tasks;
    expect(secondTry).toHaveLength(1);
  });

  it.each<[string, (q: ReturnType<typeof goodQuestion>) => unknown, RegExp]>([
    ["both correct options about the same rule", (q) => ({ ...q, options: q.options.map((o) => (o.correct ? { ...o, evidence: q.options[0]!.evidence } : o)) }), /different rule/],
    ["a hint about how many are correct", (q) => ({ ...q, text: "Which two statements are true here?" }), /how many/],
    ["three correct options", (q) => ({ ...q, options: q.options.map((o, i) => (i === 2 ? { ...o, correct: true } : o)) }), /1 correct option for each/],
  ])("rejects a multiple-answer question with %s", async (_name, breakIt, reason) => {
    const { llm } = fakeLlm({ write: (t, round) => (t.taskId === "t6" && round === 1 ? breakIt(goodQuestion(t)) : goodQuestion(t)) });
    const { report } = await run(llm);
    expect(report.rejections.map((r) => r.reason)).toEqual([expect.stringMatching(reason)]);
  });

  it("accepts a quote with the special hyphens and spaces some models write", async () => {
    const special = (text: string) => text.replaceAll("-", "\u2011").replaceAll(" ", "\u202f");
    const { llm } = fakeLlm({
      write: (t) => {
        const q = goodQuestion(t);
        return { ...q, options: q.options.map((o) => ({ ...o, evidence: special(o.evidence) })) };
      },
    });
    for (const id of BUILDINGS) {
      for (const seed of ["1", "2", "3", "4", "5"]) expect((await run(llm, id, seed)).report.rejections).toEqual([]);
    }
  });

  it("replaces a question the verifier keeps answering differently", async () => {
    const { llm } = fakeLlm({
      verify: (correct, taskId) => ({ taskId, correctOptions: taskId === "t2" ? [(correct[0]! % 4) + 1] : correct, answerable: true }),
    });
    const { questions, report } = await run(llm);
    expectUsable(questions);
    expect(questions.filter((q) => q.source === "fallback").map((q) => q.taskId)).toEqual(["t2"]);
    expect(report.rejections).toHaveLength(2);
  });

  it("rejects a question the verifier says the rules do not answer", async () => {
    const { llm } = fakeLlm({ verify: (correctOptions, taskId) => ({ taskId, correctOptions, answerable: false }) });
    const { questions, report } = await run(llm);
    expectUsable(questions);
    expect(report.fallbackQuestions).toBe(6);
  });

  it.each<[string, Llm]>([
    ["is down", async () => { throw new Error("LLM answered 503"); }],
    ["returns nonsense", async () => "hello" as unknown],
    ["fails only when verifying", async (req) => { if (req.purpose === "verify") throw new Error("timeout"); return fakeLlm().llm(req); }],
  ])("still gives a full quiz when the LLM %s", async (_name, llm) => {
    const { questions, report } = await run(llm);
    expectUsable(questions);
    expect(report.fallbackQuestions).toBe(6);
    expect(report.errors).toHaveLength(1);
  });
});

it("treats different spellings of a value as equal", () => {
  expect(valuesIn("4 PM, $18 and 2.0 m")).toEqual(valuesIn("4:00 pm, $18.00 and 2 m"));
});
