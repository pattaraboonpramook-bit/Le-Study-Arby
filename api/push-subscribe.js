// api/push-subscribe.js — save or remove a browser's Web Push subscription.
// POST body: { action: "subscribe" | "unsubscribe", subscription: {endpoint, keys:{p256dh, auth}} }
// Auth: the signed-in user's Supabase access token (Authorization: Bearer <token>).
// Reuses SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (from the AI proxy setup).

function err(res, status, message) {
  res.status(status).setHeader("content-type", "application/json");
  res.send(JSON.stringify({ error: { message } }));
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return err(res, 405, "POST only.");
  const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SERVICE) return err(res, 500, "Not configured.");

  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) return err(res, 401, "Sign in first.");

  // Validate the token → user id.
  let uid;
  try {
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE, authorization: "Bearer " + token } });
    if (!u.ok) return err(res, 401, "Session expired.");
    uid = (await u.json()).id;
  } catch (e) { return err(res, 502, "Couldn't verify your session."); }
  if (!uid) return err(res, 401, "Sign in first.");

  const b = req.body || {};
  const sub = b.subscription || {};
  const endpoint = sub.endpoint;
  const keys = sub.keys || {};
  if (!endpoint) return err(res, 400, "No subscription.");
  const svc = { apikey: SERVICE, authorization: "Bearer " + SERVICE, "content-type": "application/json" };

  try {
    if (b.action === "unsubscribe") {
      await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_id=eq.${uid}`,
        { method: "DELETE", headers: svc });
      return res.status(200).setHeader("content-type", "application/json").send(JSON.stringify({ ok: true }));
    }
    // subscribe (upsert on the unique endpoint)
    await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?on_conflict=endpoint`, {
      method: "POST",
      headers: { ...svc, Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ user_id: uid, endpoint, p256dh: keys.p256dh || "", auth: keys.auth || "" }),
    });
    return res.status(200).setHeader("content-type", "application/json").send(JSON.stringify({ ok: true }));
  } catch (e) { return err(res, 502, "Couldn't save your reminder subscription."); }
};
