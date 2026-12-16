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
// COST NOTE: claude-opus-5-5 is a premium model (~$4 / $20 per million input /
// output tokens) — far costlier per request than Gemini's free flash tier, and it
// shares the same per-user daily cap (AI_DAILY_CAP). For a class on a shared key,
// switching this to "claude-haiku-5-5" (~$0.10 / $0.50) is a one-line change that
// cuts the bill ~40× and is still plenty for study notes / quizzes / flashcards.
export const CLAUDE_MODEL = "claude-opus-5-5";
