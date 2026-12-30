// Writes one quiz per building with the configured LLM, without saving it. Shows what was accepted and rejected.
import { loadConfig } from "../src/config.js";
import { generateQuiz } from "../src/generate.js";
import { createLlm } from "../src/llm.js";
import { seeded } from "../src/random.js";
import { fetchRules, parseRules, sha } from "../src/rules.js";

const config = loadConfig();
if (!config.llm) {
  console.error("No LLM configured. Set LLM_API_KEY in .env first.");
  process.exit(1);
}
const llm = createLlm(config.llm, (call) => console.log("LLM call:", JSON.stringify(call)));
for (const [id, url] of config.buildings) {
  console.log(`\n=== ${id}`);
  const { questions, report } = await generateQuiz({
    doc: parseRules(await fetchRules(url)),
    size: config.quizSize,
    rng: seeded(sha(String(Date.now()))),
    asked: { sections: new Map(), rules: new Map() },
    llm,
    budgetMs: config.llm.budgetMs,
  });
  for (const q of questions) {
    console.log(`\n[${q.source}] ${q.text}`);
    for (const o of q.options) console.log(`  ${o.correct ? "✓" : " "} ${o.text}`);
    for (const r of q.rules) console.log(`    rule: ${r.text}`);
  }
  console.log("\nReport:", JSON.stringify(report, null, 2));
}
