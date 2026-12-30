import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * An attempt is one guest going once through one quiz. Its questions belong to it and are frozen
 * from the moment it is created. A retake is a new attempt with new questions.
 */
const SCHEMA = `
-- Every version of a house-rules page we have used.
CREATE TABLE IF NOT EXISTS rules_snapshots (
  id INTEGER PRIMARY KEY,
  building_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  source_url TEXT NOT NULL,
  markdown TEXT NOT NULL,             -- the full page, exactly as it was read
  first_seen_at TEXT NOT NULL,
  UNIQUE (building_id, hash)
);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,                -- long random code, also the guest's link
  building_id TEXT NOT NULL,
  guest_ref TEXT NOT NULL,
  number INTEGER NOT NULL,            -- 1 for the first try, 2 for the first retake, ...
  snapshot_id INTEGER NOT NULL REFERENCES rules_snapshots(id),
  pass_score REAL NOT NULL,           -- copied here, so changing the setting never changes old results
  generation_report TEXT NOT NULL,    -- JSON: questions rejected and LLM errors
  created_at TEXT NOT NULL,
  completed_at TEXT,
  final_score REAL,
  passed INTEGER,
  UNIQUE (building_id, guest_ref, number)
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempts(id),
  position INTEGER NOT NULL,
  weight REAL NOT NULL,
  text TEXT NOT NULL,
  options TEXT NOT NULL,              -- JSON: [{id, text}]
  correct TEXT NOT NULL,              -- JSON: [option id]
  option_rules TEXT NOT NULL,         -- JSON: {option id: the rule that makes it true or false}
  source TEXT NOT NULL CHECK (source IN ('llm', 'fallback')),
  UNIQUE (attempt_id, position)
);

-- Which rules each question is about. One row, or two for a multiple-answer question.
CREATE TABLE IF NOT EXISTS question_rules (
  question_id TEXT NOT NULL REFERENCES questions(id),
  rule_key TEXT NOT NULL,
  section TEXT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (question_id, rule_key)
);

CREATE TABLE IF NOT EXISTS answers (
  question_id TEXT PRIMARY KEY REFERENCES questions(id),
  selected TEXT NOT NULL,             -- JSON: [option id]
  score REAL NOT NULL,
  answered_at TEXT NOT NULL
);

-- What each answer says about each rule of its question. The most missed rules are counted from here.
CREATE TABLE IF NOT EXISTS rule_results (
  question_id TEXT NOT NULL REFERENCES answers(question_id),
  rule_key TEXT NOT NULL,
  missed INTEGER NOT NULL,
  PRIMARY KEY (question_id, rule_key)
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error TEXT,
  latency_ms INTEGER NOT NULL,
  tokens INTEGER,
  created_at TEXT NOT NULL
);

-- The database itself refuses to rewrite history, even if the code has a bug.
${["rules_snapshots", "questions", "question_rules", "answers", "rule_results"]
  .flatMap((table) =>
    ["UPDATE", "DELETE"].map(
      (op) => `CREATE TRIGGER IF NOT EXISTS ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table}
BEGIN SELECT RAISE(ABORT, '${table} are immutable'); END;`,
    ),
  )
  .join("\n")}
CREATE TRIGGER IF NOT EXISTS attempts_final BEFORE UPDATE ON attempts WHEN OLD.completed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'completed attempts are immutable'); END;
CREATE TRIGGER IF NOT EXISTS attempts_no_delete BEFORE DELETE ON attempts
BEGIN SELECT RAISE(ABORT, 'attempts cannot be deleted'); END;
`;

/** Raise this when the tables change. */
const SCHEMA_VERSION = 2;

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  const { tables } = db.prepare("SELECT COUNT(*) AS tables FROM sqlite_master").get() as { tables: number };
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (tables > 0 && version !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`${path} was created by another version of the app. Move it away, or set another DB_PATH.`);
  }
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}

/** Runs fn so that either everything it writes is saved, or nothing is. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
