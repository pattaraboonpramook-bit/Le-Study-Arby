// push-config.js — Web Push (daily review reminders) settings.
// ─────────────────────────────────────────────────────────────────────────────
// Reminders are OFF until you set this up. Steps:
//   1. Generate a VAPID key pair (one-time), e.g. with:  npx web-push generate-vapid-keys
//   2. Paste the PUBLIC key below (it's safe to ship in the browser).
//   3. In Vercel → Settings → Environment Variables, set the PRIVATE key and more:
//        VAPID_PUBLIC_KEY   = (same public key as below)
//        VAPID_PRIVATE_KEY  = (the private key — SECRET, server only)
//        VAPID_SUBJECT      = mailto:you@example.com   (a contact URL/email)
//        CRON_SECRET        = any random string (protects the reminder cron)
//      (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the AI proxy are reused.)
//   4. Run supabase/schema.sql (adds the push_subscriptions table).
//   5. Redeploy. The daily reminder cron is configured in vercel.json.
//
// While this is blank, the app simply hides the "Daily reminders" toggle — nothing
// else is affected.
// ─────────────────────────────────────────────────────────────────────────────
export const VAPID_PUBLIC_KEY = "";
