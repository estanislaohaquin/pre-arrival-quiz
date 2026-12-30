import { readFileSync } from "node:fs";
import { parseRules } from "../src/rules.js";

export const BUILDINGS = ["harbor-lofts", "pine-court"] as const;
export const markdownOf = (id: string) =>
  readFileSync(new URL(`../rules/house-rules-${id}.md`, import.meta.url), "utf8");
export const docOf = (id: string) => parseRules(markdownOf(id));
