-- ═════════════════════════════════════════════════════════════════════════════
-- Recall — Supabase schema WITH access control (auth + roles + admin approval)
-- Run this in the Supabase SQL editor (Dashboard → SQL → New query → Run).
-- Safe to re-run. Security is enforced by Row-Level Security (RLS) on the SERVER,
-- so it cannot be bypassed by editing the browser code.
-- ═════════════════════════════════════════════════════════════════════════════

-- ── PROFILES (one row per user; holds their role) ────────────────────────────
-- role: 'pending'  = signed up, NOT yet allowed to use the app
--       'member'   = approved, can use the app
--       'admin'    = can use the app AND manage other users
--       'blocked'  = access revoked
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  role       text not null default 'pending'
             check (role in ('pending', 'member', 'admin', 'blocked')),
  created_at timestamptz not null default now()
);

-- SECURITY DEFINER helpers (run with owner privileges so they can read profiles
-- without tripping RLS recursion). These are the heart of the access control.
create or replace function public.is_approved()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles
                 where id = auth.uid() and role in ('member', 'admin'));
$$;

create or replace function public.is_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles
                 where id = auth.uid() and role = 'admin');
$$;

-- Auto-create a profile (role 'pending') whenever someone signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, 'pending')
  on conflict (id) do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for anyone who signed up before this was installed.
insert into public.profiles (id, email, role)
  select id, email, 'pending' from auth.users on conflict (id) do nothing;

alter table public.profiles enable row level security;

-- A user can read their OWN profile (to learn their role); admins read everyone.
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select using (id = auth.uid() or public.is_admin());

-- Only admins can change roles (approve / block / promote). Nobody can self-promote.
drop policy if exists "profiles_update_admin" on public.profiles;
create policy "profiles_update_admin" on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

-- ── NOTES (gated: only approved users, and only their own) ────────────────────
create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  title       text not null default 'Untitled note',
  source_type text not null default 'paste',
  source_ref  text,
  transcript  text default '',
  notes_md    text default '',
  flashcards  jsonb not null default '[]'::jsonb,
  quiz        jsonb not null default '[]'::jsonb,
  review      jsonb not null default '{}'::jsonb,  -- spaced-repetition data (mastery + schedule), synced across devices
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists notes_user_updated_idx on public.notes (user_id, updated_at desc);
-- Migrations for databases created before these columns existed (idempotent):
alter table public.notes add column if not exists review   jsonb not null default '{}'::jsonb;
alter table public.notes add column if not exists share_id  uuid;  -- null = private; set = read-only shareable
create index if not exists notes_share_idx on public.notes (share_id);

create table if not exists public.chat_messages (
  id         uuid primary key default gen_random_uuid(),
  note_id    uuid not null references public.notes(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('user', 'assistant')),
  content    text not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_note_idx on public.chat_messages (note_id, created_at asc);

-- Bump updated_at on edits — but NOT when only the spaced-repetition `review`
-- data changed, so reviewing flashcards doesn't reorder the library or churn
-- the search cache.
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $fn$
begin
  if new.review is distinct from old.review
     and new.title       is not distinct from old.title
     and new.notes_md    is not distinct from old.notes_md
     and new.transcript  is not distinct from old.transcript
     and new.flashcards  is not distinct from old.flashcards
     and new.quiz        is not distinct from old.quiz
     and new.source_type is not distinct from old.source_type
     and new.source_ref  is not distinct from old.source_ref then
    new.updated_at = old.updated_at; -- review-only change: leave the timestamp alone
    return new;
  end if;
  new.updated_at = now();
  return new;
end;
$fn$;
drop trigger if exists notes_touch_updated_at on public.notes;
create trigger notes_touch_updated_at before update on public.notes
  for each row execute function public.touch_updated_at();

alter table public.notes         enable row level security;
alter table public.chat_messages enable row level security;

-- Every notes/chat operation requires: it's your own row AND you're approved.
drop policy if exists "notes_select" on public.notes;
create policy "notes_select" on public.notes
  for select using (auth.uid() = user_id and public.is_approved());
drop policy if exists "notes_insert" on public.notes;
create policy "notes_insert" on public.notes
  for insert with check (auth.uid() = user_id and public.is_approved());
drop policy if exists "notes_update" on public.notes;
create policy "notes_update" on public.notes
  for update using (auth.uid() = user_id and public.is_approved())
  with check (auth.uid() = user_id and public.is_approved());
drop policy if exists "notes_delete" on public.notes;
create policy "notes_delete" on public.notes
  for delete using (auth.uid() = user_id and public.is_approved());

drop policy if exists "chat_select" on public.chat_messages;
create policy "chat_select" on public.chat_messages
  for select using (auth.uid() = user_id and public.is_approved());
drop policy if exists "chat_insert" on public.chat_messages;
create policy "chat_insert" on public.chat_messages
  for insert with check (auth.uid() = user_id and public.is_approved());
drop policy if exists "chat_delete" on public.chat_messages;
create policy "chat_delete" on public.chat_messages
  for delete using (auth.uid() = user_id and public.is_approved());

-- ── SHARE LINKS (read-only, token-gated) ─────────────────────────────────────
-- A note's owner sets share_id to a random UUID to share it. Reading a shared
-- note goes ONLY through this SECURITY DEFINER function: you must supply the
-- exact token, so shared notes can't be listed or enumerated (an open RLS SELECT
-- policy would let anyone dump every shared note). Returns safe fields only — no
-- user_id, email, or source_ref.
create or replace function public.get_shared_note(token uuid)
returns table (
  id uuid, title text, source_type text, notes_md text, transcript text,
  flashcards jsonb, quiz jsonb, created_at timestamptz, updated_at timestamptz
) language sql security definer stable set search_path = public as $fn$
  select id, title, source_type, notes_md, transcript, flashcards, quiz, created_at, updated_at
  from public.notes
  where token is not null and share_id = token
  limit 1;
