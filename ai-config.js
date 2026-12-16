// ai-config.js — Recall AI settings (Google Gemini, free tier)
// ─────────────────────────────────────────────────────────────────────────────
// Your Gemini key is NOT stored in the code. You paste it into the app itself
// (the first time you use an AI feature, or from the account menu), and it's
// saved privately in your browser — so it never goes into the repo or the
// deployed page, and can't be scraped by other visitors.
//
// Get a free key at: https://aistudio.google.com/apikey  (Create API key)
// ─────────────────────────────────────────────────────────────────────────────

// Primary model. The "…-latest" aliases (flash-latest / flash-lite-latest) are
// heavily rate-limited on the free tier right now — they frequently return 503
// "high demand" or stall for 20s+. The concrete "gemini-3.5-flash" version has
// far more free-tier headroom and responds reliably, so it's the primary.
// ai.js falls back through a chain (incl. the aliases) automatically if it's busy.
export const GEMINI_MODEL = "gemini-3.5-flash";

// ── Claude (optional 2nd provider, server-proxy only) ─────────────────────────
// When a classmate picks "Claude" in the account menu, AI calls route through the
// same /api/gemini proxy (which multiplexes providers) using a SHARED Anthropic
// key held server-side — no personal Claude key ever touches the browser. To turn
// it on, set ANTHROPIC_API_KEY in the Vercel project; until then, picking Claude
// returns a friendly "not configured yet" message and Gemini keeps working.
//
// COST NOTE: this is the cost-safe default for a class on a shared key.
// claude-haiku-5-5 (~$0.10 / $0.50 per million input / output tokens) is the
// cheapest Claude model and still plenty for study notes / quizzes / flashcards,
// yet it shares the same per-user daily cap (AI_DAILY_CAP) and — unlike Gemini's
// free flash tier — still costs real money per request. For noticeably stronger
// reasoning (at ~20× / ~40× the price) switch to "claude-sonnet-5-5" or
// "claude-opus-5-5"; it's a one-line change and nothing else needs to move.
export const CLAUDE_MODEL = "claude-haiku-5-5";
