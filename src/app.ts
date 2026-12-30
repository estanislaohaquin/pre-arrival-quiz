import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";
import { openDb } from "./db.js";
import { createLlm, type Llm } from "./llm.js";
import { sha } from "./rules.js";
import { AppError, createService } from "./service.js";

const NewQuiz = z.object({ buildingId: z.string().max(100), guestRef: z.string().trim().min(1).max(100) });
const Answer = z.object({ selected: z.array(z.string().max(5)).max(4) });
const ByBuilding = z.object({ buildingId: z.string().max(100) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new AppError(400, "INVALID_REQUEST", `${issue.path.join(".") || "request"}: ${issue.message}`);
}

/** The link is the guest's only protection, so logs keep just enough of it to follow one guest's requests. */
export const hideQuizCode = (url: string) => url.replace(/(\/quiz\/[^/?]{4})[^/?]+/, "$1...");

const logRequest = (req: { method: string; url: string; ip: string }) =>
  ({ method: req.method, url: hideQuizCode(req.url), remoteAddress: req.ip });

/** Routes, error messages and logs. Pass `llm` only in tests. Otherwise it is built from the configuration. */
export function buildApp(config: Config, options: { llm?: Llm | null; logger?: boolean } = {}) {
  const app = Fastify({
    logger: options.logger === false ? false : { serializers: { req: logRequest } },
    bodyLimit: 10_000,
  });
  const db = openDb(config.dbPath);
  app.addHook("onClose", async () => db.close());

  const llmFromConfig = () =>
    config.llm &&
    createLlm(config.llm, (call) => {
      app.log.info(call, "llm call");
      db.prepare(
        "INSERT INTO llm_calls (purpose, model, ok, error, latency_ms, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(call.purpose, call.model, call.ok ? 1 : 0, call.error, call.latencyMs, call.tokens, new Date().toISOString());
    });
  const llm = options.llm === undefined ? llmFromConfig() : options.llm;
  const service = createService(db, config, llm, app.log);

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: "INVALID_REQUEST", message: err.message } });
    }
    // Details go to the log, never to the person using the app.
    req.log.error(err);
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Something went wrong. Try again." } });
  });

  // Pages

  app.register(fastifyStatic, { root: fileURLToPath(new URL("../public", import.meta.url)) });
  app.get("/", async (_req, reply) => reply.redirect("/desk"));
  app.get("/desk", async (_req, reply) => reply.sendFile("desk.html"));
  app.get("/quiz/:id", async (_req, reply) => reply.sendFile("quiz.html"));
  app.get("/health", async () => ({ ok: true, llm: llm ? "configured" : "not configured" }));

  // Guest: whoever has the link

  app.get<{ Params: { id: string } }>("/api/quiz/:id", async (req) => service.getQuiz(req.params.id));
  app.put<{ Params: { id: string; questionId: string } }>("/api/quiz/:id/answers/:questionId", async (req) =>
    service.answer(req.params.id, req.params.questionId, parse(Answer, req.body).selected),
  );
  app.post<{ Params: { id: string } }>("/api/quiz/:id/retake", async (req) => service.retake(req.params.id));

  // Front desk: needs the key

  let opsKey = config.opsApiKey;
  if (!opsKey) {
    opsKey = randomBytes(9).toString("base64url");
    app.log.warn(`OPS_API_KEY is empty. Front desk key until the app restarts: ${opsKey}`);
  }
  // Compared as hashes: timingSafeEqual needs equal lengths, and it does not reveal how much of the key was right.
  const expected = Buffer.from(sha(`Bearer ${opsKey}`));
  app.register(
    async (ops) => {
      ops.addHook("onRequest", async (req) => {
        if (!timingSafeEqual(Buffer.from(sha(req.headers.authorization ?? "")), expected)) {
          throw new AppError(401, "UNAUTHORIZED", "The front desk key is missing or wrong.");
        }
      });
      ops.get("/buildings", async () => [...config.buildings.keys()]);
      ops.post("/quizzes", async (req, reply) => {
        const { buildingId, guestRef } = parse(NewQuiz, req.body);
        const { created, quiz } = await service.createQuiz(buildingId, guestRef);
        return reply.code(created ? 201 : 200).send(quiz);
      });
      ops.get("/guests", async (req) => service.listGuests(parse(ByBuilding, req.query).buildingId));
      ops.get("/most-missed", async (req) => service.mostMissedRules(parse(ByBuilding, req.query).buildingId));
    },
    { prefix: "/api/desk" },
  );

  return { app, db };
}