$fn$;
revoke all on function public.get_shared_note(uuid) from public;
grant execute on function public.get_shared_note(uuid) to anon, authenticated;

-- ── CLASS DECK LIBRARY (shared flashcard decks the class can import) ──────────
-- Approved members share a flashcard deck to a class-wide library and import
-- copies of each other's decks. Designed to extend to whole notes later (kind,
-- notes_md, quiz columns are already here). Every approved member can READ all
-- rows (the library); you INSERT/DELETE only your own; admins can delete any
-- (moderation). Importing is a normal note insert on the member's own side.
create table if not exists public.shared_decks (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null references auth.users(id) on delete cascade,
  owner_email text,
  kind        text not null default 'deck' check (kind in ('deck', 'note')),
  title       text not null default 'Untitled',
  subject     text,
  cards       jsonb not null default '[]'::jsonb,
  card_count  int generated always as (jsonb_array_length(cards)) stored,
  notes_md    text,            -- reserved for future whole-note shares
  quiz        jsonb,           -- reserved for future whole-note shares
  source_note uuid,
  created_at  timestamptz not null default now()
);
create index if not exists shared_decks_created_idx on public.shared_decks (created_at desc);
-- Idempotent columns for installs created before these existed:
alter table public.shared_decks add column if not exists kind text not null default 'deck' check (kind in ('deck','note'));
alter table public.shared_decks add column if not exists card_count int generated always as (jsonb_array_length(cards)) stored;
alter table public.shared_decks add column if not exists notes_md text;
alter table public.shared_decks add column if not exists quiz jsonb;

alter table public.shared_decks enable row level security;

drop policy if exists "shared_decks_select" on public.shared_decks;
create policy "shared_decks_select" on public.shared_decks
  for select using (public.is_approved());
drop policy if exists "shared_decks_insert" on public.shared_decks;
create policy "shared_decks_insert" on public.shared_decks
  for insert with check (auth.uid() = owner and public.is_approved());
drop policy if exists "shared_decks_delete" on public.shared_decks;
create policy "shared_decks_delete" on public.shared_decks
  for delete using ((auth.uid() = owner or public.is_admin()) and public.is_approved());

-- ── SHARED-AI DAILY USAGE (powers the /api/gemini proxy's per-user cap) ───────
-- One row per user per day; the proxy increments it and rejects once the cap is
-- hit. Only the server (service_role) touches this — RLS is on with NO policies,
-- so no client can read or write it.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null default current_date,
  count   int  not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;

-- Atomically: verify the user is approved, check the daily cap, and claim one
-- request. SECURITY DEFINER so it can read profiles / write ai_usage past RLS.
-- The server calls it (service_role) with the validated user id. Raises
-- 'not approved' or 'daily limit reached'; otherwise returns the new count.
create or replace function public.claim_ai_request(p_uid uuid, p_cap int)
returns int language plpgsql security definer set search_path = public as $fn$
declare cur int;
begin
  if not exists (select 1 from public.profiles where id = p_uid and role in ('member','admin')) then
    raise exception 'not approved';
  end if;
  select count into cur from public.ai_usage where user_id = p_uid and day = current_date;
  cur := coalesce(cur, 0);
  if cur >= p_cap then
    raise exception 'daily limit reached';
  end if;
  insert into public.ai_usage (user_id, day, count) values (p_uid, current_date, 1)
    on conflict (user_id, day) do update set count = public.ai_usage.count + 1
    returning count into cur;
  return cur;
end;
$fn$;
revoke all on function public.claim_ai_request(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_ai_request(uuid, int) to service_role;

-- ── WEB PUSH SUBSCRIPTIONS (daily review reminders) ──────────────────────────
-- One row per device subscription. Only the server (service_role) reads/writes
-- it: the /api/push-subscribe function saves them, the /api/cron-reminders cron
-- sends to them. RLS on with NO policies, so clients can't read others'.
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;

-- ═════════════════════════════════════════════════════════════════════════════
-- ⚑ MAKE YOURSELF ADMIN (do this once):
--   1. Sign up in the app with YOUR email first.
--   2. Run the line below with that email, then reload the app.
--   Everyone else stays 'pending' until you approve them in the Admin panel.
--
--   update public.profiles set role = 'admin' where email = 'YOU@EXAMPLE.COM';
-- ═════════════════════════════════════════════════════════════════════════════
