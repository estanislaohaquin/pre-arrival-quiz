import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp, hideQuizCode } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Llm } from "../src/llm.js";
import { finalScore, weightAt } from "../src/scoring.js";
import { BUILDINGS, fakeLlm, markdownOf } from "./helpers.js";

const KEY = "test-key";
let pages: Record<string, string | null>;
let close: (() => Promise<void>)[];

beforeEach(() => {
  close = [];
  pages = Object.fromEntries(BUILDINGS.map((id) => [`https://rules.test/${id}.md`, markdownOf(id)]));
  vi.stubGlobal("fetch", async (url: string) => {
    const body = pages[url];
    return body ? new Response(body, { headers: { "content-type": "text/plain" } }) : new Response("down", { status: 500 });
  });
});
afterEach(async () => {
  for (const c of close) await c();
  vi.unstubAllGlobals();
});

function start(llm: Llm | null = null) {
  const config = loadConfig({
    HOUSE_RULES_URLS: BUILDINGS.map((id) => `${id}=https://rules.test/${id}.md`).join(","),
    OPS_API_KEY: KEY,
    LLM_API_KEY: "unused, tests pass their own LLM",
    DB_PATH: ":memory:",
  });
  const { app, db } = buildApp(config, { llm, logger: false });
  close.push(() => app.close());
  const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, key = KEY) => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${key}` } });
    return { status: res.statusCode, body: res.json() };
  };
  const create = async (guestRef = "R-1", buildingId = "harbor-lofts") =>
    (await call("POST", "/api/desk/quizzes", { buildingId, guestRef })).body.attemptId as string;
  const correctOf = (questionId: string) =>
    JSON.parse((db.prepare("SELECT correct FROM questions WHERE id = ?").get(questionId) as { correct: string }).correct) as string[];
  /** Answers the open questions, wrong at the given positions. */
  const play = async (id: string, wrongAt: number[] = []) => {
    const quiz = (await call("GET", `/api/quiz/${id}`)).body;
    let last = quiz;
    for (const [i, q] of quiz.questions.entries()) {
      if (q.selected) continue;
      const right = correctOf(q.id);
      const selected = wrongAt.includes(i) ? ["a", "b", "c", "d"].filter((o) => !right.includes(o)).slice(0, 1) : right;
      last = (await call("PUT", `/api/quiz/${id}/answers/${q.id}`, { selected })).body;
    }
    return last;
  };
  return { app, db, call, create, correctOf, play };
}

describe("creating a quiz", () => {
  it.each(BUILDINGS)("works for %s with no code changes", async (id) => {
    const { call, create, play } = start();
    const quiz = (await call("GET", `/api/quiz/${await create("R-1", id)}`)).body;
    expect(quiz.questions).toHaveLength(6);
    expect(quiz.questions.every((q: { options: unknown[] }) => q.options.length === 4)).toBe(true);
    expect((await play(quiz.id)).result).toMatchObject({ finalScore: 4, passed: true });
  });

  it("gives the same guest the same quiz, also when asked twice at once", async () => {
    const { create, db } = start();
    const [a, b] = await Promise.all([create(), create()]);
    expect(a).toBe(b);
    expect(await create()).toBe(a);
    expect(db.prepare("SELECT COUNT(*) AS n FROM attempts").get()).toEqual({ n: 1 });
  });

  it("gives different guests different rules", async () => {
    const { create, db } = start();
    for (let i = 0; i < 8; i++) await create(`R-${i}`);
    const { n } = db.prepare("SELECT COUNT(DISTINCT rule_key) AS n FROM question_rules").get() as { n: number };
    expect(n).toBeGreaterThan(30);
  });

  it("uses the saved rules when the page is down, and says so clearly when there are none", async () => {
    const { call, create } = start();
    await create("R-1");
    pages["https://rules.test/harbor-lofts.md"] = null;
    pages["https://rules.test/pine-court.md"] = null;
    expect((await call("POST", "/api/desk/quizzes", { buildingId: "harbor-lofts", guestRef: "R-2" })).status).toBe(201);
    const none = await call("POST", "/api/desk/quizzes", { buildingId: "pine-court", guestRef: "R-2" });
    expect([none.status, none.body.error.code]).toEqual([503, "RULES_UNAVAILABLE"]);
  });

  it("does not change an open quiz when the house rules change", async () => {
    const { call, create, db } = start();
    const id = await create();
    const before = (await call("GET", `/api/quiz/${id}`)).body;
    pages["https://rules.test/harbor-lofts.md"] = markdownOf("harbor-lofts").replaceAll("$18", "$99");
    await create("R-2");
    expect((await call("GET", `/api/quiz/${id}`)).body).toEqual(before);
    // Every version of the page is stored in full, and each attempt points to the one it used.
    const used = db.prepare("SELECT s.markdown FROM attempts t JOIN rules_snapshots s ON s.id = t.snapshot_id ORDER BY t.rowid").all();
    expect(used).toEqual([{ markdown: markdownOf("harbor-lofts") }, { markdown: pages["https://rules.test/harbor-lofts.md"] }]);
  });
});

describe("answering", () => {
  it("never tells the guest the answers before the end", async () => {
    const { call, create } = start();
    const quiz = (await call("GET", `/api/quiz/${await create()}`)).body;
    expect(quiz.result).toBeNull();
    expect(Object.keys(quiz.questions[0]).sort()).toEqual(["id", "multiple", "options", "selected", "text"]);
  });

  it("keeps the answers when the guest reloads the page", async () => {
    const { call, create, correctOf } = start();
    const id = await create();
    const [q] = (await call("GET", `/api/quiz/${id}`)).body.questions;
    await call("PUT", `/api/quiz/${id}/answers/${q.id}`, { selected: correctOf(q.id) });
    const reloaded = (await call("GET", `/api/quiz/${id}`)).body;
    expect(reloaded.questions[0].selected).toEqual(correctOf(q.id));
    expect(reloaded.status).toBe("open");
  });

  it("accepts a repeated request but not a changed answer", async () => {
    const { call, create } = start();
    const id = await create();
    const [q] = (await call("GET", `/api/quiz/${id}`)).body.questions;
    const send = (selected: string[]) => call("PUT", `/api/quiz/${id}/answers/${q.id}`, { selected });
    expect((await send(["a"])).status).toBe(200);
    expect((await send(["a"])).status).toBe(200);
    expect((await send(["b"])).body.error.code).toBe("ALREADY_ANSWERED");
  });

  it("refuses selections that make no sense", async () => {
    const { call, create } = start();
    const id = await create();
    const [q] = (await call("GET", `/api/quiz/${id}`)).body.questions;
    const send = (body: object) => call("PUT", `/api/quiz/${id}/answers/${q.id}`, body);
    // The first question has a single correct answer, so two options are too many.
    for (const body of [{ selected: [] }, { selected: ["z"] }, { selected: ["a", "b"] }, { selected: "a" }, {}]) {
      expect((await send(body)).status, JSON.stringify(body)).toBe(400);
    }
    const other = (await call("GET", `/api/quiz/${await create("R-2")}`)).body.questions[0];
    expect((await call("PUT", `/api/quiz/${id}/answers/${other.id}`, { selected: ["a"] })).status).toBe(404);
  });

  it("shows the weighted score and the rule behind each mistake", async () => {
    const { create, play } = start();
    const { result } = await play(await create(), [0, 5]);
    const expected = finalScore([0, 1, 2, 3, 4, 5].map((i) => ({ score: i === 0 || i === 5 ? 0 : 4, weight: weightAt(i) })));
    expect(result.finalScore).toBeCloseTo(expected, 2);
    expect(result.passed).toBe(false);
    expect(result.missed).toHaveLength(2);
    expect(result.missed.every((m: { rules: { text: string }[] }) => m.rules[0]!.text.length > 0)).toBe(true);
  });

  it("accepts any number of options on a multiple-answer question, and selecting all scores 0", async () => {
    const { call, create, play } = start();
    const id = await create();
    const last = (await call("GET", `/api/quiz/${id}`)).body.questions[5];
    expect(last.multiple).toBe(true);
    const res = await call("PUT", `/api/quiz/${id}/answers/${last.id}`, { selected: ["a", "b", "c", "d"] });
    expect(res.status).toBe(200);
    expect((await play(id)).result.missed).toEqual([expect.objectContaining({ score: 0 })]);
  });

  it("counts only the rule that was missed when a question about two rules is half right", async () => {
    const { call, create, correctOf, play, db } = start();
    const id = await create();
    const last = (await call("GET", `/api/quiz/${id}`)).body.questions[5];
    const [seen, unseen] = correctOf(last.id);
    await call("PUT", `/api/quiz/${id}/answers/${last.id}`, { selected: [seen] });
    const { result } = await play(id);
    const { option_rules } = db.prepare("SELECT option_rules FROM questions WHERE id = ?").get(last.id) as { option_rules: string };
    const rule = JSON.parse(option_rules)[unseen!].text;
    const seenText = last.options.find((o: { id: string }) => o.id === seen).text;
    expect(result.missed).toEqual([
      { question: last.text, score: 2, guestAnswered: [seenText], rules: [expect.objectContaining({ text: rule })] },
    ]);
    const missed = (await call("GET", "/api/desk/most-missed?buildingId=harbor-lofts")).body;
    expect(missed).toEqual([expect.objectContaining({ rule, asked: 1, missed: 1, missedPercent: 100 })]);
  });

  it("passes at 70%", async () => {
    const { create, play } = start();
    // Missing the first question leaves 87%. Missing the first two leaves 72%.
    expect((await play(await create("R-1"), [0, 1])).result).toMatchObject({ finalScore: 2.91, percent: 72, passed: true });
    // Missing the last two leaves 60%.
    expect((await play(await create("R-2"), [4, 5])).result).toMatchObject({ finalScore: 2.41, percent: 60, passed: false });
  });
});

describe("retakes", () => {
  it("is only offered after a failed quiz", async () => {
    const { call, create, play } = start();
    const passed = await create("R-1");
    expect((await call("POST", `/api/quiz/${passed}/retake`)).body.error.code).toBe("QUIZ_OPEN");
    expect((await play(passed)).result.canRetake).toBe(false);
    expect((await call("POST", `/api/quiz/${passed}/retake`)).body.error.code).toBe("ALREADY_PASSED");
  });

  it("asks missed rules again, skips known ones and leaves the first attempt as it was", async () => {
    const { call, create, play, db } = start();
    const first = await create();
    await play(first, [0, 1, 4]);
    const before = (await call("GET", `/api/quiz/${first}`)).body;
    const retake = (await call("POST", `/api/quiz/${first}/retake`)).body;

    const keys = (attempt: string, where: string) =>
      (db.prepare(
        `SELECT r.rule_key FROM question_rules r JOIN questions q ON q.id = r.question_id
         LEFT JOIN rule_results res ON res.question_id = q.id AND res.rule_key = r.rule_key WHERE q.attempt_id = ? AND ${where}`,
      ).all(attempt) as { rule_key: string }[]).map((r) => r.rule_key);
    const asked = keys(retake.id, "1");
    expect(asked).toEqual(expect.arrayContaining(keys(first, "res.missed = 1")));
    expect(asked.filter((k) => keys(first, "res.missed = 0").includes(k))).toEqual([]);

    expect(retake.number).toBe(2);
    expect((await call("GET", `/api/quiz/${first}`)).body).toEqual(before);
    // A second click, or the old link, leads to the same retake.
    expect((await call("POST", `/api/quiz/${first}/retake`)).body.id).toBe(retake.id);
  });
});

describe("front desk", () => {
  it("needs the key", async () => {
    const { call } = start();
    for (const url of ["/api/desk/buildings", "/api/desk/guests?buildingId=harbor-lofts", "/api/desk/most-missed?buildingId=harbor-lofts"]) {
      expect((await call("GET", url, undefined, "wrong")).status).toBe(401);
    }
    expect((await call("POST", "/api/desk/quizzes", { buildingId: "harbor-lofts", guestRef: "x" }, "wrong")).status).toBe(401);
  });

  it("shows each guest's latest attempt with earlier ones as history", async () => {
    const { call, create, play } = start();
    const first = await create();
    await play(first, [2, 4, 5]);
    await play((await call("POST", `/api/quiz/${first}/retake`)).body.id);
    await create("R-2");
    const guests = (await call("GET", "/api/desk/guests?buildingId=harbor-lofts")).body;
    expect(guests.map((g: any) => [g.guestRef, g.latest.status, g.earlier.length])).toEqual([
      ["R-2", "not finished", 0],
      ["R-1", "ready", 1],
    ]);
    const lost = guests[1].earlier[0].missed.map((m: any) => m.weightedPointsLost);
    expect(lost).toHaveLength(3);
    expect(lost).toEqual([...lost].sort((a: number, b: number) => b - a));
  });

  it("counts missed rules with times asked and percentage, from first attempts only", async () => {
    const { call, create, play, db } = start();
    // A page with exactly 6 rules makes every guest get the same ones.
    pages["https://rules.test/harbor-lofts.md"] =
      "# T\n" + [10, 20, 30, 40, 50, 60].map((n) => `\n## S${n}\n\nService ${n} costs $${n} per night.\n`).join("");
    const ids = [await create("A"), await create("B")];
    const target = "Service 30 costs $30 per night.";
    const positionOf = (attempt: string) =>
      (db.prepare(`SELECT q.position FROM questions q JOIN question_rules r ON r.question_id = q.id WHERE q.attempt_id = ? AND r.text = ?`)
        .get(attempt, target) as { position: number }).position;
    await play(ids[0]!, [positionOf(ids[0]!)]);
    await play(ids[1]!);
    expect((await call("GET", "/api/desk/most-missed?buildingId=harbor-lofts")).body).toEqual([
      { section: "S30", rule: target, asked: 2, missed: 1, missedPercent: 50 },
    ]);
  });
});

it("runs the whole flow with an LLM, and also when the LLM is down", async () => {
  const withLlm = start(fakeLlm().llm);
  expect((await withLlm.play(await withLlm.create())).result.passed).toBe(true);
  expect(withLlm.db.prepare("SELECT DISTINCT source FROM questions").all()).toEqual([{ source: "llm" }]);
  const down = start(async () => { throw new Error("timeout"); });
  expect((await down.play(await down.create())).result.passed).toBe(true);
  expect(down.db.prepare("SELECT DISTINCT source FROM questions").all()).toEqual([{ source: "fallback" }]);
});

it("does not write the guest's full link to the logs", () => {
  expect(hideQuizCode("/quiz/didRa74usP0uNiu-vvRHMw")).toBe("/quiz/didR...");
  expect(hideQuizCode("/api/quiz/didRa74usP0uNiu-vvRHMw/answers/123")).toBe("/api/quiz/didR.../answers/123");
  expect(hideQuizCode("/api/desk/guests?buildingId=harbor-lofts")).toBe("/api/desk/guests?buildingId=harbor-lofts");
});
