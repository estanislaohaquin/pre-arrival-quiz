import { z } from "zod";
import { rawUrl } from "./rules.js";

/** Every setting the app reads. `.env.example` explains each one. */
const Env = z.object({
  HOUSE_RULES_URLS: z.string().min(1, "set at least one id=url pair"),
  LLM_BASE_URL: z.url().default("https://api.groq.com/openai/v1"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default("openai/gpt-oss-120b"),
  LLM_VERIFIER_MODEL: z.string().default(""),
  LLM_JSON_MODE: z.enum(["json_schema", "json_object"]).default("json_schema"),
  LLM_REASONING_EFFORT: z.string().default(""),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  LLM_BUDGET_MS: z.coerce.number().int().positive().default(45_000),
  OPS_API_KEY: z.string().default(""),
  QUIZ_SIZE: z.coerce.number().int().min(5).max(8).default(6),
  PASS_SCORE: z.coerce.number().min(0).max(4).default(2.8),
  DB_PATH: z.string().default("data/quiz.db"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(3000),
});

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  verifierModel: string;
  jsonMode: "json_schema" | "json_object";
  reasoningEffort: string;
  timeoutMs: number;
  budgetMs: number;
}

export interface Config {
  buildings: Map<string, string>;
  /** null means no LLM is configured, so quizzes come from the fallback generator. */
  llm: LlmConfig | null;
  opsApiKey: string;
  quizSize: number;
  passScore: number;
  dbPath: string;
  host: string;
  port: number;
}

function parseBuildings(raw: string): Map<string, string> {
  const buildings = new Map<string, string>();
  for (const pair of raw.split(",").map((p) => p.trim()).filter(Boolean)) {
    const eq = pair.indexOf("=");
    const id = pair.slice(0, eq).trim();
    const url = pair.slice(eq + 1).trim();
    if (eq < 1 || !/^[a-z0-9-]+$/.test(id) || !/^https?:\/\//.test(url) || !URL.canParse(url)) {
      throw new Error(`HOUSE_RULES_URLS: "${pair}" is not a valid id=url pair`);
    }
    // Done at startup, so a wrong Gist link stops the app now and not on the first guest.
    buildings.set(id, rawUrl(url));
  }
  if (buildings.size === 0) throw new Error("HOUSE_RULES_URLS: no buildings configured");
  return buildings;
}

/** Reads the settings once, at startup. A wrong one stops the app with a message that names it. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid configuration\n${z.prettifyError(parsed.error)}`);
  const e = parsed.data;
  // Local servers (Ollama, LM Studio) need no key. Hosted ones do.
  const isLocal = ["localhost", "127.0.0.1"].includes(new URL(e.LLM_BASE_URL).hostname);
  return {
    buildings: parseBuildings(e.HOUSE_RULES_URLS),
    llm:
      e.LLM_API_KEY || isLocal
        ? {
            baseUrl: e.LLM_BASE_URL.replace(/\/$/, ""),
            apiKey: e.LLM_API_KEY,
            model: e.LLM_MODEL,
            verifierModel: e.LLM_VERIFIER_MODEL || e.LLM_MODEL,
            jsonMode: e.LLM_JSON_MODE,
            reasoningEffort: e.LLM_REASONING_EFFORT,
            timeoutMs: e.LLM_TIMEOUT_MS,
            budgetMs: e.LLM_BUDGET_MS,
          }
        : null,
    opsApiKey: e.OPS_API_KEY,
    quizSize: e.QUIZ_SIZE,
    passScore: e.PASS_SCORE,
    dbPath: e.DB_PATH,
    host: e.HOST,
    port: e.PORT,
  };
}
