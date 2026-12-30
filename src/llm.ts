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
  /** Aborts when the whole generation runs out of time. */
  deadline: AbortSignal;
}

/** Returns parsed JSON of unknown shape. Callers must validate it. Throws on timeout, HTTP error or bad JSON. */
export type Llm = (req: LlmRequest) => Promise<unknown>;

export function createLlm(cfg: LlmConfig, onCall: (call: LlmCall) => void): Llm {
  return async (req) => {
    const model = req.purpose === "verify" ? cfg.verifierModel : cfg.model;
    const start = performance.now();
    let tokens: number | null = null;
    const done = (error: string | null) =>
      onCall({ purpose: req.purpose, model, ok: !error, error, latencyMs: Math.round(performance.now() - start), tokens });
    try {
      const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(cfg.apiKey && { authorization: `Bearer ${cfg.apiKey}` }),
        },
        signal: AbortSignal.any([req.deadline, AbortSignal.timeout(cfg.timeoutMs)]),
        body: JSON.stringify({
          model,
          temperature: req.purpose === "verify" ? 0 : 0.4,
          max_tokens: 3000,
          ...(cfg.reasoningEffort && { reasoning_effort: cfg.reasoningEffort }),
          messages: [
            { role: "system", content: `${req.system}\n\nReply only with JSON that matches this schema:\n${JSON.stringify(req.schema)}` },
            { role: "user", content: req.user },
          ],
          response_format:
            cfg.jsonMode === "json_schema"
              ? { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } }
              : { type: "json_object" },
        }),
      });
      if (!res.ok) throw new Error(`LLM answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const body = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      tokens = body.usage?.total_tokens ?? null;
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new Error("LLM returned no content");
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
