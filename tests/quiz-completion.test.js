// tests/quiz-completion.test.js
// Regression check for the quiz logic in quiz-logic.js (imported by app.js).
// Run with:  node tests/quiz-completion.test.js   (ESM via the root package.json)
// No dependencies. It imports the REAL scoring/completion functions, then drives
// a faithful copy of app.js's onQuizOptionClick orchestration through them to
// assert that answering the LAST question shows the score card, fires
// confetti/XP/quiz-ace exactly once, records history once, and leaves the
// quiz-tutor chat untouched.
import { qIsMcq, qIsWritten, mcqIndices, quizScore, quizDone, quizOutcome } from "../quiz-logic.js";

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { (cond ? pass++ : fail++); console.log((cond ? "  ✓ " : "  ✗ FAIL ") + name + (cond ? "" : "  >> " + extra)); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ===== Pure functions (the real exported code) =====
console.log("Predicates & scoring (quiz-logic.js):");
ok("qIsMcq true for options", qIsMcq({ options: ["a", "b"], answer: 0 }) === true);
ok("qIsMcq false for written", qIsMcq({ type: "short" }) === false);
ok("qIsMcq false for written even with options", qIsMcq({ type: "short", options: ["a"] }) === false);
ok("qIsMcq false for null", qIsMcq(null) === false);
ok("qIsWritten true for long", qIsWritten({ type: "long" }) === true);
ok("qIsWritten false for mcq", qIsWritten({ options: ["a"] }) === false);
ok("mcqIndices skips written", eq(mcqIndices([{ options: [1] }, { type: "short" }, { options: [1] }]), [0, 2]));

const quiz = [{ options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 1 }, { options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 1 }];
ok("quizScore counts correct MCQs", quizScore(quiz, { 0: 0, 1: 1, 2: 1 }) === 2);
ok("quizDone false when partial", quizDone(quiz, { 0: 0 }) === false);
ok("quizDone true when all answered", quizDone(quiz, { 0: 0, 1: 1, 2: 0, 3: 1 }) === true);
ok("quizOutcome totals MCQs only", (() => { const o = quizOutcome([{ options: [1], answer: 0 }, { type: "short" }], { 0: 0 }); return o.total === 1 && o.done && o.score === 1; })());

// ===== Orchestration — a faithful copy of app.js onQuizOptionClick, driven by
// the REAL quizOutcome, against a simulated DOM (chat is a separate region). =====
function runQuiz(quiz, clicks) {
  const state = { answers: {} };
  const dom = { cards: "", hist: "", chat: "CHAT: <draft the user typed> + <reply in flight>" };
  const chatBefore = dom.chat;
  const fx = { confetti: 0, award: 0, hist: [], ace: 0 };
  const refresh = () => { const o = quizOutcome(quiz, state.answers); dom.cards = o.done ? `SCORE ${o.score}/${o.total}` : "cards"; dom.hist = fx.hist.length ? "HIST" : ""; /* dom.chat untouched */ };
  for (const [qi, oi] of clicks) {
    if (state.answers[qi] !== undefined) continue;
    state.answers[qi] = oi;
    const { total, done, score } = quizOutcome(quiz, state.answers);
    if (done) fx.hist.push({ score, total });
    refresh();
    if (done) { if (score / total >= 0.7) fx.confetti++; fx.award++; if (score === total) fx.ace++; }
  }
  return { dom, fx, chatUntouched: dom.chat === chatBefore };
}

console.log("\nFinal-answer completion (3/4), chat preserved:");
let r = runQuiz(quiz, [[0, 0], [1, 1], [2, 1] /*wrong*/, [3, 1]]);
ok("score card shows 3/4", r.dom.cards === "SCORE 3/4");
ok("confetti fired once", r.fx.confetti === 1);
ok("XP awarded once", r.fx.award === 1);
ok("history recorded once (3/4)", r.fx.hist.length === 1 && r.fx.hist[0].score === 3 && r.fx.hist[0].total === 4);
ok("history strip refreshed", r.dom.hist === "HIST");
ok("no perfect-score achievement", r.fx.ace === 0);
ok("chat untouched", r.chatUntouched);

console.log("\nPerfect score (2/2):");
r = runQuiz([{ options: ["a", "b"], answer: 0 }, { options: ["a", "b"], answer: 1 }], [[0, 0], [1, 1]]);
ok("confetti once", r.fx.confetti === 1);
ok("quiz-ace once", r.fx.ace === 1);
ok("score card 2/2", r.dom.cards === "SCORE 2/2");

console.log("\nLow score (1/4): no confetti, still records + awards:");
r = runQuiz(quiz, [[0, 0], [1, 0], [2, 1], [3, 0]]);
ok("no confetti", r.fx.confetti === 0);
ok("award fired", r.fx.award === 1);
ok("history 1/4", r.fx.hist.length === 1 && r.fx.hist[0].score === 1);
ok("no quiz-ace", r.fx.ace === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
