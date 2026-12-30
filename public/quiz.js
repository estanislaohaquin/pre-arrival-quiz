import { api, el } from "/common.js";

const app = document.getElementById("app");
const url = `/api/quiz/${location.pathname.split("/").pop()}`;

function show(...nodes) {
  app.replaceChildren(...nodes.filter(Boolean));
  // Moves keyboard and screen reader users to the new content.
  const heading = app.querySelector("h1, legend");
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

function render(quiz) {
  // The server knows which questions are answered, so a reload continues at the first open one.
  const index = quiz.questions.findIndex((q) => q.selected === null);
  if (index === -1) showResult(quiz);
  else showQuestion(quiz, index);
}

function showQuestion(quiz, index) {
  const q = quiz.questions[index];
  const send = el("button", { type: "submit", disabled: true }, "Save answer");
  const error = el("p", { className: "error" });
  error.setAttribute("role", "alert");
  const inputs = q.options.map((o) => el("input", { type: q.multiple ? "checkbox" : "radio", name: "option", value: o.id }));
  const chosen = () => inputs.filter((i) => i.checked).map((i) => i.value);
  const update = () => {
    send.disabled = chosen().length === 0;
  };

  const form = el("form", { className: "card" },
    el("fieldset", {},
      el("legend", {}, q.text),
      el("p", { className: "soft" }, q.multiple ? "Select all that apply. Wrong choices take points away." : "Choose one answer."),
      ...q.options.map((o, i) => el("label", { className: "option" }, inputs[i], el("span", {}, o.text)))),
    el("p", { className: "soft small", style: "margin-top:16px" }, "You cannot change an answer after you save it."),
    error,
    send);
  form.addEventListener("change", update);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    send.disabled = true;
    error.textContent = "";
    try {
      render(await api("PUT", `${url}/answers/${q.id}`, { selected: chosen() }));
    } catch (err) {
      // Another tab may have answered this question already: show what is saved.
      if (err.status === 409) return load();
      error.textContent = err.message;
      send.disabled = false;
    }
  });

  const progress = el("progress", { max: quiz.questions.length, value: index });
  progress.setAttribute("aria-label", "Questions answered");
  show(
    index === 0 ? el("p", {}, "A few questions about the house rules, so there are no surprises during your stay.") : null,
    el("p", { className: "soft small" }, `Question ${index + 1} of ${quiz.questions.length}`),
    progress,
    form);
}

/** Result page: the score, the rule behind each mistake and, after a failed quiz, the optional retake. */
function showResult({ result }) {
  const error = el("p", { className: "error" });
  error.setAttribute("role", "alert");
  const again = el("button", { type: "button" }, "Try again with new questions");
  again.addEventListener("click", async () => {
    again.disabled = true;
    again.textContent = "Preparing your questions…";
    error.textContent = "";
    try {
      const next = await api("POST", `${url}/retake`);
      location.assign(`/quiz/${next.id}`);
    } catch (err) {
      error.textContent = err.message;
      again.disabled = false;
      again.textContent = "Try again with new questions";
    }
  });

  show(
    el("h1", {}, result.passed ? "You are ready for your stay" : "Some rules need another look"),
    el("div", { className: "card" },
      el("div", { className: "score" }, `${result.finalScore} / ${result.maxScore} (${result.percent}%)`),
      el("p", { className: "soft", style: "margin:8px 0 0" },
        result.passed ? "Thank you. The front desk can see that you finished." : "This does not affect your check-in. The front desk can help you with any question.")),
    ...(result.missed.length
      ? [el("h2", {}, "What the rules say about your mistakes"),
        ...result.missed.map((m) => el("div", { className: "card" },
          el("p", { style: "font-weight:600" }, m.question),
          el("p", { className: "soft small" }, m.score > 0 ? `Partly right: ${m.score} of ${result.maxScore} points` : "Not right"),
          el("p", { style: "margin-bottom:4px" }, "You answered:"),
          el("ul", { className: "answers" }, ...m.guestAnswered.map((text) => el("li", {}, text))),
          el("p", { style: "margin-bottom:0" }, m.rules.length === 1 ? "The rule:" : "The rules:"),
          ...m.rules.map((r) => el("blockquote", {}, r.text))))]
      : []),
    result.canRetake ? el("div", {}, el("p", {}, "You can try again if you want to. It is optional."), again, error) : null);
}

async function load() {
  try {
    render(await api("GET", url));
  } catch (err) {
    show(el("h1", {}, err.status === 404 ? "We could not find this quiz" : "The quiz could not be loaded"), el("p", {}, err.message));
  }
}
load();
