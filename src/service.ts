import { randomBytes, randomUUID } from "node:crypto";
import type { Config } from "./config.js";
import { transaction, type Db } from "./db.js";
import { generateQuiz, MIN_QUESTIONS, type GeneratedQuestion } from "./generate.js";
import type { Llm } from "./llm.js";
import { seeded } from "./random.js";
import { fetchRules, parseRules, sha, type RulesDoc } from "./rules.js";
import { finalScore, MAX_SCORE, missedRules, percentOf, scoreAnswer, weightAt } from "./scoring.js";

/** An error that is safe to show to whoever made the request. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

interface AttemptRow {
  id: string; building_id: string; guest_ref: string; number: number; pass_score: number;
  created_at: string; completed_at: string | null; final_score: number | null; passed: number | null;
}
interface QuestionRow {
  id: string; position: number; weight: number; text: string; options: string; correct: string; option_rules: string;
  selected: string | null; score: number | null;
}
interface Option { id: string; text: string }
interface RuleRow { key: string; section: string; text: string }
interface Logger { warn(obj: object, msg: string): void }

const OPTION_IDS = ["a", "b", "c", "d"] as const;
const now = () => new Date().toISOString();
const round2 = (n: number) => Math.round(n * 100) / 100;
const ids = (json: string) => JSON.parse(json) as string[];

/** Everything the app can do with quizzes. The routes in app.ts only call these functions. */
export function createService(db: Db, config: Config, llm: Llm | null, log: Logger) {
  function rulesUrl(buildingId: string): string {
    const url = config.buildings.get(buildingId);
    if (!url) throw new AppError(404, "UNKNOWN_BUILDING", "This building is not configured.");
    return url;
  }

  // House rules

  /** Reads the page once per quiz. An unchanged page reuses its stored copy, and so does a page that is down. */
  async function currentRules(buildingId: string): Promise<{ snapshotId: number; doc: RulesDoc }> {
    const url = rulesUrl(buildingId);
    try {
      const markdown = await fetchRules(url);
      const doc = parseRules(markdown);
      db.prepare(
        `INSERT INTO rules_snapshots (building_id, hash, source_url, markdown, first_seen_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT (building_id, hash) DO NOTHING`,
      ).run(buildingId, doc.hash, url, markdown, now());
      const row = db.prepare("SELECT id FROM rules_snapshots WHERE building_id = ? AND hash = ?").get(buildingId, doc.hash);
      return { snapshotId: (row as { id: number }).id, doc };
    } catch (err) {
      log.warn({ buildingId, reason: (err as Error).message }, "could not read the house rules page");
      // The copy behind the newest quiz is the last one we know was live.
      const row = db
        .prepare(
          `SELECT s.id, s.markdown FROM attempts t JOIN rules_snapshots s ON s.id = t.snapshot_id
           WHERE t.building_id = ? ORDER BY t.rowid DESC LIMIT 1`,
        )
        .get(buildingId) as { id: number; markdown: string } | undefined;
      if (!row) {
        throw new AppError(503, "RULES_UNAVAILABLE", "The house rules page could not be read, and there is no saved copy yet.");
      }
      return { snapshotId: row.id, doc: parseRules(row.markdown) };
    }
  }

  // Creating attempts

  /** How often each section and rule was asked in this building. Counts every quiz created, answered or not. */
  function timesAsked(buildingId: string) {
    const count = (column: "section" | "rule_key") =>
      new Map(
        (
          db
            .prepare(
              `SELECT r.${column} AS name, COUNT(DISTINCT q.id) AS n FROM question_rules r
               JOIN questions q ON q.id = r.question_id JOIN attempts t ON t.id = q.attempt_id
               WHERE t.building_id = ? GROUP BY r.${column}`,
            )
            .all(buildingId) as { name: string; n: number }[]
        ).map((row) => [row.name, row.n]),
      );
    return { sections: count("section"), rules: count("rule_key") };
  }

  /** What this guest got right and wrong in every earlier attempt. */
  function guestHistory(buildingId: string, guestRef: string) {
    const rows = db
      .prepare(
        `SELECT r.rule_key AS key, q.text, r.missed FROM attempts t
         JOIN questions q ON q.attempt_id = t.id JOIN rule_results r ON r.question_id = q.id
         WHERE t.building_id = ? AND t.guest_ref = ?`,
      )
      .all(buildingId, guestRef) as { key: string; text: string; missed: number }[];
    // A rule missed once and answered right later counts as known.
    const known = new Set(rows.filter((r) => !r.missed).map((r) => r.key));
    const missed = new Map<string, string[]>();
    for (const r of rows) if (!known.has(r.key)) missed.set(r.key, [...(missed.get(r.key) ?? []), r.text]);
    return { known, missed };
  }

  async function createAttempt(buildingId: string, guestRef: string, number: number): Promise<AttemptRow> {
    const { snapshotId, doc } = await currentRules(buildingId);
    // This id is also the guest's link, so it must be impossible to guess. It seeds the quiz too.
    const id = randomBytes(16).toString("base64url");
    const { questions, report } = await generateQuiz({
      doc,
      size: config.quizSize,
      rng: seeded(sha(id)),
      asked: timesAsked(buildingId),
      ...guestHistory(buildingId, guestRef),
      llm,
      budgetMs: config.llm?.budgetMs ?? 0,
    });
    if (questions.length < MIN_QUESTIONS) {
      throw number > 1
        ? new AppError(409, "NO_NEW_QUESTIONS", "There are not enough new questions for another try.")
        : new AppError(422, "RULES_TOO_SHORT", "The house rules page is too short to make a quiz.");
    }
    if (report.errors.length > 0 || report.rejections.length > 0) {
      log.warn({ buildingId, report }, "some questions were rejected or replaced");
    }
    return transaction(db, () => {
      // A double click creates two quizzes at the same time. The first one saved wins.
      const existing = latestAttempt(buildingId, guestRef);
      if (existing && existing.number >= number) return existing;
      db.prepare(
        `INSERT INTO attempts (id, building_id, guest_ref, number, snapshot_id, pass_score, generation_report, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, buildingId, guestRef, number, snapshotId, config.passScore, JSON.stringify(report), now());
      questions.forEach((q, position) => saveQuestion(id, q, position));
      return attemptRow(id);
    });
  }

  /** Stores the question with the text of its rules, so results stay readable when the page changes. */
  function saveQuestion(attemptId: string, q: GeneratedQuestion, position: number) {
    const id = randomUUID();
    const options: Option[] = q.options.map((o, i) => ({ id: OPTION_IDS[i]!, text: o.text }));
    const correct = options.filter((_, i) => q.options[i]!.correct).map((o) => o.id);
    const optionRules: Record<string, RuleRow> = {};
    q.options.forEach(({ rule }, i) => {
      if (rule) optionRules[OPTION_IDS[i]!] = { key: rule.key, section: rule.section, text: rule.text };
    });
    db.prepare(
      `INSERT INTO questions (id, attempt_id, position, weight, text, options, correct, option_rules, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, attemptId, position, weightAt(position), q.text,
      JSON.stringify(options), JSON.stringify(correct), JSON.stringify(optionRules), q.source,
    );
    for (const r of q.rules) {
      db.prepare("INSERT INTO question_rules (question_id, rule_key, section, text) VALUES (?, ?, ?, ?)")
        .run(id, r.key, r.section, r.text);
    }
  }

  // Reading attempts

  const latestAttempt = (buildingId: string, guestRef: string) =>
    db
      .prepare("SELECT * FROM attempts WHERE building_id = ? AND guest_ref = ? ORDER BY number DESC LIMIT 1")
      .get(buildingId, guestRef) as AttemptRow | undefined;

  function attemptRow(id: string): AttemptRow {
    const row = db.prepare("SELECT * FROM attempts WHERE id = ?").get(id) as AttemptRow | undefined;
    if (!row) throw new AppError(404, "UNKNOWN_QUIZ", "This quiz does not exist. Check the link.");
    return row;
  }

  const questionRows = (attemptId: string) =>
    db
      .prepare(
        `SELECT q.*, a.selected, a.score FROM questions q LEFT JOIN answers a ON a.question_id = q.id
         WHERE q.attempt_id = ? ORDER BY q.position`,
      )
      .all(attemptId) as unknown as QuestionRow[];

  const rulesOf = (questionId: string) =>
    db.prepare("SELECT rule_key AS key, section, text FROM question_rules WHERE question_id = ?").all(questionId) as unknown as RuleRow[];

  /** The rules that explain a mistake: the ones missed, and the ones behind each wrong option selected. */
  function rulesToExplain(q: QuestionRow) {
    const own = rulesOf(q.id);
    const optionRules = JSON.parse(q.option_rules) as Record<string, RuleRow>;
    const correct = ids(q.correct);
    const selected = ids(q.selected!);
    const missed = missedRules(own.map((r) => r.key), optionRules, correct, selected);
    const behindWrong = selected.filter((id) => !correct.includes(id)).flatMap((id) => optionRules[id] ?? []);
    const found = new Map([...own.filter((r) => missed.has(r.key)), ...behindWrong].map((r) => [r.key, r]));
    // With no known rule behind the mistake, show the ones the question was about.
    const rules = found.size > 0 ? [...found.values()] : own;
    return rules.map(({ section, text }) => ({ section, text }));
  }

  /** Turns a stored list of option ids into the texts the guest saw. */
  function labels(q: QuestionRow, optionIds: string): string[] {
    const options = JSON.parse(q.options) as Option[];
    return ids(optionIds).map((id) => options.find((o) => o.id === id)!.text);
  }

  /** What the guest may see. Scores and rules only appear once every question is answered. */
  function guestView(attempt: AttemptRow) {
    const questions = questionRows(attempt.id);
    const done = attempt.completed_at !== null;
    return {
      id: attempt.id,
      buildingId: attempt.building_id,
      number: attempt.number,
      status: done ? "completed" : "open",
      questions: questions.map((q) => ({
        id: q.id,
        text: q.text,
        options: JSON.parse(q.options) as Option[],
        multiple: ids(q.correct).length > 1,
        selected: q.selected === null ? null : ids(q.selected),
      })),
      result: done
        ? {
            finalScore: round2(attempt.final_score!),
            maxScore: MAX_SCORE,
            percent: percentOf(attempt.final_score!),
            passed: attempt.passed === 1,
            canRetake: attempt.passed === 0,
            missed: questions
              .filter((q) => q.score! < MAX_SCORE)
              .map((q) => ({
                question: q.text,
                score: round2(q.score!),
                guestAnswered: labels(q, q.selected!),
                rules: rulesToExplain(q),
              })),
          }
        : null,
    };
  }

  // Guest

  /** Saves one answer with its score, and closes the quiz when it was the last one. */
  function answer(attemptId: string, questionId: string, selected: string[]) {
    return transaction(db, () => {
      const attempt = attemptRow(attemptId);
      const questions = questionRows(attemptId);
      const question = questions.find((q) => q.id === questionId);
      if (!question) throw new AppError(404, "UNKNOWN_QUESTION", "This question is not part of the quiz.");

      const picked = [...new Set(selected)].sort();
      const correct = ids(question.correct);
      if (picked.length === 0 || picked.some((id) => !(OPTION_IDS as readonly string[]).includes(id))) {
        throw new AppError(400, "INVALID_SELECTION", "Choose from the options of the question.");
      }
      // Only a single-answer question has a limit. On the others, a wrong option costs points instead.
      if (correct.length === 1 && picked.length > 1) throw new AppError(400, "TOO_MANY_SELECTED", "Choose one answer.");
      if (question.selected !== null) {
        // The same answer again is a network retry. A different one would rewrite history.
        if (question.selected === JSON.stringify(picked)) return guestView(attempt);
        throw new AppError(409, "ALREADY_ANSWERED", "This question was already answered and cannot be changed.");
      }

      question.score = scoreAnswer(correct, picked);
      db.prepare("INSERT INTO answers (question_id, selected, score, answered_at) VALUES (?, ?, ?, ?)")
        .run(questionId, JSON.stringify(picked), question.score, now());
      const ruleKeys = rulesOf(questionId).map((r) => r.key);
      const missed = missedRules(ruleKeys, JSON.parse(question.option_rules), correct, picked);
      for (const key of ruleKeys) {
        db.prepare("INSERT INTO rule_results (question_id, rule_key, missed) VALUES (?, ?, ?)")
          .run(questionId, key, missed.has(key) ? 1 : 0);
      }

      // The last answer closes the attempt, in the same transaction.
      if (questions.every((q) => q.score !== null)) {
        const final = finalScore(questions.map((q) => ({ score: q.score!, weight: q.weight })));
        db.prepare("UPDATE attempts SET completed_at = ?, final_score = ?, passed = ? WHERE id = ?")
          .run(now(), final, final >= attempt.pass_score ? 1 : 0, attemptId);
      }
      return guestView(attemptRow(attemptId));
    });
  }

  /** Starts another try after a failed quiz, as a new attempt. */
  async function retake(attemptId: string) {
    const attempt = attemptRow(attemptId);
    const latest = latestAttempt(attempt.building_id, attempt.guest_ref)!;
    // Asking twice, or from an old link, leads to the retake that already exists.
    if (latest.number > attempt.number) return guestView(latest);
    if (!attempt.completed_at) throw new AppError(409, "QUIZ_OPEN", "Finish this quiz first.");
    if (attempt.passed) throw new AppError(409, "ALREADY_PASSED", "This quiz is already passed.");
    return guestView(await createAttempt(attempt.building_id, attempt.guest_ref, attempt.number + 1));
  }

  // Front desk

  /** Creates the guest's quiz. For a guest who already has one, returns their latest. */
  async function createQuiz(buildingId: string, guestRef: string) {
    rulesUrl(buildingId);
    const existing = latestAttempt(buildingId, guestRef);
    const attempt = existing ?? (await createAttempt(buildingId, guestRef, 1));
    return { created: !existing, quiz: { attemptId: attempt.id, guestRef, link: `/quiz/${attempt.id}` } };
  }

  /** One attempt for the front desk, with the mistakes that cost the guest the most points first. */
  function frontDeskView(attempt: AttemptRow) {
    const questions = questionRows(attempt.id);
    return {
      attemptId: attempt.id,
      number: attempt.number,
      link: `/quiz/${attempt.id}`,
      status: !attempt.completed_at ? "not finished" : attempt.passed ? "ready" : "needs review",
      answered: questions.filter((q) => q.selected !== null).length,
      questions: questions.length,
      finalScore: attempt.final_score === null ? null : round2(attempt.final_score),
      maxScore: MAX_SCORE,
      percent: attempt.final_score === null ? null : percentOf(attempt.final_score),
      createdAt: attempt.created_at,
      completedAt: attempt.completed_at,
      missed: questions
        .filter((q) => q.score !== null && q.score < MAX_SCORE)
        .map((q) => ({
          question: q.text,
          guestAnswered: labels(q, q.selected!),
          correctAnswers: labels(q, q.correct),
          rules: rulesToExplain(q),
          weightedPointsLost: round2((MAX_SCORE - q.score!) * q.weight),
        }))
        .sort((a, b) => b.weightedPointsLost - a.weightedPointsLost),
    };
  }

  /** The latest attempt of each guest, with the earlier ones as history. */
  function listGuests(buildingId: string) {
    rulesUrl(buildingId);
    const rows = db
      .prepare("SELECT * FROM attempts WHERE building_id = ? ORDER BY rowid DESC LIMIT 500")
      .all(buildingId) as unknown as AttemptRow[];
    const byGuest = new Map<string, AttemptRow[]>();
    for (const row of rows) byGuest.set(row.guest_ref, [...(byGuest.get(row.guest_ref) ?? []), row]);
    return [...byGuest].map(([guestRef, attempts]) => {
      const [latest, ...earlier] = attempts.sort((a, b) => b.number - a.number).map(frontDeskView);
      return { guestRef, latest: latest!, earlier };
    });
  }

  /**
   * How often each rule was missed. Only first attempts count: a retake comes after the guest read the
   * rule, and it asks about missed rules on purpose, so it would distort the percentage.
   * On a question about two rules, each one is counted on its own.
   */
  function mostMissedRules(buildingId: string) {
    rulesUrl(buildingId);
    const rows = db
      .prepare(
        `SELECT r.section, r.text AS rule, COUNT(*) AS asked, SUM(res.missed) AS missed
         FROM rule_results res JOIN questions q ON q.id = res.question_id
         JOIN attempts t ON t.id = q.attempt_id
         JOIN question_rules r ON r.question_id = q.id AND r.rule_key = res.rule_key
         WHERE t.building_id = ? AND t.number = 1
         GROUP BY r.rule_key`,
      )
      .all(buildingId) as { section: string; rule: string; asked: number; missed: number }[];
    return rows
      .filter((r) => r.missed > 0)
      .map((r) => ({ ...r, missedPercent: Math.round((100 * r.missed) / r.asked) }))
      .sort((a, b) => b.missedPercent - a.missedPercent || b.missed - a.missed);
  }

  return {
    getQuiz: (id: string) => guestView(attemptRow(id)),
    answer,
    retake,
    createQuiz,
    listGuests,
    mostMissedRules,
  };
}
