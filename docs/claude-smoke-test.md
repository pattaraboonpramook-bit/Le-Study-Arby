# Claude provider — smoke test

Run this right after `ANTHROPIC_API_KEY` is set in Vercel (Production) and the
project has redeployed. It verifies the Claude AI-provider path end to end. Each
step notes what it proves, so a failure points straight at the cause.

## Prerequisites

- `ANTHROPIC_API_KEY` set in Vercel (Production) and a fresh deploy finished.
- Signed in as an **approved member** in **cloud mode** (the toggle only shows there).
- Open **DevTools → Network** and keep it open — watch the `POST /api/gemini` calls.

## Checks

**1. Toggle appears & switches.** Account menu → "🤖 AI model" → pick **Claude**. You get the "AI model: Claude ✓" toast.
→ Proves the UI wiring + `setAiProvider`.

**2. Basic text (the big one).** Make a new note from pasted text (any subject).
- Pass: notes come back normally.
- In Network, the `/api/gemini` request body contains `"provider":"claude"` and returns **200**.
→ Proves token auth, the daily-cap claim, the Gemini→Claude body conversion (system + messages + max_tokens), the `2023-06-01` header, and `content[].text` parsing. A **400** here means a request-shape problem — capture the response body.

**3. JSON task.** On that note, generate **flashcards**, then a **quiz**.
→ Proves the "JSON only" prompt reinforcement + `extractJson`/`repairLatexJson` on Claude's output (different escaping than Gemini). Failure looks like "The model didn't return valid data."

**4. Math survives.** Generate a quiz **on a maths note** (fractions, a square root, ideally a matrix).
→ Proves LaTeX makes it through Claude → JSON → `mathify` render. Look for clean rendering, not raw `\frac` or garbled glyphs.

**5. Image input.** Use the **photo/scan** flow (snap or upload a textbook page) to make notes.
→ Proves `partToClaude` image blocks + media type. Claude only accepts JPEG/PNG/GIF/WebP — if a photo 400s, that's the cause.

**6. Test marking with a photo.** In **Test mode**, answer a written question by **attaching a photo** of handwriting, then submit.
→ Proves the interleaved text+image grading path and the generous-marking JSON.

**7. Video/audio fallback.** Still on **Claude**, make a lesson from a **YouTube link**.
- Pass: it still works (it should transparently use Gemini — Claude can't watch video).
→ Proves `effectiveProvider` downgrades video/audio to Gemini.

**8. Cost & model sanity.** After a handful of requests, open the **Anthropic Console → Usage**.
- Pass: usage is billed against **`claude-haiku-5-5`** (not Opus), amounts are tiny.
→ Confirms the default model and that nothing's quietly running Opus.

**9. Switch back.** Account menu → set **AI model: Gemini**, make one note.
→ Proves the toggle fully reverts and Gemini is unaffected.

## If something fails

- **400 on step 2** → request shape. Keep the response body from the Network tab.
- **"not set up yet" message** → the key isn't live / the project hasn't redeployed yet.
- **Invalid-data error on step 3/4** → JSON/LaTeX parsing; keep one bad response to tune the repair in `ai.js` (`repairLatexJson` / `extractJson`).
