import { shuffle, type Rng } from "./random.js";
import type { Rule, RulesDoc } from "./rules.js";

/** One question to write. One rule: a single correct answer. Two rules: several correct answers. */
export interface Task {
  id: string;
  rules: Rule[];
  /** Texts of earlier questions to this guest about these rules, so a retake asks in a different way. */
  alreadyAsked: string[];
}

export interface PlanInput {
  doc: RulesDoc;
  size: number;
  rng: Rng;
  /** How many times each section and each rule was asked in this building. */
  asked: { sections: Map<string, number>; rules: Map<string, number> };
  /** Rules this guest got wrong before, with the questions used. They go first. */
  missed?: Map<string, string[]>;
  /** Rules this guest already answered right. They are never asked again. */
  known?: Set<string>;
}

const MULTIPLE_ANSWER_QUESTIONS = 2;

/** Decides which rules a quiz asks about. No LLM takes part in this. */
export function planQuiz({ doc, size, rng, asked, missed = new Map(), known = new Set() }: PlanInput): Task[] {
  const free = new Map<string, Rule[]>();
  // Shuffled first, so that ties between equally asked sections or rules are broken at random.
  for (const rule of shuffle(doc.rules, rng)) {
    if (!known.has(rule.key)) free.set(rule.section, [...(free.get(rule.section) ?? []), rule]);
  }
  const wasMissed = (r: Rule) => (missed.has(r.key) ? 1 : 0);
  const missedIn = (section: string) => (free.get(section) ?? []).filter(wasMissed).length;
  const timesRule = (r: Rule) => asked.rules.get(r.key) ?? 0;
  const timesSection = (s: string) => asked.sections.get(s) ?? 0;

  // In every section: rules the guest missed, then the least asked.
  for (const rules of free.values()) {
    rules.sort((a, b) => wasMissed(b) - wasMissed(a) || timesRule(a) - timesRule(b));
  }
  // Sections with missed rules, then the least asked.
  const sections = [...free.keys()].sort(
    (a, b) => Math.sign(missedIn(b)) - Math.sign(missedIn(a)) || timesSection(a) - timesSection(b),
  );

  // One rule per section. Only a page with few sections goes around twice.
  const picks: Rule[][] = [];
  while (picks.length < size && sections.some((s) => free.get(s)!.length > 0)) {
    for (const section of sections) {
      const rule = free.get(section)!.shift();
      if (rule && picks.length < size) picks.push([rule]);
      else if (rule) free.get(section)!.unshift(rule);
    }
  }

  // Two of the questions get a second rule from the same section, so they have several correct answers.
  // Rules that contain each other share a sentence, so they would not make two separate answers.
  const partnerFor = (rule: Rule) =>
    free.get(rule.section)!.find((r) => !r.text.includes(rule.text) && !rule.text.includes(r.text));
  // On a retake, sections with missed rules get them first, so more of the missed rules fit.
  const candidates = shuffle(picks, rng).sort((a, b) => missedIn(b[0]!.section) - missedIn(a[0]!.section));
  let multiple = 0;
  for (const pick of candidates) {
    const partner = multiple < MULTIPLE_ANSWER_QUESTIONS ? partnerFor(pick[0]!) : undefined;
    if (!partner) continue;
    free.set(partner.section, free.get(partner.section)!.filter((r) => r !== partner));
    pick.push(partner);
    multiple++;
  }

  // Later questions weigh more, so the harder multiple-answer ones go last. Random within each group.
  const ordered = shuffle(picks, rng).sort((a, b) => a.length - b.length);
  return ordered.map((rules, i) => ({
    id: `t${i + 1}`,
    rules,
    alreadyAsked: [...new Set(rules.flatMap((r) => missed.get(r.key) ?? []))],
  }));
}
