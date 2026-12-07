// quiz-logic.js — pure quiz scoring / completion logic (no DOM, no app state).
// ─────────────────────────────────────────────────────────────────────────────
// Shared by app.js (the quiz UI) and tests/quiz-completion.test.js, so the test
// exercises the real code rather than a copy. Everything here is a pure function
// of (quiz, answers): quiz is the array of questions; answers is a map
// { questionIndex -> chosenOptionIndex } for the MCQs the student has answered.
// ─────────────────────────────────────────────────────────────────────────────

// A written question is answered in prose (lives in the Test tool, not the quiz).
export const qIsWritten = (q) => !!q && (q.type === "short" || q.type === "long");
// A multiple-choice question has an options array (and isn't a written one).
export const qIsMcq = (q) => !!q && !qIsWritten(q) && Array.isArray(q.options);

// Indices of the MCQs in a quiz (written questions are skipped), preserving order.
export const mcqIndices = (quiz) =>
  (quiz || []).map((q, i) => (qIsMcq(q) ? i : -1)).filter((i) => i >= 0);

// Number of MCQs answered correctly so far.
export function quizScore(quiz, answers) {
  const a = answers || {};
  return mcqIndices(quiz).reduce((s, i) => s + (a[i] === quiz[i].answer ? 1 : 0), 0);
}

// True once every MCQ has an answer (and there's at least one MCQ).
export function quizDone(quiz, answers) {
  const a = answers || {};
  const idx = mcqIndices(quiz);
  return idx.length > 0 && idx.every((i) => a[i] !== undefined);
}

// Everything the UI needs about the current state, in one call.
// { mcqIdx, total (MCQ count), done, score }.
export function quizOutcome(quiz, answers) {
  const a = answers || {};
  const mcqIdx = mcqIndices(quiz);
  const total = mcqIdx.length;
  const done = total > 0 && mcqIdx.every((i) => a[i] !== undefined);
  const score = mcqIdx.reduce((s, i) => s + (a[i] === quiz[i].answer ? 1 : 0), 0);
  return { mcqIdx, total, done, score };
}
