// tests/quiz-completion.test.js
// Regression check for the quiz partial-render completion path in app.js
// (onQuizOptionClick / refreshQuizCards / quizCardsHTML). Run with:
//     node tests/quiz-completion.test.js
// No dependencies. It mirrors the app's logic against a tiny simulated DOM and
// asserts that answering the LAST question: shows the score card, fires
// confetti/XP/achievement exactly once, records history once, and — crucially —
// leaves the quiz-tutor chat untouched. (Logic-level: it reproduces the
// functions rather than importing them, since app.js isn't a module here.)
const qIsWritten = (q) => q && (q.type === "short" || q.type === "long");
const qIsMcq = (q) => q && !qIsWritten(q) && Array.isArray(q.options);

// ---- instrumentation ----
let calls = { confetti: 0, award: 0, celebrate: [], pushQuizHist: [], typesetMath: 0, wireQuizCards: 0 };
function confetti() { calls.confetti++; }
function award(n) { calls.award++; calls.awardXP = (calls.awardXP || 0) + n; }
function celebrate(id) { calls.celebrate.push(id); }
function pushQuizHist(id, score, total) { calls.pushQuizHist.push({ id, score, total }); hist.push({ score, total }); }
const hist = [];
function quizHistLine() { return hist.length ? `HIST(best/attempts: ${hist.length})` : ""; }
function typesetMath() { calls.typesetMath++; }

// ---- fake DOM: three independent regions ----
const dom = {
  "quiz-cards": { innerHTML: "" },
  "quiz-hist":  { innerHTML: "" },
  "quiz-chat":  { innerHTML: "CHAT: <draft text the user typed> + <reply in flight>" },
};
const $ = (sel) => dom[sel.replace("#", "")] || null;

// ---- state ----
const state = { current: { id: "n1", quiz: null }, quiz: { answers: {} } };

// ---- real functions (copied) ----
function quizCardsHTML() {
  const quiz = state.current.quiz || [];
  const answered = state.quiz.answers;
  const mcqIdx = quiz.map((q, i) => (qIsMcq(q) ? i : -1)).filter((i) => i >= 0);
  const done = mcqIdx.length > 0 && mcqIdx.every((i) => answered[i] !== undefined);
  const score = mcqIdx.reduce((s, i) => s + (answered[i] === quiz[i].answer ? 1 : 0), 0);
  const cards = quiz.map((q, qi) => (qIsMcq(q) ? `CARD${qi}(sel=${answered[qi]})` : "")).join("|");
  const scoreCard = done
    ? `<div class="quiz-score"><div class="num">${score}/${mcqIdx.length}</div></div>`
    : "";
  return cards + scoreCard;
}
function wireQuizCards() { calls.wireQuizCards++; }
function refreshQuizCards() {
  const c = $("#quiz-cards"); if (!c) return;
  c.innerHTML = quizCardsHTML();
  wireQuizCards();
  typesetMath(c);
  const h = $("#quiz-hist"); if (h) h.innerHTML = quizHistLine(state.current.id);
}
function onQuizOptionClick(qi, oi) {
  if (state.quiz.answers[qi] !== undefined) return;
  state.quiz.answers[qi] = oi;
  const quiz = state.current.quiz || [];
  const mcqIdx = quiz.map((q, i) => (qIsMcq(q) ? i : -1)).filter((i) => i >= 0);
  const done = mcqIdx.length > 0 && mcqIdx.every((i) => state.quiz.answers[i] !== undefined);
  let score = 0;
  if (done) {
    score = mcqIdx.reduce((s, i) => s + (state.quiz.answers[i] === quiz[i].answer ? 1 : 0), 0);
    pushQuizHist(state.current.id, score, mcqIdx.length);
  }
  refreshQuizCards();
  if (done) {
    if (score / mcqIdx.length >= 0.7) confetti();
    award(4 + score * 2);
    if (score === mcqIdx.length) celebrate("quiz-ace");
  }
}

// ---- helpers for the test ----
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { (cond ? pass++ : fail++); console.log((cond ? "  ✓ " : "  ✗ FAIL ") + name + (cond ? "" : "  >> " + extra)); };
function reset(quiz) {
  state.current.quiz = quiz; state.quiz = { answers: {} };
  hist.length = 0;
  calls = { confetti: 0, award: 0, celebrate: [], pushQuizHist: [], typesetMath: 0, wireQuizCards: 0 };
  dom["quiz-cards"].innerHTML = ""; dom["quiz-hist"].innerHTML = "";
  dom["quiz-chat"].innerHTML = "CHAT: <draft text the user typed> + <reply in flight>";
}

// ===== Scenario 1: 4 MCQs, answer all; get 3/4 (one wrong). =====
console.log("Scenario 1 — 4 MCQs, final answer completes the quiz (3/4):");
reset([
  { options: ["a", "b"], answer: 0 },
  { options: ["a", "b"], answer: 1 },
  { options: ["a", "b"], answer: 0 },
  { options: ["a", "b"], answer: 1 },
]);
const chatBefore = dom["quiz-chat"].innerHTML;
onQuizOptionClick(0, 0); // right
onQuizOptionClick(1, 1); // right
onQuizOptionClick(2, 1); // WRONG (answer 0)
ok("before final: no score card", !dom["quiz-cards"].innerHTML.includes("quiz-score"));
ok("before final: no confetti/award yet", calls.confetti === 0 && calls.award === 0 && calls.pushQuizHist.length === 0);
onQuizOptionClick(3, 1); // right → completes
ok("final: score card shown", dom["quiz-cards"].innerHTML.includes("quiz-score"));
ok("final: score is 3/4", dom["quiz-cards"].innerHTML.includes(">3/4<"));
ok("final: confetti fired once", calls.confetti === 1);
ok("final: award fired once", calls.award === 1);
ok("final: history recorded once (3/4)", calls.pushQuizHist.length === 1 && calls.pushQuizHist[0].score === 3 && calls.pushQuizHist[0].total === 4);
ok("final: history strip refreshed", dom["quiz-hist"].innerHTML.includes("HIST"));
ok("final: NOT a perfect-score achievement", !calls.celebrate.includes("quiz-ace"));
ok("final: CHAT untouched", dom["quiz-chat"].innerHTML === chatBefore);
ok("re-click an answered option does nothing", (() => { const b = { ...calls }; onQuizOptionClick(3, 0); return calls.award === b.award && calls.pushQuizHist.length === b.pushQuizHist.length; })());

// ===== Scenario 2: perfect score fires quiz-ace + confetti. =====
console.log("\nScenario 2 — perfect 2/2 fires confetti + quiz-ace:");
reset([{ options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 1 }]);
onQuizOptionClick(0, 0); onQuizOptionClick(1, 1);
ok("confetti once", calls.confetti === 1);
ok("quiz-ace achievement", calls.celebrate.includes("quiz-ace"));
ok("score 2/2 card", dom["quiz-cards"].innerHTML.includes(">2/2<"));

// ===== Scenario 3: low score (<70%) → NO confetti, still records + awards. =====
console.log("\nScenario 3 — 1/4 (25%): no confetti, still records history + XP:");
reset([
  { options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 0 },
  { options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 0 },
]);
onQuizOptionClick(0, 0); onQuizOptionClick(1, 1); onQuizOptionClick(2, 1); onQuizOptionClick(3, 1);
ok("no confetti", calls.confetti === 0);
ok("award fired", calls.award === 1);
ok("history 1/4", calls.pushQuizHist.length === 1 && calls.pushQuizHist[0].score === 1);
ok("no quiz-ace", !calls.celebrate.includes("quiz-ace"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
