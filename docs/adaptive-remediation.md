# Design: Adaptive Remediation

**One line:** When a student gets something wrong, Recall generates targeted
practice on *that specific gap* and feeds it into their Daily Review — closing the
loop between performance and generation.

Status: proposed. Audience: maintainers.

## 1. Problem & principle

Today, performance data is a dead end. `weakQuizNotes()` and `computeProgress()`
(in `app.js`) *show* weak spots; Test grading *judges* answers — but nothing turns
a wrong answer into new study material. The student has to notice their own gap and
manually re-generate. **Principle: every miss should automatically produce a small,
specific, scheduled fix.**

## 2. Goals / Non-goals

- **Goal:** convert misses → a few targeted flashcards → seeded into the existing
  SRS queue, surfacing in **Today**.
- **Goal:** retire a weakness automatically once it's demonstrably fixed.
- **Non-goal (MVP):** silent/automatic generation (costs AI budget), cross-note
  concept graphs, class-level aggregation. Those are later phases.

## 3. Signals — where "misses" come from

All of these already exist in the app:

| Source | Signal | Where |
|---|---|---|
| Quiz | wrong MCQ option + the correct one + explanation | `quizOutcome` / quiz history (`quiz-hist`) |
| Test | `verdict: "partial"\|"incorrect"` + `feedback` + the model answer | `testgrade` result `items[]` |
| Feynman | `gaps[]` + `misconceptions[]` | `feynman` result |
| Flashcards | a card repeatedly rated "again"/hard (never reaches `SRS_MASTERED`) | `getSRS` / `getSched` |

**MVP uses quiz misses only** (richest + simplest); v2 adds Test and Feynman.

## 4. Signal → weakness (concept extraction)

Two approaches:

- **(a) Tag at generation time** — have the quiz/flashcard tasks emit a `concept`
  label per item. Precise, enables cross-note aggregation, but changes existing
  output schemas.
- **(b) Infer at remediation time** — feed the *missed questions + the student's
  wrong answers + the source note* to a new AI task and let it infer the concepts.

**Recommendation: ship (b) first.** Zero changes to existing generation, works on
every note/quiz already out there. Move to (a) in v2 for precision.

## 5. The remediation generator (new AI task `remediate`)

A new entry in `TASKS` and a `buildBody` branch in `ai.js`, mirroring `flashcards`:

- **Input payload:** `{ source, misses: [{question, yourAnswer, correctAnswer, explanation, verdict}], count }`
- **System prompt (essence):** *"You are a tutor writing targeted remediation. For
  each concept the student got wrong, create flashcards that rebuild that specific
  misunderstanding — not the whole topic. Start a notch easier than the missed
  question and scaffold up. Every card must map to one of the misses. Return the
  standard flashcard JSON array."*
- **Output:** the **same JSON shape as the `flashcards` task** — so it reuses all
  existing parsing (`extractJson` / `repairLatexJson`), rendering, and the SRS
  pipeline. No new render path.
- Difficulty biased one level below where they failed.

## 6. Where items live + entering Daily Review

This is the one real wrinkle. Flashcards are an array on the note, and SRS schedules
are **keyed by array index** (`getSched`, `cardDue(sched, idx)`). Appending
remediation cards to that array would collide with index-keyed schedules.

**Proposal:** store remediation cards in a **dedicated per-note "weak spots" deck**
(a separate array, e.g. `note.remediation[]`) with their own schedule namespace,
keyed by a **stable card id** rather than index. Seed each with `{ due: now,
level: 0 }` so it appears in **Today** immediately. `loadReviewQueue()` merges them
into the existing queue. They sync for free via the existing `note.review` jsonb
channel.

## 7. UX

- A **"Fix these weak spots" button** on the weak-spots list (it already renders in
  both the dashboard and Today — the `weak-item` buttons). One tap → generates →
  "Added 5 cards to Today."
- In Today, remediation cards get a small badge (e.g. "🎯 weak spot") so the student
  knows why they're there.
- **On-demand, not automatic** — respects the shared AI daily cap.

## 8. Guardrails (critical)

- **Cost:** each remediation = one AI request against the daily cap. On-demand only;
  cap output to ~5–8 cards.
- **No infinite loop:** remediation cards are ordinary SRS cards — if missed again
  they just reschedule. Only *original-content* misses spawn new remediation, and
  only on explicit tap.
- **Dedupe:** don't regenerate for a weakness that already has unreviewed
  remediation cards.
- **Retirement:** mark a weakness resolved once its cards reach `SRS_MASTERED` (or
  the student later answers that concept's quiz question correctly); stop surfacing
  it in weak spots.

## 9. Storage / schema

Minimal: reuse `note.review` jsonb (cloud) + localStorage (local) — add a
`remediation` sub-object (cards + their schedule + a small weakness ledger with
`resolved` flags). **No Supabase schema migration needed** since `review` is already
a free-form jsonb column that syncs.

## 10. Phasing

- **MVP:** quiz misses → `remediate` task → flashcards → dedicated weak-spots deck
  seeded into Today; button on the weak-spots list; retirement at mastery. *Ships
  entirely on existing infra.*
- **v2:** add Test + Feynman as signals; per-item `concept` tagging at generation; a
  persistent weakness ledger.
- **v3:** class-level — anonymized aggregate "most-missed concepts" for the admin,
  and targeted class sets for students (needs RLS + anonymization care).

## 11. Risks & open questions

- **Concept-extraction quality** — the model may produce generic cards; mitigated by
  passing the *actual wrong answer*, not just the question.
- **Index-keyed SRS collision** — solved by the stable-id dedicated deck (§6); needs
  care.
- **Cost on a capped shared key** — on-demand + output cap.
- **Cold start** — nothing to remediate until a student has quiz history; fine.

## 12. Rough effort

**MVP: moderate** — one new AI task (~mirrors `flashcards`), one button + generation
flow, the stable-id SRS seeding, and retirement logic. No backend/schema change.
v2/v3 are larger.
