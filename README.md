# Pre-arrival quiz

Turns a building's house rules (a Markdown page at a URL) into a short quiz for each guest, scores it, and shows the front desk which rules guests misunderstand.

Node.js and TypeScript, Fastify, SQLite, and any OpenAI-compatible LLM (Groq by default). What is simulated or missing for production is in [NOT BUILT](#not-built).

![How the quiz works and where each decision applies](docs/flow.svg)

## HOW TO RUN

You need Node.js 22.13 or newer.

```bash
npm install
cp .env.example .env
npm run build
npm start
```

Open http://localhost:3000. The front desk key is printed in the log when the app starts, or set your own in `OPS_API_KEY`. Create a quiz with any reservation number, then open its link as the guest.

If port 3000 is taken, use another one: `PORT=3001 npm start`, or change `PORT` in `.env`.

**LLM key (optional).** Put a free [Groq](https://console.groq.com/keys) key in `LLM_API_KEY`, inside `.env`, and restart the app. Without one, the app works the same with questions built by code. `npm run check:llm` prints a sample quiz for each building, with what was rejected and why, and saves nothing. I tested it with Groq's `gpt-oss-120b` writing and `gpt-oss-20b` verifying. My free account allows 8,000 tokens per minute for each model and a quiz used 3,000 to 4,500 on the writing one, so creating several quizzes in the same minute is slower and can bring in more code-built questions.

**House rules.** `HOUSE_RULES_URLS` is a list of `id=url` pairs. A raw GitHub file, a raw Gist and a normal Gist link all work, and a new building needs no code change. To use the copies in `./rules` instead, run `npm run rules` in another terminal and switch to the commented line in `.env`.

**Tests.** `npm test` and `npm run typecheck`. They need no network and no key.

<details>
<summary>The same flow with HTTP calls</summary>

```bash
# 1. Front desk: create the quiz. Returns {"attemptId", "guestRef", "link"}
curl -X POST localhost:3000/api/desk/quizzes -H "authorization: Bearer $KEY" \
  -H "content-type: application/json" -d '{"buildingId":"harbor-lofts","guestRef":"HL-1001"}'

# 2. Guest: read the quiz. "multiple" says if several options can be selected
curl localhost:3000/api/quiz/$ATTEMPT_ID

# 3. Guest: answer each question. The last answer returns the result
curl -X PUT localhost:3000/api/quiz/$ATTEMPT_ID/answers/$QUESTION_ID \
  -H "content-type: application/json" -d '{"selected":["b"]}'

# 4. Guest: try again, only after a failed quiz
curl -X POST localhost:3000/api/quiz/$ATTEMPT_ID/retake

# 5. Front desk: results per guest, and most missed rules
curl "localhost:3000/api/desk/guests?buildingId=harbor-lofts" -H "authorization: Bearer $KEY"
curl "localhost:3000/api/desk/most-missed?buildingId=harbor-lofts" -H "authorization: Bearer $KEY"
```

</details>

### Where things are

| File | What it does |
| --- | --- |
| `src/rules.ts` | Reads the page and splits it into rules |
| `src/plan.ts` | Chooses which rules to ask |
| `src/generate.ts` | LLM writes, code checks, second LLM verifies |
| `src/fallback.ts` | Builds questions without an LLM |
| `src/llm.ts` | Calls the LLM, with its timeout and rate-limit wait |
| `src/scoring.ts` | Scores, weights and final score |
| `src/db.ts` | Tables, and the triggers that make them immutable |
| `src/service.ts` | Creating, answering and retaking a quiz, and the front desk views |
| `src/app.ts` | HTTP routes and the front desk key |
| `public/` | The guest page and the front desk page |

## ASSUMPTIONS

### The five decisions

- **The LLM writes a question the rules do not support:** it is dropped and retried once with the reason, and if it fails again a question built by code from the rule's own text replaces it.
- **What "passed" means:** 70% or more (2.8 of 4). The front desk sees "ready" or "needs review" for each guest, with the rules to explain, and it never blocks check-in.
- **Retakes:** optional, and only after a failed quiz. A retake is a new attempt that starts with the missed rules, asked with new questions, and never repeats a rule answered right. The earlier attempt does not change.
- **What is immutable:** questions, options, correct answers and weights from the moment the quiz is created, and each answer from the moment it is saved. Database triggers enforce it.
- **What to do with the most missed rules:** explain them in the welcome message, or rewrite them on the house-rules page, starting with those that have a high percentage and enough answers.

### How a question is checked

1. Code chooses the rules. The LLM only writes the wording.
2. Code checks the shape, four different options, the number of correct ones, a word-for-word quote from the rule behind each correct one, that every number in a correct option appears in that section, and that the correct one is not much longer than the rest.
3. A second model answers the question from the rules without seeing the answer key. If it disagrees, the question is dropped.

One call has 20 seconds, and all the calls of one quiz have 45. If the API answers that the rate limit was reached and says how long to wait, the app waits once, as long as it fits in those 45 seconds. After that, the code-built questions fill the gaps. These checks reduce bad questions but cannot rule them out: both models can misread a rule in the same way. It happened in a test with Groq. Pine Court's rule says "Towels are in the unit; pool towels are not provided", and a question gave as correct "You must bring your own towel; pool towels are not provided". The model added the first half, the quote was real, and the verifier agreed. I then told both models to stick to what the text states, which makes this less likely but does not prevent it. The next step is to measure it, see [NOT BUILT](#not-built).

### Scoring

- **Multiple-answer questions** say "Select all that apply" and accept any number of options. The score is 4 × (correct selected − wrong selected) ÷ correct options, never below 0. The brief only says "proportional to the correctly selected answers". Without taking points away for wrong options, selecting everything would always score 4.
- **The percentage is rounded down**, so 69.9% never looks like the 70% needed to pass.
- **Order matters because later questions weigh more.** The four single-answer questions go first and the two multiple-answer ones last, at random within each group.

### Data

- **An attempt** is one guest going once through one quiz. Its questions are stored before the guest sees them, so a reload continues at the first unanswered question.
- **Each guest gets their own quiz**, from the sections and rules asked least so far in that building. This way the front desk learns about every rule.
- **A rule is one sentence** of the page, joined to the previous one when it makes no sense alone. Guests get different questions, so the front desk sees how often each rule was asked and missed, not each question.
- **The miss percentage counts first attempts only.** A retake comes after the guest has read the rule.
- **A question about two rules has one correct option for each**, so each rule is counted on its own. A rule is missed when its correct option was not selected, or when a wrong option about it was. A wrong option about any other rule costs points and is explained to the guest, but is not in the percentages, because that rule was not the one being asked.
- **The page is read once for each new quiz**, and every version used is stored in full. Each attempt points to its version. If the page is down, the last stored copy is used. An open quiz does not change when the rules do.

### Access

- **The guest's link is the access.** It has 128 random bits, so it cannot be guessed, but anyone who has it can open the quiz. The logs only keep its first four characters.
- **The front desk shares one key.**

## NOT BUILT

Left out on purpose, in the order I would build them:

1. **Real access control:** links that expire, and a user for each front desk employee.
2. **The connection to the reservation system.** In production, it would call `POST /api/desk/quizzes` for each new booking and send the link by email or SMS, with nobody involved. Here, the front desk page takes its place: a person types the reservation number and copies the link.
3. **Measuring what the checks miss.** A set of known bad questions, like the towel one above, run automatically on every prompt or model change to count how many the verifier lets through. With that number, a stronger verifier that checks each statement of an option separately. A person would only look at the questions it is unsure about, not approve every one.
4. **LLM observability** (Langfuse or similar). Each call's model, time, tokens and error are stored in `llm_calls`, and rejected questions in `attempts.generation_report`, but there is no screen for them.
5. **Asking the most missed rules more often.** Asking the least asked first is deliberate: it builds a baseline for every rule. Once there is enough data, the quiz can focus on the most missed ones.
6. **Other languages.** Splitting sentences and building questions by code assume English, 12-hour times and dollars.
7. **Deployment, rate limits and data retention.** The app is one process with one SQLite file. Node still marks its built-in SQLite as experimental, so production should move to Postgres.

## AI LOG

I used Claude (Claude Code) for planning, code, tests and this README.

**How it went.** Claude started coding right away. I stopped it. We spent about two hours on the problem first: what the front desk needs to learn, what each decision implies, debating options and drawing diagrams until the flow was clear. Only then did I let it build, in parts, explaining each one.

**Where I corrected it:**

- **Which rules to ask.** Its first version scored rules by risk. I objected that guests would always get the same questions, and a test confirmed it: 20 quizzes used the same 10 rules. The front desk would never learn about the rest. Now a guest's first quiz asks the least asked rules, which builds a baseline for all of them.
- **Blaming the right rule.** In a question about two rules, a half-right answer counted as a miss for both. I asked to separate them. Otherwise, the miss percentage of a rule the guest had understood would go up by mistake, and the front desk would end up explaining it.
- **Checking the LLM.** After a bad question got through, it suggested that a person approve the questions before guests see them. I said that defeats the point of automating this. The next step is now to measure what the verifier misses, and send only the doubtful cases to a person.

**What I kept from it:** the second model that answers without the answer key, the questions built by code, and the database triggers.

## TIME SPENT

5 hours.
