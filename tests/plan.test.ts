import { describe, expect, it } from "vitest";
import { planQuiz, type PlanInput, type Task } from "../src/plan.js";
import { seeded } from "../src/random.js";
import { sha } from "../src/rules.js";
import { BUILDINGS, docOf } from "./helpers.js";

const none = () => ({ sections: new Map<string, number>(), rules: new Map<string, number>() });
const plan = (id: string, extra: Partial<PlanInput> = {}, seed = "1") =>
  planQuiz({ doc: docOf(id), size: 6, rng: seeded(sha(seed)), asked: none(), ...extra });

function count(asked: ReturnType<typeof none>, tasks: Task[]) {
  for (const t of tasks) {
    asked.sections.set(t.rules[0]!.section, (asked.sections.get(t.rules[0]!.section) ?? 0) + 1);
    for (const r of t.rules) asked.rules.set(r.key, (asked.rules.get(r.key) ?? 0) + 1);
  }
}

describe.each(BUILDINGS)("plan for %s", (id) => {
  it("picks 6 different sections, with the 2 multiple-answer questions last", () => {
    for (let i = 0; i < 50; i++) {
      const tasks = plan(id, {}, String(i));
      expect(new Set(tasks.map((t) => t.rules[0]!.section)).size).toBe(6);
      expect(tasks.map((t) => t.rules.length)).toEqual([1, 1, 1, 1, 2, 2]);
    }
  });

  it("asks about every rule before long, instead of always the same ones", () => {
    const asked = none();
    const doc = docOf(id);
    let guests = 0;
    while (asked.rules.size < doc.rules.length && guests < 30) count(asked, plan(id, { asked }, String(guests++)));
    expect(asked.rules.size).toBe(doc.rules.length);
    const perSection = [...asked.sections.values()];
    expect(Math.max(...perSection) - Math.min(...perSection)).toBeLessThanOrEqual(1);
  });

  it("puts missed rules first in a retake and never repeats known ones", () => {
    for (let i = 0; i < 50; i++) {
      const first = plan(id, {}, `a${i}`);
      const missedRules = [first[1]!, first[5]!].flatMap((t) => t.rules);
      const missed = new Map(missedRules.map((r) => [r.key, ["old question"]]));
      const known = new Set(first.flatMap((t) => t.rules).filter((r) => !missed.has(r.key)).map((r) => r.key));
      const retake = plan(id, { missed, known }, `b${i}`);
      const keys = retake.flatMap((t) => t.rules.map((r) => r.key));
      expect(keys).toEqual(expect.arrayContaining([...missed.keys()]));
      expect(keys.filter((k) => known.has(k))).toEqual([]);
      expect(retake.filter((t) => t.alreadyAsked.length > 0).length).toBeGreaterThan(0);
    }
  });
});

it("still builds a quiz when the page has few sections", () => {
  const rules = Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, section: i % 2 ? "A" : "B", text: `Rule number ${i}.` }));
  const doc = { title: "", hash: "", rules, sections: new Map() };
  const tasks = planQuiz({ doc, size: 6, rng: seeded("1"), asked: none() });
  expect(tasks.length).toBe(6);
  expect(new Set(tasks.flatMap((t) => t.rules.map((r) => r.key))).size).toBe(8);
});
