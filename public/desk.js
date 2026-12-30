import { api, el } from "/common.js";

const $ = (id) => document.getElementById(id);
// The key stays in this browser tab and is forgotten when the tab closes.
const call = (method, path, body) =>
  api(method, `/api/desk${path}`, body, { authorization: `Bearer ${sessionStorage.getItem("deskKey") ?? ""}` });

const table = (headers, rows) =>
  el("table", {},
    el("thead", {}, el("tr", {}, ...headers.map(([text, className = ""]) => el("th", { scope: "col", className }, text)))),
    el("tbody", {}, ...rows));

/** "harbor-lofts" → "Harbor Lofts" */
const buildingName = (id) => id.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");

const STATUS_CLASS = { ready: "ready", "needs review": "review" };

/** The rules to go over with the guest, folded until someone opens them. */
function attemptDetails(attempt) {
  if (attempt.missed.length === 0) return attempt.status === "not finished" ? "" : "Nothing missed";
  return el("details", {},
    el("summary", {}, `${attempt.missed.length} to review`),
    ...attempt.missed.map((m) => el("div", { style: "margin-top:12px" },
      ...m.rules.map((r) => el("blockquote", {}, r.text)),
      el("p", { className: "soft small", style: "margin:4px 0 0 17px" }, `Asked: ${m.question}`),
      el("p", { className: "soft small", style: "margin:0 0 0 17px" }, `Guest answered: ${m.guestAnswered.join(" / ")}`))));
}

const attemptSummary = (a) =>
  a.status === "not finished" ? `${a.answered} of ${a.questions} answered` : `${a.finalScore} / ${a.maxScore} (${a.percent}%)`;

function guestRow({ guestRef, latest, earlier }) {
  return el("tr", {},
    el("td", {}, guestRef),
    el("td", { className: `status ${STATUS_CLASS[latest.status] ?? ""}` }, latest.status),
    el("td", { className: "num" }, attemptSummary(latest)),
    el("td", {}, attemptDetails(latest)),
    el("td", {}, earlier.length === 0 ? "" : el("details", {},
      el("summary", {}, `${earlier.length} earlier`),
      ...earlier.map((a) => el("div", { style: "margin-top:8px" }, `Try ${a.number}: ${attemptSummary(a)}, ${a.status} `, attemptDetails(a))))),
    el("td", {}, el("a", { href: latest.link }, "Open")));
}

async function refresh() {
  const query = `?buildingId=${encodeURIComponent($("building").value)}`;
  const [missed, guests] = await Promise.all([call("GET", `/most-missed${query}`), call("GET", `/guests${query}`)]);
  $("missed").replaceChildren(missed.length === 0
    ? el("p", { className: "soft" }, "No mistakes yet.")
    : table([["Section"], ["Rule"], ["Asked", "num"], ["Missed", "num"], ["Missed %", "num"]],
        missed.map((m) => el("tr", {},
          el("td", {}, m.section),
          el("td", {}, m.rule),
          el("td", { className: "num" }, String(m.asked)),
          el("td", { className: "num" }, String(m.missed)),
          el("td", { className: "num" }, `${m.missedPercent}%`)))));
  $("guests").replaceChildren(guests.length === 0
    ? el("p", { className: "soft" }, "No quizzes yet.")
    : table([["Reservation"], ["Status"], ["Score", "num"], ["Rules to explain"], ["History"], ["Quiz"]], guests.map(guestRow)));
}

/** Runs an action, and shows its error message if it fails. */
async function attempt(action) {
  $("error").textContent = "";
  try {
    await action();
  } catch (err) {
    $("error").textContent = err.message;
    if (err.status === 401) {
      sessionStorage.removeItem("deskKey");
      $("desk").hidden = true;
      $("login").hidden = false;
    }
  }
}

const open = () => attempt(async () => {
  const buildings = await call("GET", "/buildings");
  $("building").replaceChildren(...buildings.map((id) => el("option", { value: id }, buildingName(id))));
  $("login").hidden = true;
  $("desk").hidden = false;
  await refresh();
});

$("login").addEventListener("submit", (event) => {
  event.preventDefault();
  sessionStorage.setItem("deskKey", $("key").value);
  open();
});

$("building").addEventListener("change", () => {
  $("link").replaceChildren();
  attempt(refresh);
});

$("create").addEventListener("submit", (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  $("link").textContent = "Writing the questions. This can take up to a minute…";
  attempt(async () => {
    try {
      const quiz = await call("POST", "/quizzes", { buildingId: $("building").value, guestRef: $("guest").value });
      const href = new URL(quiz.link, location.href).href;
      $("link").replaceChildren(`Link for ${quiz.guestRef}: `, el("a", { href }, href));
      event.target.reset();
      await refresh();
    } catch (err) {
      $("link").replaceChildren();
      throw err;
    } finally {
      button.disabled = false;
    }
  });
});

if (sessionStorage.getItem("deskKey")) open();
