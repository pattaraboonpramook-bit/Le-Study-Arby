# Security — where Recall's secrets live

A map of every credential Recall uses, where it belongs, and how to rotate it.
**No secret values appear in this file, and none ever should.**

## The one rule

Never commit a secret to the repo. Server secrets live in **Vercel → Project
Settings → Environment Variables** only. The client bundle is public — treat
anything shipped to the browser as readable by anyone.

## Credential map

| Credential | Lives in | Sensitivity | Used by | Rotate via |
|---|---|---|---|---|
| **Personal Gemini key** | The user's **browser** (`localStorage: recall_gemini_key`) | Private to each user; never in repo/server | Direct Gemini calls in `ai.js` when a user adds their own key | User re-enters in the account menu |
| **Shared Gemini key** (`GEMINI_KEY`) | **Vercel env** | SECRET — server only | `api/gemini.js` proxy (zero-setup AI) | Google AI Studio → new key → update Vercel env → redeploy |
| **Anthropic key** (`ANTHROPIC_API_KEY`) | **Vercel env** | SECRET — server only | `api/gemini.js` proxy (Claude provider) | console.anthropic.com → new key → update Vercel env → redeploy |
| **Supabase `service_role` key** (`SUPABASE_SERVICE_ROLE_KEY`) | **Vercel env** | SECRET — server only; bypasses RLS | `api/gemini.js`, `api/push-subscribe.js`, `api/cron-reminders.js` | Supabase → Settings → API → roll `service_role` → update Vercel env → redeploy |
| **Supabase database password** | **Supabase dashboard only** | SECRET — direct Postgres access | Nothing in this app (app uses the keys above, not the DB password); only direct `psql` / CLI / ORM connections | Supabase → Settings → Database → Reset database password → update any direct-Postgres tool |
| **VAPID private key** (`VAPID_PRIVATE_KEY`) + **subject** (`VAPID_SUBJECT`) | **Vercel env** | SECRET — server only | `api/cron-reminders.js` (web-push) | `npx web-push generate-vapid-keys` → update Vercel env **and** the public key in `push-config.js` → redeploy |
| **Cron secret** (`CRON_SECRET`) | **Vercel env** | SECRET — server only | `api/cron-reminders.js` (authorises the cron) | Pick a new random string → update Vercel env → redeploy |
| **AI daily cap** (`AI_DAILY_CAP`) | **Vercel env** | Not secret — config | `api/gemini.js` | Just a number; change in Vercel env |

## Public by design (safe in the client / repo)

These are *meant* to be in the browser bundle and are not secrets:

- **Supabase project URL** (`SUPABASE_URL`) and **anon / publishable key** — in `supabase.js`. Data is protected by Supabase **Row-Level Security**, not by hiding this key. Keep RLS policies tight (see `supabase/schema.sql`).
- **VAPID public key** (`VAPID_PUBLIC_KEY`) — in `push-config.js`. The public half of the web-push keypair; safe to ship.

## If a secret leaks

1. **Rotate it immediately** using the "Rotate via" column above — rotation is the fix; deleting a chat or commit is not.
2. If it was ever committed, assume it's compromised even after you remove it (git history and forks keep it).
3. The `service_role` key is the highest-impact secret here — it bypasses RLS. Treat any exposure of it as urgent.
