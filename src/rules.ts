import { createHash } from "node:crypto";

export interface Rule {
  /** Hash of the section and sentence. The same rule keeps its key across quizzes, so its results add up. */
  key: string;
  section: string;
  /** The rule as one readable statement. Includes the previous sentence when it would not make sense alone. */
  text: string;
}

export interface RulesDoc {
  title: string;
  /** Hash of the whole page: changes when anyone edits the rules. */
  hash: string;
  rules: Rule[];
  /** Full plain text of each section, by title. */
  sections: Map<string, string>;
}

export const sha = (text: string) => createHash("sha256").update(text).digest("hex");

// ---------- Read ----------

const MAX_LENGTH = 200_000;

/** Turns a normal Gist page link into its raw link. Every other URL is used as it is. */
export function rawUrl(url: string): string {
  const u = new URL(url);
  if (u.hostname !== "gist.github.com") return url;
  if (u.hash) {
    // The link points at one file of several, and /raw would silently return the first one.
    throw new Error(`"${url}" points to one file inside a Gist. Use the link of that file's "Raw" button`);
  }
  const path = u.pathname.replace(/\/$/, "");
  return /\/raw(\/|$)/.test(path) ? url : `https://gist.github.com${path}/raw`;
}

export async function fetchRules(url: string, timeoutMs = 5000): Promise<string> {
  const res = await fetch(rawUrl(url), { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`the house rules URL answered ${res.status}`);
  if (/text\/html/i.test(res.headers.get("content-type") ?? "")) {
    throw new Error("the house rules URL returned a web page. Use the raw Markdown link");
  }
  const text = await res.text();
  if (text.length > MAX_LENGTH) throw new Error("the house rules page is too large");
  if (parseRules(text).rules.length === 0) throw new Error("the house rules page has no rules under ## headings");
  return text;
}

// ---------- Split into rules ----------

const plainText = (markdown: string) =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

const splitSentences = (block: string) => block.split(/(?<=[.!?])\s+(?=[A-Z$"“])/);

/** True for a sentence that leans on the one before it: "It stops working…", "The second ends the stay". */
const needsPrevious = (sentence: string) =>
  /^(the second|instead|these|those|this)\b/i.test(sentence) ||
  /\b(it|they|that)\b/i.test(sentence.split(" ").slice(0, 8).join(" "));

/** Works on bullets and on paragraphs: both become blocks, and every sentence of a block is a rule. */
export function parseRules(markdown: string): RulesDoc {
  const blocks: { section: string; text: string }[] = [];
  let title = "House rules";
  let section = "";
  let lines: string[] = [];
  const closeBlock = () => {
    const text = plainText(lines.join(" "));
    // Text before the first ## heading is a welcome note, not a rule.
    if (text && section) blocks.push({ section, text });
    lines = [];
  };

  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (heading || bullet || line.trim() === "") closeBlock();
    if (heading) {
      if (heading[1] === "#") title = plainText(heading[2]!);
      else section = plainText(heading[2]!);
    } else {
      lines.push(bullet ? bullet[1]! : line);
    }
  }
  closeBlock();

  const rules = new Map<string, Rule>();
  const sections = new Map<string, string>();
  for (const block of blocks) {
    const before = sections.get(block.section);
    sections.set(block.section, before ? `${before}\n${block.text}` : block.text);
    const sentences = splitSentences(block.text);
    sentences.forEach((sentence, i) => {
      const text = i > 0 && needsPrevious(sentence) ? `${sentences[i - 1]} ${sentence}` : sentence;
      const key = sha(`${block.section}\n${sentence}`.toLowerCase()).slice(0, 16);
      rules.set(key, { key, section: block.section, text });
    });
  }
  return { title, hash: sha(markdown), rules: [...rules.values()], sections };
}
