// supabase.js
// ─────────────────────────────────────────────────────────────────────────────
// Recall — Supabase client + data-access layer.
//
// 1. Create a free project at https://supabase.com
// 2. Run supabase/schema.sql in the SQL editor.
// 3. Paste your project URL and the *anon* public key below.
//    (The anon key is safe to ship in the browser — Row-Level Security in the
//     schema is what actually protects each user's data.)
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://sagdkgpoxkdwhxrzyxsh.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_H2V0fITxvBeSl6jgu_3KlQ_amYKOgKw"; // publishable (anon) key — safe to ship

export const isConfigured =
  !SUPABASE_URL.includes("YOUR_") && !SUPABASE_ANON_KEY.includes("YOUR_");

export const supabase = isConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// ── Auth ─────────────────────────────────────────────────────────────────────
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  await supabase.auth.signOut();
}

// Send a password-reset email. The link returns the user to the app with a
// temporary recovery session (handled via the PASSWORD_RECOVERY auth event).
// For privacy, Supabase succeeds whether or not the email exists.
export async function resetPassword(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + window.location.pathname,
  });
  if (error) throw error;
}

// Set a new password for the currently-authenticated (or recovery) session.
export async function updatePassword(newPassword) {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function getUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data?.user ?? null;
}

export function onAuthChange(cb) {
  if (!supabase) return;
  supabase.auth.onAuthStateChange((event, session) => cb(session?.user ?? null, event));
}

// The current session's access token (JWT), for authenticating to the AI proxy.
export async function getAccessToken() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token ?? null;
}

// ── Profiles / access control ────────────────────────────────────────────────
export async function getProfile() {
  const user = await getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email, role, created_at")
    .eq("id", user.id)
    .single();
  if (error) throw error;
  return data;
}

// Admin only (RLS enforces that non-admins get nothing / can't change roles).
export async function listUsers() {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email, role, created_at")
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function setUserRole(id, role) {
  const { error } = await supabase.from("profiles").update({ role }).eq("id", id);
  if (error) throw error;
}

// ── Notes ────────────────────────────────────────────────────────────────────
export async function listNotes() {
  const { data, error } = await supabase
    .from("notes")
    .select("id, title, source_type, updated_at")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function getNote(id) {
  const { data, error } = await supabase.from("notes").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}

export async function createNote(note) {
  const user = await getUser();
  const row = { ...note, user_id: user.id };
  const { data, error } = await supabase.from("notes").insert(row).select().single();
  if (error) throw error;
  return data;
}

export async function updateNote(id, patch) {
  const { data, error } = await supabase.from("notes").update(patch).eq("id", id).select().single();
  if (error) throw error;
  return data;
}

export async function deleteNote(id) {
  const { error } = await supabase.from("notes").delete().eq("id", id);
  if (error) throw error;
}

// ── Chat ─────────────────────────────────────────────────────────────────────
export async function listChat(noteId) {
  const { data, error } = await supabase
    .from("chat_messages")
    .select("role, content, created_at")
    .eq("note_id", noteId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data;
}

export async function addChat(noteId, role, content) {
  const user = await getUser();
  const { error } = await supabase
    .from("chat_messages")
    .insert({ note_id: noteId, user_id: user.id, role, content });
  if (error) throw error;
}

export async function clearChat(noteId) {
  const { error } = await supabase.from("chat_messages").delete().eq("note_id", noteId);
  if (error) throw error;
}

// ── Share links ──────────────────────────────────────────────────────────────
// Fetch a note by its share token (works for anyone, incl. logged-out viewers).
export async function getSharedNote(token) {
  const { data, error } = await supabase.rpc("get_shared_note", { token });
  if (error) throw error;
  return (Array.isArray(data) && data[0]) || null;
}

// ── Class deck library ───────────────────────────────────────────────────────
// Lightweight list (no card bodies) of every deck shared to the class.
export async function listSharedDecks() {
  const { data, error } = await supabase
    .from("shared_decks")
    .select("id, owner, owner_email, kind, title, subject, card_count, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return data;
}
// Full deck (with card bodies) — used when importing.
export async function getSharedDeck(id) {
  const { data, error } = await supabase.from("shared_decks").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}
export async function shareDeck({ title, subject, cards, source_note }) {
  const user = await getUser();
  const row = { owner: user.id, owner_email: user.email, kind: "deck",
    title: title || "Untitled", subject: subject || null, cards: cards || [], source_note: source_note || null };
  const { data, error } = await supabase.from("shared_decks").insert(row).select("id").single();
  if (error) throw error;
  return data;
}
export async function unshareDeck(id) {
  const { error } = await supabase.from("shared_decks").delete().eq("id", id);
  if (error) throw error;
}
