import type { Draft } from "./generate.js";
import type { Task } from "./plan.js";
import { shuffle, type Rng } from "./random.js";
import type { Rule } from "./rules.js";

/**
 * Question generator that needs no LLM. It only restates the rules or changes a value in them,
 * so the correct answer is always supported by the page.
 */

type Kind = "price" | "range" | "time" | "quantity";
interface Value { kind: Kind; raw: string; index: number }

const TIME = String.raw`\d{1,2}:\d{2} [AP]M`;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const PATTERNS: [Kind, RegExp][] = [
  ["price", /\$\d+(\.\d+)?/],
  ["range", new RegExp(`${TIME} (to|and) ${TIME}`)],
  ["time", new RegExp(TIME)],
  ["quantity", new RegExp(String.raw`\b(\d+(\.\d+)?|${WORDS.slice(2).join("|")}) (kg|m|hours|days|weeks|nights)\b`)],
];

/** The first value of the rule that can be changed for a wrong one. Ranges go before single times, which they contain. */
function findValue(text: string, kinds: Kind[] = ["price", "range", "time", "quantity"]): Value | null {
  for (const [kind, re] of PATTERNS) {
    if (!kinds.includes(kind)) continue;
    const m = re.exec(text);
    // "24 hours a day" has no believable alternative.
    if (m && m[0] !== "24 hours") return { kind, raw: m[0], index: m.index };
  }
  return null;
}

function shiftTime(time: string, hours: number): string {
  const m = /(\d+):(\d+) ([AP])M/.exec(time)!;
  const h24 = ((Number(m[1]) % 12) + (m[3] === "P" ? 12 : 0) + hours + 24) % 24;
  return `${h24 % 12 || 12}:${m[2]} ${h24 < 12 ? "AM" : "PM"}`;
}

/** Believable wrong values of the same kind, such as nearby times or rounded prices. */
function alternatives(value: Value): string[] {
  const { kind, raw } = value;
  let out: string[];
  if (kind === "time") {
    out = [-1, 1, 2, -2].map((h) => shiftTime(raw, h));
  } else if (kind === "range") {
    // Both ends move the same way, so the new range is never contained in the real one.
    out = [-1, 1, 2, -2].map((h) => raw.replace(new RegExp(TIME, "g"), (t) => shiftTime(t, h)));
  } else if (kind === "price") {
    const n = Number(raw.slice(1));
    out = [0.5, 1.5, 2, 3].map((f) => `$${Math.max(5, Math.round((n * f) / 5) * 5)}`);
  } else {
    const [num, unit] = raw.split(" ") as [string, string];
    const word = WORDS.indexOf(num);
    const n = word >= 0 ? word : Number(num);
    const next = num.includes(".")
      ? [n - 0.3, n + 0.3, n + 0.6].map((x) => x.toFixed(1))
      : [n / 2, n * 1.5, n * 2, n * 3]
          .map(Math.round)
          .filter((x) => x >= 2)
          .map((x) => (word >= 0 ? (WORDS[x] ?? String(x)) : String(x)));
    out = next.map((x) => `${x} ${unit}`);
  }
  return [...new Set(out)].filter((v) => v !== raw);
}

/**
 * Words that turn a value into a limit. "Vehicles taller than 3.0 m do not fit" is still true when the
 * limit is 2.0 m, so these values are never changed to make a false statement.
 */
const LIMIT = /\b(past|after|before|until|within|than|over|under|up to|least|most|from|by)\s*$/i;

/** The rule with its value changed, or null when the result could still be true. */
function falseVersion(rule: Rule, rng: Rng): string | null {
  const value = findValue(rule.text, ["price", "range", "time"]);
  if (!value || LIMIT.test(rule.text.slice(0, value.index))) return null;
  return rule.text.replaceAll(value.raw, () => shuffle(alternatives(value), rng)[0]!);
}

/** "Quiet hours start at _____", with the real value and three wrong ones. */
function fillTheBlank(rule: Rule, rng: Rng): Omit<Draft, "taskId"> | null {
  const value = findValue(rule.text);
  if (!value) return null;
  const wrong = shuffle(alternatives(value), rng).slice(0, 3);
  if (wrong.length < 3) return null;
  return {
    text: `Which value completes this house rule? “${rule.text.replaceAll(value.raw, "_____")}”`,
    options: [{ text: value.raw, correct: true, rule }, ...wrong.map((text) => ({ text, correct: false, rule }))],
  };
}

/** The rules as they are, next to altered versions of other rules. Works for rules that have no value to hide. */
function trueStatements(truths: Rule[], all: Rule[], rng: Rng): Omit<Draft, "taskId"> | null {
  const section = truths[0]!.section;
  // Never alter a rule that is also shown as true: the pair would give the answer away.
  const others = shuffle(all, rng).filter((r) => !truths.some((t) => t.text.includes(r.text) || r.text.includes(t.text)));
  const sameSectionFirst = [...others.filter((r) => r.section === section), ...others.filter((r) => r.section !== section)];
  // Each false statement remembers the rule it came from, to explain the mistake later.
  const lies = new Map<string, Rule>();
  for (const rule of sameSectionFirst) {
    if (truths.length + lies.size === 4) break;
    const lie = falseVersion(rule, rng);
    if (lie) lies.set(lie, rule);
  }
  if (truths.length + lies.size < 4) return null;
  return {
    text: truths.length > 1 ? "Which of these statements match the house rules?" : "Which of these statements matches the house rules?",
    options: [
      ...truths.map((rule) => ({ text: rule.text, correct: true, rule })),
      ...[...lies].map(([text, rule]) => ({ text, correct: false, rule })),
    ],
  };
}

/** Builds the question for a task, or returns null when its rules do not allow either format. */
export function fallbackQuestion(task: Task, all: Rule[], rng: Rng): Draft | null {
  if (task.rules.length === 0) return null;
  const blank = task.rules.length === 1 ? fillTheBlank(task.rules[0]!, rng) : null;
  // A guest who already got this fill-the-blank wrong sees the rule in the other format.
  const built = blank && !task.alreadyAsked.includes(blank.text) ? blank : (trueStatements(task.rules, all, rng) ?? blank);
  return built && { taskId: task.id, ...built };
}
