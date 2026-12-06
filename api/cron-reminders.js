// api/cron-reminders.js — daily "cards due for review" Web Push.
// Triggered by the Vercel cron in vercel.json. Reads each user's synced review
// schedule (notes.review.sched), counts cards due now, and pushes a reminder to
// users who have any. Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT, CRON_SECRET.

const webpush = require("web-push");

module.exports = async function handler(req, res) {
  // Only the Vercel cron (which sends Authorization: Bearer <CRON_SECRET>) may run this.
  const CRON_SECRET = process.env.CRON_SECRET;
  if (CRON_SECRET) {
    const auth = req.headers.authorization || "";
    if (auth !== "Bearer " + CRON_SECRET) return res.status(401).json({ error: "unauthorized" });
  }

  const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const PUB = process.env.VAPID_PUBLIC_KEY, PRIV = process.env.VAPID_PRIVATE_KEY;
  const SUBJECT = process.env.VAPID_SUBJECT || "mailto:admin@example.com";
  if (!SUPABASE_URL || !SERVICE || !PUB || !PRIV) return res.status(500).json({ error: "not configured" });
  webpush.setVapidDetails(SUBJECT, PUB, PRIV);
  const svc = { apikey: SERVICE, authorization: "Bearer " + SERVICE };

  // 1) Count cards due now per user, from the synced review schedule.
  const now = Date.now();
  const due = {}; // user_id -> count
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/notes?select=user_id,review`, { headers: svc });
    const notes = await r.json();
    for (const n of notes || []) {
      const sched = n.review && n.review.sched;
      if (!sched || typeof sched !== "object") continue;
      let c = 0;
      for (const k in sched) { const s = sched[k]; if (s && s.due && s.due <= now) c++; }
      if (c) due[n.user_id] = (due[n.user_id] || 0) + c;
    }
  } catch (e) { return res.status(502).json({ error: "notes fetch failed" }); }

  const userIds = Object.keys(due);
  if (!userIds.length) return res.status(200).json({ sent: 0, users: 0 });

  // 2) Fetch push subscriptions for those users.
  let subs = [];
  try {
    const inList = userIds.join(",");
    const r = await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?select=user_id,endpoint,p256dh,auth&user_id=in.(${inList})`, { headers: svc });
    subs = await r.json();
  } catch (e) { return res.status(502).json({ error: "subs fetch failed" }); }

  // 3) Send, collecting dead subscriptions to prune.
  let sent = 0;
  const dead = [];
  for (const s of subs || []) {
    const n = due[s.user_id];
    if (!n) continue;
    const payload = JSON.stringify({
      title: "Recall",
      body: `You have ${n} card${n === 1 ? "" : "s"} due for review 📅`,
      url: "./?review=1",
    });
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      sent++;
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) dead.push(s.endpoint);
    }
  }

  // 4) Prune expired subscriptions.
  for (const endpoint of dead) {
    try { await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE", headers: svc }); } catch (e) {}
  }

  return res.status(200).json({ sent, users: userIds.length, pruned: dead.length });
};
