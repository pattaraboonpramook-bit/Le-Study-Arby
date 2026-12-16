// api/gemini.js — shared-key AI proxy with a per-user daily cap.
// ─────────────────────────────────────────────────────────────────────────────
// Lets approved classmates use AI WITHOUT each needing their own key. The browser
// sends { provider, model, body } plus the signed-in user's Supabase access token
// ("provider" is "gemini" (default) or "claude"; "body" is already shaped for that
// provider by ai.js). This function: (1) verifies the token, (2) checks the user
// is an approved member and claims one request against their daily cap (atomic
// RPC), (3) forwards to the chosen provider with a server-held key and returns its
// response verbatim. The daily cap counts ALL providers together (one unit each).
//
// Deploy: this file lives in /api, so Vercel serves it automatically (CommonJS).
// Set these Environment Variables in the Vercel project (Settings → Environment
// Variables), then redeploy:
//   GEMINI_KEY                 — a Google Gemini API key (the shared key)
//   SUPABASE_URL               — e.g. https://xxxx.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY  — Supabase → Project Settings → API → service_role (SECRET; server-only)
//   AI_DAILY_CAP               — optional, default 40
//   ANTHROPIC_API_KEY          — optional; only needed if classmates pick "Claude" in the menu.
//                                Costs real money per request (Claude is a paid API with no free
//                                tier) and shares the same daily cap — keep AI_DAILY_CAP sensible.
// Also run supabase/schema.sql (it adds the ai_usage table + claim_ai_request).
// ─────────────────────────────────────────────────────────────────────────────

function err(res, status, code, message) {
  res.status(status).setHeader("content-type", "application/json");
  res.send(JSON.stringify({ error: { code, message } }));
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return err(res, 405, "METHOD", "POST only.");

  const GEMINI_KEY = process.env.GEMINI_KEY;
  const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const CAP = parseInt(process.env.AI_DAILY_CAP || "40", 10) || 40;
  if (!GEMINI_KEY || !SUPABASE_URL || !SERVICE) return err(res, 500, "CONFIG", "The AI proxy isn't configured yet.");

  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return err(res, 401, "NO_SESSION", "Sign in to use AI.");

  // 1) Validate the user's token → their id.
  let uid;
  try {
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE, authorization: "Bearer " + token } });
    if (!u.ok) return err(res, 401, "NO_SESSION", "Your session expired — sign in again.");
    const user = await u.json();
    uid = user && user.id;
  } catch (e) { return err(res, 502, "AUTH", "Couldn't verify your session."); }
  if (!uid) return err(res, 401, "NO_SESSION", "Sign in to use AI.");

  // 2) Check approval + claim one request against the daily cap (atomic).
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/claim_ai_request`, {
      method: "POST",
      headers: { apikey: SERVICE, authorization: "Bearer " + SERVICE, "content-type": "application/json" },
      body: JSON.stringify({ p_uid: uid, p_cap: CAP }),
    });
    if (!r.ok) {
      const txt = await r.text();
      if (/not approved/i.test(txt)) return err(res, 403, "NOT_APPROVED", "Your account isn't approved for AI yet — ask the class admin.");
      if (/daily limit/i.test(txt)) return err(res, 429, "DAILY_CAP", `You've reached today's AI limit (${CAP} requests). It resets tomorrow — or add your own free Gemini key in the menu for unlimited use.`);
      return err(res, 500, "USAGE", "Couldn't check your AI usage.");
    }
  } catch (e) { return err(res, 502, "USAGE", "Couldn't check your AI usage."); }

  // 3) Forward to the chosen provider with the shared key; pass its response back.
  const payload = req.body || {};
  const provider = payload.provider === "claude" ? "claude" : "gemini";
  const model = payload.model, body = payload.body;
  if (!model || !body) return err(res, 400, "BAD_REQUEST", "Bad request.");

  if (provider === "claude") {
    const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
    if (!ANTHROPIC_KEY) return err(res, 500, "CONFIG", "The Claude option isn't set up yet — ask the class admin, or pick Gemini in the menu.");
    try {
      const a = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ANTHROPIC_KEY,
          "anthropic-version": "2023-06-01",
        },
        // The model lives inside the body for Anthropic's Messages API.
        body: JSON.stringify(Object.assign({}, body, { model })),
      });
      const text = await a.text();
      res.status(a.status).setHeader("content-type", "application/json");
      return res.send(text);
    } catch (e) { return err(res, 502, "UPSTREAM", "Couldn't reach Claude."); }
  }

  try {
    const g = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
    );
    const text = await g.text();
    res.status(g.status).setHeader("content-type", "application/json");
    return res.send(text);
  } catch (e) { return err(res, 502, "UPSTREAM", "Couldn't reach Gemini."); }
};
