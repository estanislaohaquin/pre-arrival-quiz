import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { openDb, transaction } from "../src/db.js";

function seeded() {
  const db = openDb(":memory:");
  db.exec(`
    INSERT INTO rules_snapshots VALUES (1, 'b', 'h', 'http://x', '# md', 'now');
    INSERT INTO attempts (id, building_id, guest_ref, number, snapshot_id, pass_score, generation_report, created_at)
      VALUES ('t', 'b', 'g', 1, 1, 2.8, '{}', 'now');
    INSERT INTO questions VALUES ('q', 't', 0, 1.0, 'text', '[]', '["a"]', '{}', 'fallback');
    INSERT INTO answers VALUES ('q', '["a"]', 4, 'now');
    INSERT INTO rule_results VALUES ('q', 'R1', 0);
  `);
  return db;
}

it("refuses to change or delete questions and answers", () => {
  const db = seeded();
  for (const sql of [
    "UPDATE questions SET correct = '[\"b\"]'",
    "UPDATE questions SET weight = 9",
    "DELETE FROM questions",
    "UPDATE answers SET score = 0",
    "DELETE FROM answers",
    "UPDATE rule_results SET missed = 1",
    "UPDATE rules_snapshots SET markdown = ''",
  ]) {
    expect(() => db.exec(sql), sql).toThrow(/immutable/);
  }
});

it("lets an attempt be completed once, and never changed after that", () => {
  const db = seeded();
  db.exec("UPDATE attempts SET completed_at = 'now', final_score = 4, passed = 1");
  expect(() => db.exec("UPDATE attempts SET final_score = 0")).toThrow(/immutable/);
  expect(() => db.exec("DELETE FROM attempts")).toThrow(/cannot be deleted/);
});

it("saves nothing when a transaction fails halfway", () => {
  const db = openDb(":memory:");
  expect(() =>
    transaction(db, () => {
      db.exec("INSERT INTO rules_snapshots VALUES (1, 'b', 'h', 'http://x', '# md', 'now')");
      throw new Error("boom");
    }),
  ).toThrow("boom");
  expect(db.prepare("SELECT COUNT(*) AS n FROM rules_snapshots").get()).toEqual({ n: 0 });
});

it("opens its own file again, but not one with other tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "quiz-"));
  openDb(join(dir, "new.db")).close();
  openDb(join(dir, "new.db")).close();
  const old = new DatabaseSync(join(dir, "old.db"));
  old.exec("CREATE TABLE questions (id TEXT)");
  old.close();
  expect(() => openDb(join(dir, "old.db"))).toThrow(/another version/);
});
