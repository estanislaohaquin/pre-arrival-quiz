import { setTimeout as sleep } from "node:timers/promises";
import type { LlmConfig } from "./config.js";

export interface LlmCall {
  purpose: "write" | "verify";
  model: string;
  ok: boolean;
  error: string | null;
  latencyMs: number;
  tokens: number | null;
}

export interface LlmRequest {
  purpose: LlmCall["purpose"];
  system: string;
  user: string;
  schemaName: string;
  schema: object;
  /** Limit for the reply. Rate limits may count it in full, so it is kept close to what is needed. */
  maxTokens: number;
  /** When the time for the whole quiz runs out, as a Date.now() value. */
  deadline: number;
}

/** Time a call needs after a wait. With less than this left, waiting is pointless. */
const MIN_CALL_MS = 5000;

/** How long to wait before trying again, or null when the wait is unknown or does not fit in the time left. */
function rateLimitWait(res: Response, deadline: number): number | null {
  const seconds = Number(res.headers.get("retry-after") || NaN);
  if (res.status !== 429 || !(seconds >= 0)) return null;
  const waitMs = seconds * 1000 + 250;
  return Date.now() + waitMs + MIN_CALL_MS <= deadline ? waitMs : null;
}

/** Returns parsed JSON of unknown shape. Callers must validate it. Throws on timeout, HTTP error or bad JSON. */
export type Llm = (req: LlmRequest) => Promise<unknown>;

export function createLlm(cfg: LlmConfig, onCall: (call: LlmCall) => void): Llm {
  const send = (req: LlmRequest, model: string) => {
    const strict = cfg.jsonMode === "json_schema";
    // With structured outputs the API already gets the schema. Repeating it here would only spend tokens.
    const system = strict ? req.system : `${req.system}\n\nReply only with JSON that matches this schema:\n${JSON.stringify(req.schema)}`;
    return fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cfg.apiKey && { authorization: `Bearer ${cfg.apiKey}` }),
      },
      signal: AbortSignal.timeout(Math.max(1, Math.min(cfg.timeoutMs, req.deadline - Date.now()))),
      body: JSON.stringify({
        model,
        // The verifier should give the same answer every time. The writer may vary its wording.
        temperature: req.purpose === "verify" ? 0 : 0.4,
        max_tokens: req.maxTokens,
        ...(cfg.reasoningEffort && { reasoning_effort: cfg.reasoningEffort }),
        messages: [
          { role: "system", content: system },
          { role: "user", content: req.user },
        ],
        response_format: strict
          ? { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } }
          : { type: "json_object" },
      }),
    });
  };

  return async (req) => {
    const model = req.purpose === "verify" ? cfg.verifierModel : cfg.model;
    const start = performance.now();
    let tokens: number | null = null;
    // Every call is recorded, also the ones that fail.
    const done = (error: string | null) =>
      onCall({ purpose: req.purpose, model, ok: !error, error, latencyMs: Math.round(performance.now() - start), tokens });
    try {
      let res = await send(req, model);
      const waitMs = rateLimitWait(res, req.deadline);
      if (waitMs !== null) {
        // The API says when it will accept another call, so waiting once beats giving up.
        await res.body?.cancel();
        await sleep(waitMs);
        res = await send(req, model);
      }
      if (!res.ok) throw new Error(`LLM answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      tokens = body.usage?.total_tokens ?? null;
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error("LLM returned no content");
      // Models without structured outputs often wrap the JSON in a Markdown code block.
      const json: unknown = JSON.parse(content.replace(/^\s*```(?:json)?|```\s*$/g, ""));
      done(null);
      return json;
    } catch (err) {
      const e = err as Error;
      const message = e.name === "TimeoutError" || e.name === "AbortError" ? "timeout" : e.message;
      done(message);
      throw new Error(message);
    }
  };
}
