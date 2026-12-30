import { readFileSync } from "node:fs";
import type { Llm } from "../src/llm.js";
import { parseRules } from "../src/rules.js";

export const BUILDINGS = ["harbor-lofts", "pine-court"] as const;
export const markdownOf = (id: string) =>
  readFileSync(new URL(`../rules/house-rules-${id}.md`, import.meta.url), "utf8");
export const docOf = (id: string) => parseRules(markdownOf(id));

interface WriterTask { taskId: string; kind: "single" | "multiple"; rules: string[]; previousProblems: string[]; alreadyAsked: string[] }
export interface Written { taskId: string; text: string; options: { text: string; correct: boolean; evidence: string }[] }

export function goodQuestion(task: WriterTask): Written {
  const longest = [...task.rules].sort((a, b) => b.length - a.length)[0];
  const truths = task.rules.map((text) => ({ text, correct: true, evidence: text }));
  const lies = ["Ask a neighbour first", "Only on public holidays", "It is up to each guest"].map((lie) => ({ text: `${lie}: ${longest}`, correct: false, evidence: "" }));
  return {
    taskId: task.taskId,
    text: `What applies here, according to rule ${task.taskId}${task.alreadyAsked.length ? ", asked again" : ""}?`,
    options: [...truths, ...lies].slice(0, 4),
  };
}

/** A stand-in LLM. By default it writes good questions and its verifier agrees with them. */
export function fakeLlm(
  opts: { write?: (task: WriterTask, round: number) => unknown; verify?: (correct: number[], taskId: string) => unknown } = {},
) {
  const calls: { purpose: string; user: string }[] = [];
  const key = new Map<string, Set<string>>();
  let round = 0;
  const llm: Llm = async (req) => {
    calls.push({ purpose: req.purpose, user: req.user });
    const input = JSON.parse(req.user);
    if (req.purpose === "write") {
      round++;
      const questions = (input.tasks as WriterTask[]).map((t) => (opts.write ? opts.write(t, round) : goodQuestion(t)));
      for (const q of questions as Written[]) {
        if (Array.isArray(q?.options)) key.set(q.taskId, new Set(q.options.filter((o) => o?.correct).map((o) => o.text)));
      }
      return { questions };
    }
    return {
      answers: (input.questions as { taskId: string; options: string[] }[]).map((q) => {
        const correct = q.options.flatMap((o, i) => (key.get(q.taskId)!.has(o.replace(/^\d\. /, "")) ? [i + 1] : []));
        return opts.verify ? opts.verify(correct, q.taskId) : { taskId: q.taskId, correctOptions: correct, answerable: true };
      }),
    };
  };
  return { llm, calls };
}
