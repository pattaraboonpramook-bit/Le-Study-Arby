// app.js — Recall single-page app
// ─────────────────────────────────────────────────────────────────────────────
import {
  backend, clearLocalData,
  signIn, signUp, signOut, getUser, onAuthChange, resetPassword, updatePassword,
  getProfile, listUsers, setUserRole,
  listNotes, getNote, createNote, updateNote, deleteNote,
  listChat, addChat, getSharedNote,
  listSharedDecks, getSharedDeck, shareDeck, unshareDeck,
  getAccessToken,
} from "./store.js";
import { generate, hasGeminiKey, getGeminiKey, setGeminiKey, setTokenProvider, getLang, setLang, getAiProvider, setAiProvider, onAiStatus, FIELDS } from "./ai.js";

// In cloud mode, approved members use a shared-key AI proxy (/api/gemini); the
// proxy needs the user's session token, so register it. Local mode uses a
// personal key only, so no provider is registered.
setTokenProvider(backend === "cloud" ? getAccessToken : null);
import { GOOGLE_CLIENT_ID, GOOGLE_API_KEY } from "./drive-config.js";
import { VAPID_PUBLIC_KEY } from "./push-config.js";
import { qIsMcq, qIsWritten, quizOutcome } from "./quiz-logic.js";

// ── Web Push — daily review reminders (opt-in, cloud only) ───────────────────
const pushConfigured = () => backend === "cloud" && typeof VAPID_PUBLIC_KEY === "string" && VAPID_PUBLIC_KEY.length > 20;
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
function urlB64ToUint8Array(base64) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function getPushSub() {
  if (!pushSupported()) return null;
  try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch { return null; }
}
async function isPushOn() { return !!(await getPushSub()); }
async function enablePush() {
  if (!pushConfigured()) { toast("Reminders aren't set up yet.", "error"); return; }
  if (!pushSupported()) { toast("Reminders need a modern browser. On iPhone, install the app to your Home Screen first (Share → Add to Home Screen).", "error"); return; }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Notifications are blocked — allow them for this site in your browser settings.", "error"); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(VAPID_PUBLIC_KEY) });
    const token = await getAccessToken();
    if (!token) { toast("Sign in first.", "error"); return; }
    const r = await fetch("/api/push-subscribe", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON() }),
    });
    if (!r.ok) throw new Error("Couldn't save your reminder subscription.");
    toast("Daily review reminders on 🔔", "success");
  } catch (err) { toast(err.message || "Couldn't turn on reminders.", "error"); }
}
async function disablePush() {
  try {
    const sub = await getPushSub();
    if (sub) {
      const token = await getAccessToken();
      try {
        await fetch("/api/push-subscribe", {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + (token || "") },
          body: JSON.stringify({ action: "unsubscribe", subscription: sub.toJSON() }),
        });
      } catch {}
      await sub.unsubscribe();
    }
    toast("Reminders off", "success");
  } catch { toast("Couldn't turn off reminders.", "error"); }
}

// Output languages: value is the name used in the AI prompt; label is the native name.
const LANGS = [
  { v: "auto", n: "🌐 Auto (match source)" },
  { v: "English", n: "English" }, { v: "French", n: "Français" }, { v: "Spanish", n: "Español" },
  { v: "German", n: "Deutsch" }, { v: "Italian", n: "Italiano" }, { v: "Portuguese", n: "Português" },
  { v: "Dutch", n: "Nederlands" }, { v: "Thai", n: "ไทย" }, { v: "Chinese", n: "中文" },
  { v: "Japanese", n: "日本語" }, { v: "Korean", n: "한국어" }, { v: "Arabic", n: "العربية" },
  { v: "Hindi", n: "हिन्दी" }, { v: "Indonesian", n: "Bahasa Indonesia" }, { v: "Vietnamese", n: "Tiếng Việt" },
  { v: "Russian", n: "Русский" },
];
import { levelInfo, addXP, ACHIEVEMENTS, getEarned, earnedCount, unlock } from "./gamify.js";
import { fmtDate, fmtSize, titleFromMarkdown, safeName, sourceLabel, downloadText, downloadJSON } from "./utils.js";

const app = document.getElementById("app");

// Ambient animated gradient orbs behind the app (energy, tasteful, motion-safe).
if (!document.querySelector(".bg-orbs")) {
  const orbs = document.createElement("div");
  orbs.className = "bg-orbs";
  orbs.setAttribute("aria-hidden", "true");
  orbs.innerHTML = "<span></span><span></span>";
  document.body.appendChild(orbs);
}

// ── State ────────────────────────────────────────────────────────────────────
const state = {
  user: null,
  role: null,               // pending | member | admin | blocked (cloud mode)
  view: "library",          // library | capture | note | admin | ask
  notes: null,              // null = not loaded yet
  adminUsers: null,         // loaded for the admin panel
  search: "",
  streak: 1,
  streakGained: false,
  current: null,            // full note object
  noteTab: "notes",         // notes | flashcards | quiz | chat
  captureMode: "record",    // record | paste | youtube | image | file | link
  transcript: "",           // captured raw text
  sourceType: "record",
  sourceRef: null,
  ytTitle: "",
  ytManual: "",             // YouTube transcript (fetched or pasted)
  ytStatus: "",
  linkUrl: "",              // URL for the Web-link capture mode
  images: [],               // picked photos for the Photo capture mode
  files: [],                // picked files (PDF/text) for the Files capture mode
  audio: null,              // picked audio recording for the Audio capture mode
  fc: { order: [], i: 0, flipped: false },
  quiz: { answers: {} },
  chat: null,               // loaded lazily
  quizChat: [],             // in-memory quiz-tutor chat for the open note
  feynman: null,            // teach-back result
  feynmanText: "",          // teach-back explanation draft
  podcastScript: null,      // [{speaker,text}] audio-overview script
  advanced: null,           // {deepDive, mainPoints[]}
  authMode: "signin",
  recovery: false,          // true while setting a new password via a reset link
  selectMode: false,        // library multi-select (for combining notes)
  selected: new Set(),      // ids picked while in select mode
  subjectFilter: "",        // library filter: "" = all, "__none__" = unlabelled, else a subject
  notesEditing: false,      // notes tab: hand-edit mode
};

let dictation = null;       // speech-to-text for teach-back (separate from capture)
let ttsState = { playing: false, paused: false, rate: 1, volume: 1, curTurn: 0 }; // podcast playback

let recognition = null;
let recording = false;
let installEvent = null;
// In-flight guards so a second submit can't fire while a reply is still loading
// (double requests waste the free-tier quota and leave an orphaned spinner).
let chatBusy = false, quizChatBusy = false, askBusy = false;

// ── Tiny utilities ───────────────────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function toast(msg, type = "") {
  const host = document.getElementById("toast-host");
  const t = document.createElement("div");
  t.className = `toast ${type}`;
  t.textContent = msg;
  host.appendChild(t);
  setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .3s"; }, 2600);
  setTimeout(() => t.remove(), 3000);
}

const BUSY_PHRASES = [
  "Skimming the boring parts…",
  "Highlighting what matters…",
  "Making it make sense…",
  "Connecting the dots…",
  "Doing the reading so you don't have to…",
  "Untangling the jargon…",
  "Thinking really hard 🤔…",
  "Turning chaos into notes…",
];
let busyTimer = null;
let busyNote = ""; // sticky status (e.g. "retrying…") that overrides the fun phrases
function busy(on, label = "Working…") {
  let o = document.getElementById("overlay");
  if (on) {
    busyNote = "";
    if (!o) {
      o = document.createElement("div");
      o.id = "overlay";
      o.className = "overlay";
      document.body.appendChild(o);
    }
    o.innerHTML = `<div class="spinner"></div><p id="busy-label">${escapeHtml(label)}</p>`;
    clearInterval(busyTimer);
    busyTimer = setInterval(() => {
      const p = $("#busy-label");
      if (p) p.textContent = busyNote || BUSY_PHRASES[Math.floor(Math.random() * BUSY_PHRASES.length)];
    }, 2200);
  } else if (o) {
    clearInterval(busyTimer); busyTimer = null;
    busyNote = "";
    o.remove();
  }
}
// Pin a steady status line in the loading overlay (overrides the fun phrases).
function busyNoteSet(msg) {
  busyNote = msg || "";
  const p = $("#busy-label");
  if (p && msg) p.textContent = msg;
}
// When the AI layer is retrying through an overload, say so instead of looking frozen.
onAiStatus(busyNoteSet);

const PRAISE = ["Notes ready ✨", "Boom — done 💥", "Served fresh 🍽️", "Go ace it 💪", "Nailed it 🎯"];
const praise = () => PRAISE[Math.floor(Math.random() * PRAISE.length)];

// Lightweight confetti burst for wins (no deps). Respects reduced-motion.
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas");
  c.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2000";
  c.width = innerWidth; c.height = innerHeight;
  document.body.appendChild(c);
  const ctx = c.getContext("2d");
  // Warm Editorial confetti: ocean ink + teal with amber, terracotta & gold.
  const colors = ["#1f4fb0", "#0e7c8c", "#d98236", "#d2662f", "#c2923b", "#2f8f66"];
  const parts = Array.from({ length: 110 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 160, y: innerHeight * 0.32,
    vx: (Math.random() - 0.5) * 11, vy: Math.random() * -9 - 4,
    s: Math.random() * 7 + 4, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.35,
    col: colors[Math.floor(Math.random() * colors.length)], life: 1,
  }));
  let t0 = performance.now();
  (function frame(t) {
    const dt = Math.min(32, t - t0) / 16; t0 = t;
    ctx.clearRect(0, 0, c.width, c.height);
    let alive = false;
    for (const p of parts) {
      p.vy += 0.35 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; p.life -= 0.008 * dt;
      if (p.life > 0 && p.y < c.height + 20) {
        alive = true;
        ctx.save(); ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.fillStyle = p.col; ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.6);
        ctx.restore();
      }
    }
    if (alive) requestAnimationFrame(frame); else c.remove();
  })(t0);
}

// Study streak: counts consecutive days you open Recall. Returns { streak, gained }.
function updateStreak() {
  try {
    const today = new Date().toDateString();
    const last = localStorage.getItem("recall_streak_date");
    let streak = +(localStorage.getItem("recall_streak") || 0);
    let gained = false;
    if (last !== today) {
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      streak = last === yesterday ? streak + 1 : 1;
      localStorage.setItem("recall_streak", String(streak));
      localStorage.setItem("recall_streak_date", today);
      gained = true;
    }
    return { streak: streak || 1, gained };
  } catch { return { streak: 1, gained: false }; }
}

// ── Gamification (XP / levels / achievements) ────────────────────────────────
function award(amount, achievements = []) {
  const res = addXP(amount);
  if (res.leveledUp) {
    confetti();
    toast(`⭐ Level up! You hit Level ${res.to}`, "success");
    if (res.to >= 5) celebrate("level-5");
  }
  for (const id of achievements) celebrate(id);
  updateXpChip();
}
function celebrate(id) {
  const a = unlock(id);
  if (a) { confetti(); toast(`🏅 Achievement unlocked — ${a.name}!`, "success"); updateXpChip(); }
}
function updateXpChip() {
  const chip = $("#xp-chip"); if (!chip) return;
  const info = levelInfo();
  const lvl = chip.querySelector(".xp-lvl"); if (lvl) lvl.textContent = "Lv " + info.level;
  const ring = chip.querySelector(".xp-ring"); if (ring) ring.style.setProperty("--pct", info.pct);
}
// Track which study tools were used on a note; all five unlocks "Polymath".
const POLY_TOOLS = ["advanced", "flashcards", "quiz", "teach", "podcast"];
function markTool(tool) {
  const id = state.current && state.current.id; if (!id) return;
  const key = "recall_tools_" + id;
  let set = {}; try { set = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
  set[tool] = 1; try { localStorage.setItem(key, JSON.stringify(set)); } catch {}
  if (POLY_TOOLS.every((t) => set[t])) celebrate("polymath");
}
// Roll up on-device study data (flashcard mastery, due load, quiz & test scores)
// into dashboard numbers. Everything here reads localStorage — no network.
function computeProgress() {
  const notes = state.notes || [];
  const now = Date.now();
  let totalCards = 0, mastered = 0, learning = 0, due = 0;
  let quizAttempts = 0, quizPctSum = 0, testsTaken = 0, testMark = 0, testMax = 0;
  for (const m of notes) {
    const id = m.id;
    const cnt = getFcCount(id);
    if (cnt != null && cnt > 0) totalCards += cnt;
    const srs = getSRS(id);
    for (const k in srs) { const lvl = srs[k] || 0; if (lvl >= SRS_MASTERED) mastered++; else if (lvl > 0) learning++; }
    due += dueInNote(id, now);
    for (const a of getQuizHist(id)) { if (a && a.total) { quizAttempts++; quizPctSum += a.score / a.total; } }
    const t = getTestLS(id);
    if (t && t.result && typeof t.result.max === "number" && t.result.max > 0) { testsTaken++; testMark += t.result.awarded || 0; testMax += t.result.max; }
  }
  return {
    totalCards, mastered, learning, due,
    quizAttempts, avgQuiz: quizAttempts ? Math.round((quizPctSum / quizAttempts) * 100) : null,
    testsTaken, avgTest: testMax ? Math.round((testMark / testMax) * 100) : null,
  };
}
function progressSectionHTML() {
  const p = computeProgress();
  const weak = weakQuizNotes();
  const tile = (ic, val, lbl) => `<div class="pstat"><div class="pstat-ic">${ic}</div><div class="pstat-val">${val}</div><div class="pstat-lbl">${lbl}</div></div>`;
  const tiles =
    tile("🎴", p.totalCards, "cards") +
    tile("✅", p.mastered, "mastered") +
    tile("📅", p.due, "due now") +
    tile("❓", p.avgQuiz == null ? "—" : p.avgQuiz + "%", "avg quiz") +
    tile("📝", p.testsTaken, p.testsTaken === 1 ? "test done" : "tests done") +
    tile("🔥", state.streak, state.streak === 1 ? "day streak" : "day streak");
  const total = p.totalCards || 0;
  const neu = Math.max(0, total - p.mastered - p.learning);
  const seg = (n, cls) => (n > 0 ? `<span class="pseg ${cls}" style="flex:${n}"></span>` : "");
  const bar = total
    ? `<div class="pmwrap"><div class="pmbar">${seg(p.mastered, "m")}${seg(p.learning, "l")}${seg(neu, "n")}</div>
        <div class="pmlegend"><span><i class="m"></i>${p.mastered} mastered</span><span><i class="l"></i>${p.learning} learning</span><span><i class="n"></i>${neu} new</span></div></div>`
    : "";
  const weakHTML = weak.length
    ? `<h3 class="stats-h" style="margin-top:22px">Worth another look</h3>
       <div class="weak-list">${weak.slice(0, 6).map((w) => `<button class="weak-item" data-note="${w.id}"><span class="weak-title">${escapeHtml(w.title)}</span><span class="weak-score">${w.pct}%</span></button>`).join("")}</div>`
    : "";
  return `<h3 class="stats-h" style="margin-top:4px">Your progress</h3>
    <div class="pstats">${tiles}</div>${bar}${weakHTML}`;
}

function openStats() {
  const info = levelInfo();
  const earned = getEarned();
  const notes = state.notes ? state.notes.length : "—";
  const grid = ACHIEVEMENTS.map((a) => {
    const got = !!earned[a.id];
    return `<div class="ach ${got ? "got" : "locked"}"><div class="ach-ic">${got ? a.icon : "🔒"}</div><div><div class="ach-name">${a.name}</div><div class="ach-desc">${a.desc}</div></div></div>`;
  }).join("");
  const o = document.createElement("div");
  o.className = "stats-overlay"; o.id = "stats-overlay";
  o.innerHTML = `<div class="stats-card">
    <button class="stats-close" id="stats-close" aria-label="Close">✕</button>
    <div class="stats-hero">
      <div class="big-ring" style="--pct:${info.pct}"><div class="big-ring-in"><span class="big-lvl">${info.level}</span><small>LEVEL</small></div></div>
      <div class="stats-meta">
        <div class="stats-name">Level ${info.level}</div>
        <div class="stats-xp">${info.into} / ${info.need} XP to Level ${info.level + 1}</div>
        <div class="stats-chips"><span class="spill">🔥 ${state.streak}-day streak</span><span class="spill">📚 ${notes} notes</span><span class="spill">🏅 ${earnedCount()}/${ACHIEVEMENTS.length}</span></div>
      </div>
    </div>
    ${progressSectionHTML()}
    <h3 class="stats-h">Achievements</h3>
    <div class="ach-grid">${grid}</div>
  </div>`;
  document.body.appendChild(o);
  o.addEventListener("click", (e) => { if (e.target === o) o.remove(); });
  $("#stats-close").onclick = () => o.remove();
  $$("#stats-overlay .weak-item").forEach((b) => (b.onclick = () => { o.remove(); openNote(b.dataset.note); }));
}

// Ask for the Gemini key (saved in this browser only). Returns true if we have one.
// Friendly, guided key setup (replaces a bare prompt()). Resolves true once a
// key is saved. Walks the student through getting their own free key.
function keyWizard(prefill = "") {
  return new Promise((resolve) => {
    const o = document.createElement("div");
    o.className = "stats-overlay";
    o.innerHTML = `<div class="stats-card key-wizard" style="max-width:480px">
      <button class="stats-close" id="kw-close" aria-label="Close">✕</button>
      <h3 class="stats-h" style="margin-bottom:6px">Turn on AI ✨</h3>
      <p style="color:var(--text-2);font-size:.92rem;margin-bottom:16px">Recall runs on Google's <strong>free</strong> Gemini AI. It takes about a minute to connect your own free key — then notes, flashcards, quizzes and the rest all work on this device.</p>
      <ol class="kw-steps">
        <li><a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Open Google AI Studio ↗</a> &nbsp;(sign in with any Google account)</li>
        <li>Click <strong>Create API key</strong> and copy it</li>
        <li>Paste it below and save</li>
      </ol>
      <input class="input" id="kw-input" placeholder="Paste your key here (starts with AI…)" autocomplete="off" spellcheck="false" value="${escapeHtml(prefill)}" />
      <div id="kw-err" class="kw-err"></div>
      <div class="kw-actions">
        ${prefill ? `<button class="btn btn-ghost" id="kw-remove">Remove key</button>` : ""}
        <button class="btn btn-primary" id="kw-save">Save &amp; turn on AI</button>
      </div>
      <p class="kw-foot">🔒 Your key is stored only in this browser — never uploaded or shared. The free tier has a daily limit that resets each day.</p>
    </div>`;
    document.body.appendChild(o);
    const input = $("#kw-input");
    const err = $("#kw-err");
    const done = (ok) => { o.remove(); resolve(ok); };
    $("#kw-close").onclick = () => done(hasGeminiKey());
    o.addEventListener("click", (e) => { if (e.target === o) done(hasGeminiKey()); });
    const save = () => {
      const k = (input.value || "").trim();
      if (k.length < 20) { err.textContent = "That key looks too short — copy the whole thing from AI Studio."; input.focus(); return; }
      setGeminiKey(k);
      toast("AI is on — key saved on this device ✓", "success");
      done(true);
    };
    $("#kw-save").onclick = save;
    const rm = $("#kw-remove");
    if (rm) rm.onclick = () => { setGeminiKey(""); toast("Key removed", "success"); done(false); };
    input.onkeydown = (e) => { if (e.key === "Enter") save(); };
    setTimeout(() => input.focus(), 50);
  });
}

async function ensureKey() {
  if (hasGeminiKey()) return true;
  if (backend === "cloud") return true; // approved members use the shared AI proxy — no personal key needed
  return keyWizard("");
}

// Run an AI task, prompting for the key first if it's missing.
async function aiGenerate(task, payload) {
  if (!hasGeminiKey() && !(await ensureKey())) throw new Error("Add your Gemini API key to use AI features.");
  try {
    return await generate(task, payload);
  } catch (e) {
    if (e.code === "NO_KEY") {
      if (await ensureKey()) return await generate(task, payload);
      throw new Error("Add your Gemini API key to use AI features.");
    }
    throw e;
  }
}

// Minimal, safe Markdown → HTML (escapes first, then formats).
function mdToHtml(md) {
  const inline = (s) =>
    s
      .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  const lines = escapeHtml(md || "").split(/\r?\n/);
  let out = "", list = null;
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) { close(); continue; }
    let m;
    if ((m = line.match(/^###\s+(.*)/))) { close(); out += `<h3>${inline(m[1])}</h3>`; }
    else if ((m = line.match(/^##\s+(.*)/))) { close(); out += `<h2>${inline(m[1])}</h2>`; }
    else if ((m = line.match(/^#\s+(.*)/))) { close(); out += `<h1>${inline(m[1])}</h1>`; }
    else if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) { close(); out += "<hr>"; }
    else if ((m = line.match(/^>\s?(.*)/))) { close(); out += `<blockquote>${inline(m[1])}</blockquote>`; }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { close(); out += "<ul>"; list = "ul"; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = line.match(/^\s*\d+\.\s+(.*)/))) { if (list !== "ol") { close(); out += "<ol>"; list = "ol"; } out += `<li>${inline(m[1])}</li>`; }
    else { close(); out += `<p>${inline(line.trim())}</p>`; }
  }
  close();
  return out;
}

// titleFromMarkdown, fmtDate, sourceLabel → utils.js

// ── Math typesetting (KaTeX) ─────────────────────────────────────────────────
// Gemini writes math and vectors in LaTeX ($…$, $$…$$, \overrightarrow{AB}, …).
// KaTeX turns that source into real symbols; without it the raw "$ABCD$" leaks
// onto the page. KaTeX is loaded from a CDN in index.html. If it hasn't loaded
// yet (slow network) or we're offline on a first run, we leave the source as-is
// and re-typeset once the "load" event fires. $$…$$ / \[…\] are display math;
// $…$ / \(…\) are inline. Code blocks and the Markdown editor are left alone.
const KATEX_OPTS = {
  delimiters: [
    { left: "$$", right: "$$", display: true },
    { left: "\\[", right: "\\]", display: true },
    { left: "\\(", right: "\\)", display: false },
    { left: "$", right: "$", display: false },
  ],
  throwOnError: false,                 // bad LaTeX shows as red source, never crashes
  ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code"],
};
let mathPending = false;
function typesetMath(root) {
  const el = root || app;
  if (!el) return;
  if (window.renderMathInElement) {
    try { window.renderMathInElement(el, KATEX_OPTS); } catch {}
  } else {
    mathPending = true; // KaTeX not ready yet — retry on window load
  }
}
window.addEventListener("load", () => { if (mathPending) { mathPending = false; typesetMath(app); } });

// Make math render even when the model forgot the $…$ delimiters (common in
// quiz options, flashcards and bullets). Also un-corrupts control chars that an
// earlier under-escaped-JSON parse left in already-saved notes (\f→form-feed…).
// Wraps each LaTeX atom (a \command with its {…}/scripts, or a base like x^2)
// in $…$ without disturbing the surrounding prose; leaves already-$-delimited
// text and plain prose (incl. snake_case) untouched. Run it before escapeHtml.
const _MATH_G = String.raw`\{(?:[^{}]|\{[^{}]*\})*\}`;
const _MATH_SUB = String.raw`[_^](?:${_MATH_G}|[A-Za-z0-9])`;
const MATH_ATOM = new RegExp(
  String.raw`\\[a-zA-Z]+\*?(?:${_MATH_G}|\[[^\]]*\])*(?:${_MATH_SUB})*` +
  String.raw`|[A-Za-z0-9](?:${_MATH_SUB})+`,
  "g"
);
function mathify(s) {
  if (!s || typeof s !== "string") return s;
  s = s.replace(/\x0C/g, "\\f").replace(/\x08/g, "\\b").replace(/\x0B/g, "\\v");
  if (s.includes("$")) return s;                 // already delimited — trust it
  if (!/\\[a-zA-Z]/.test(s) && !/\^/.test(s)) return s; // no LaTeX signal → prose
  return s.replace(MATH_ATOM, (m) => "$" + m + "$");
}

// Per-note, per-feature "focus" — free text that steers AI generation. Saved
// per device, keyed by feature + note, and passed to the AI as `context`.
const getFocus = (id, kind) => { try { return localStorage.getItem(`recall_focus_${kind}_${id}`) || ""; } catch { return ""; } };
const setFocus = (id, kind, s) => { try { const k = `recall_focus_${kind}_${id}`; const v = (s || "").slice(0, 1000); if (v.trim()) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} };

// Reusable collapsible "Focus / context" box used by every generation feature.
function focusBoxHTML(kind, placeholder) {
  const ctx = state.current ? getFocus(state.current.id, kind) : "";
  return `<details class="focus-box"${ctx ? " open" : ""}>
    <summary>🎯 Focus / context${ctx ? " ✓" : " (optional)"}</summary>
    <textarea class="input focus-ctx" data-kind="${kind}" rows="2" placeholder="${escapeHtml(placeholder)}">${escapeHtml(ctx)}</textarea>
    <p class="focus-hint">Steers what gets generated here. Saved for this note.</p>
  </details>`;
}
// Bind every focus box currently on screen (called once from renderNotePanel).
function wireFocusBoxes() {
  if (!state.current) return;
  $$(".focus-ctx").forEach((t) => (t.oninput = () => setFocus(state.current.id, t.dataset.kind, t.value)));
}

// ── Field specialty (lens + signature tool), per note ────────────────────────
// Editorial hue per field — colours the library card spine/dot so the shelf
// reads at a glance. Muted, paper-friendly tones; General falls back to --muted.
const FIELD_HUE = {
  none: "", medicine: "#c7413c", nursing: "#d9657e", psychology: "#8a63b8", veterinary: "#a86b3c",
  law: "#4a5a86", finance: "#2e8b6f", economics: "#3d7ea6",
  engineering: "#5f7384", cs: "#2f6bd6", science: "#2e9e8f", math: "#6457c9",
  aerospace: "#3f82c4", environmental: "#4f9e4a", marinebiology: "#1f93b3",
  architecture: "#9a7b44", design: "#d98236", culinary: "#d2662f", film: "#5c6392",
  music: "#c2923b", sportsscience: "#d35a3b",
  humanities: "#977143", languages: "#3f9070", journalism: "#5e6a77", education: "#c08a2c",
};
const fieldHue = (id) => FIELD_HUE[id] || "var(--muted)";
const getField = (id) => { try { return localStorage.getItem("recall_field_" + id) || "none"; } catch { return "none"; } };
const setField = (id, v) => { try { if (v && v !== "none") localStorage.setItem("recall_field_" + id, v); else localStorage.removeItem("recall_field_" + id); } catch {} };
const currentField = () => FIELDS[getField(state.current && state.current.id)] || FIELDS.none;
// The signature-tool output is cached per note + field.
const getSpecialistLS = (id, fid) => { try { return localStorage.getItem(`recall_specialist_${fid}_${id}`) || ""; } catch { return ""; } };
const setSpecialistLS = (id, fid, md) => { try { localStorage.setItem(`recall_specialist_${fid}_${id}`, md); } catch {} };
// Study tabs, plus the current field's signature tool when a field is chosen.
function studyTabs() {
  const f = currentField();
  return (f && f.tool) ? [...STUDY_TABS, ["specialist", f.tool.name, f.tool.icon]] : STUDY_TABS;
}

// Grouping for the searchable field picker (presentation only; any field not
// listed here still shows up under "Other").
const FIELD_GROUPS = [
  ["Health", ["medicine", "nursing", "psychology", "sportsscience", "veterinary"]],
  ["Business & Law", ["law", "finance", "economics"]],
  ["STEM", ["engineering", "cs", "math", "science", "marinebiology", "aerospace", "environmental"]],
  ["Arts & Applied", ["architecture", "design", "culinary", "film", "music"]],
  ["Humanities & Communication", ["humanities", "languages", "journalism", "education"]],
];
function fieldListHTML(cur, query) {
  const q = (query || "").trim().toLowerCase();
  const match = (f) => f && (!q || f.name.toLowerCase().includes(q));
  const opt = (f) => `<button class="field-opt${f.id === cur ? " active" : ""}" data-field="${f.id}" role="option" aria-selected="${f.id === cur}"><span class="fo-ic">${f.icon}</span><span class="fo-name">${escapeHtml(f.name)}</span>${f.id === cur ? `<span class="fo-check">✓</span>` : ""}</button>`;
  let html = "";
  if (match(FIELDS.none)) html += opt(FIELDS.none);
  const seen = new Set(["none"]);
  const byName = (a, b) => a.name.localeCompare(b.name);
  for (const [label, ids] of FIELD_GROUPS) {
    const items = ids.map((id) => FIELDS[id]).filter(match).sort(byName);
    items.forEach((f) => seen.add(f.id));
    if (items.length) html += `<div class="field-group">${label}</div>` + items.map(opt).join("");
  }
  const others = Object.values(FIELDS).filter((f) => !seen.has(f.id) && match(f)).sort(byName);
  if (others.length) html += `<div class="field-group">Other</div>` + others.map(opt).join("");
  return html || `<div class="field-empty">No field matches “${escapeHtml(query)}”.</div>`;
}

// A searchable, grouped field picker (replaces the plain <select>).
let fieldPickerCleanup = null;
function openFieldPicker(btn) {
  if (fieldPickerCleanup) { fieldPickerCleanup(); return; } // toggle closed
  const cur = getField(state.current.id);
  const pop = document.createElement("div");
  pop.className = "field-picker";
  pop.id = "field-picker";
  pop.innerHTML = `<input class="input field-search" id="field-search" placeholder="Search fields…" autocomplete="off" aria-label="Search fields" />
    <div class="field-list" id="field-list" role="listbox">${fieldListHTML(cur, "")}</div>`;
  btn.parentElement.appendChild(pop);
  btn.setAttribute("aria-expanded", "true");

  const search = $("#field-search");
  const list = $("#field-list");
  const choose = (fid) => {
    close();
    setField(state.current.id, fid);
    if (fid === "none" && state.noteTab === "specialist") state.noteTab = "notes";
    const f = currentField();
    toast(f.tool ? `${f.icon} ${f.name} lens on — features re-tone, and “${f.tool.name}” is in the ✦ Study menu.` : "Field lens off.", "success");
    renderView();
  };
  const bind = () => $$("#field-list [data-field]").forEach((b) => (b.onclick = () => choose(b.dataset.field)));
  search.oninput = () => { list.innerHTML = fieldListHTML(cur, search.value); bind(); };
  search.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); const first = $("#field-list [data-field]"); if (first) choose(first.dataset.field); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  bind();

  const onDoc = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) close(); };
  function close() {
    pop.remove();
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", onDoc);
    fieldPickerCleanup = null;
  }
  fieldPickerCleanup = close;
  setTimeout(() => { document.addEventListener("click", onDoc); search.focus(); }, 0);
}

// Difficulty + count for flashcards / quizzes (stored per-device).
const getDifficulty = () => { try { return localStorage.getItem("recall_difficulty") || "Medium"; } catch { return "Medium"; } };
const setDifficulty = (d) => { try { localStorage.setItem("recall_difficulty", d); } catch {} };
const getCount = (kind, def) => { try { const v = parseInt(localStorage.getItem("recall_count_" + kind), 10); return v > 0 ? v : def; } catch { return def; } };
const setCount = (kind, n) => { try { localStorage.setItem("recall_count_" + kind, String(n)); } catch {} };

// Podcast length (minutes) + playback volume (0–1), stored per-device.
const getPodMinutes = () => { try { const v = parseInt(localStorage.getItem("recall_pod_minutes"), 10); return v > 0 ? v : 5; } catch { return 5; } };
const setPodMinutes = (n) => { try { localStorage.setItem("recall_pod_minutes", String(n)); } catch {} };
const getPodVolume = () => { try { const v = parseInt(localStorage.getItem("recall_pod_volume"), 10); return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) / 100 : 1; } catch { return 1; } };
const setPodVolume = (v01) => { try { localStorage.setItem("recall_pod_volume", String(Math.round(v01 * 100))); } catch {} };

// Flashcard spaced-repetition levels, per note: { [cardIndex]: level 0..5 }.
// Higher = better known. Weak cards (low level) are studied first. Per-device.
const getSRS = (id) => { try { return JSON.parse(localStorage.getItem("recall_srs_" + id) || "{}") || {}; } catch { return {}; } };
const setSRS = (id, map) => { try { localStorage.setItem("recall_srs_" + id, JSON.stringify(map)); } catch {} };
const SRS_MASTERED = 3; // level at/above which a card counts as "mastered"
// Order card indices weakest-first so review targets what you don't know yet.
function srsOrder(id, cards) {
  const srs = getSRS(id);
  return cards.map((_, i) => i).sort((a, b) => (srs[a] || 0) - (srs[b] || 0));
}

// True spaced-repetition scheduler (SM-2-lite), stored per note alongside the
// mastery levels above: { [cardIndex]: { reps, interval(days), ease, due(ms) } }.
// A card with no entry is "new" and due immediately. Daily Review shows due
// cards; a grade grows (or resets) the interval so reviews spread out over time.
const DAY_MS = 86400000;
const getSched = (id) => { try { return JSON.parse(localStorage.getItem("recall_sched_" + id) || "{}") || {}; } catch { return {}; } };
const setSched = (id, map) => { try { localStorage.setItem("recall_sched_" + id, JSON.stringify(map)); } catch {} };
function cardDue(sched, idx, now) { const s = sched[idx]; return !s || !s.due || s.due <= now; }
function nextSchedule(prev, grade, now) {
  let { reps = 0, interval = 0, ease = 2.5 } = prev || {};
  if (grade === "again") {
    return { reps: 0, interval: 0, ease: Math.max(1.3, ease - 0.2), due: now + 10 * 60 * 1000 }; // ~10 min
  }
  if (grade === "easy") {
    interval = reps === 0 ? 2 : Math.max(1, Math.round(interval * ease * 1.3));
    ease = Math.min(3.0, ease + 0.1);
  } else { // "good"
    interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(1, Math.round(interval * ease));
  }
  return { reps: reps + 1, interval, ease, due: now + interval * DAY_MS };
}
// Apply a grade to one card: updates BOTH the mastery level (for the deck's
// "Mastered" count) and the spaced-repetition schedule (for Daily Review).
function applyCardGrade(noteId, idx, grade) {
  const srs = getSRS(noteId);
  const cur = srs[idx] || 0;
  const nextLvl = grade === "again" ? 0 : grade === "easy" ? Math.min(5, cur + 2) : Math.min(5, cur + 1);
  srs[idx] = nextLvl; setSRS(noteId, srs);
  const sched = getSched(noteId);
  sched[idx] = nextSchedule(sched[idx], grade, Date.now());
  setSched(noteId, sched);
  syncReviewUp(noteId); // mirror to the account (cloud mode)
  updateDueBadge(); // the due count just changed
  return { cur, nextLvl };
}
// Fresh deck: clear both mastery and schedule for a note.
function resetCardMemory(noteId) { setSRS(noteId, {}); setSched(noteId, {}); syncReviewUp(noteId); }

// ── Review-due badge (cheap, per-device) ─────────────────────────────────────
// How many flashcards across all notes are due now, computed from localStorage
// alone (each note's schedule + a cached deck size), so the badge never fetches
// notes. A card with no schedule entry is "new" and counts as due.
const getFcCount = (id) => { try { const v = localStorage.getItem("recall_fccount_" + id); return v == null ? null : (parseInt(v, 10) || 0); } catch { return null; } };
const setFcCount = (id, n) => { try { localStorage.setItem("recall_fccount_" + id, String(n | 0)); } catch {} };
function dueInNote(id, now) {
  const sched = getSched(id);
  const count = getFcCount(id);
  if (count == null) return Object.values(sched).filter((s) => s && s.due && s.due <= now).length; // size unknown → scheduled-due only
  let due = 0;
  for (let i = 0; i < count; i++) if (cardDue(sched, i, now)) due++;
  return due;
}
function dueCountAll() {
  const now = Date.now();
  return (state.notes || []).reduce((n, m) => n + dueInNote(m.id, now), 0);
}
function updateDueBadge() {
  const btn = $("#today-btn"); if (!btn) return;
  const n = dueCountAll();
  let b = btn.querySelector(".today-badge");
  if (!n) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement("span"); b.className = "today-badge"; btn.appendChild(b); }
  b.textContent = n > 99 ? "99+" : String(n);
}

// ── Cross-device sync for review data (cloud mode only) ──────────────────────
// The fast path stays in localStorage; this layer mirrors {srs, sched, updated}
// into the note's `review` column (which already syncs via Supabase). Last-write-
// wins per note by timestamp; local progress is uploaded the first time a note is
// opened or reviewed after this ships.
const localUpdated = (id) => { try { return parseInt(localStorage.getItem("recall_srvup_" + id), 10) || 0; } catch { return 0; } };
const setLocalUpdated = (id, ts) => { try { localStorage.setItem("recall_srvup_" + id, String(ts)); } catch {} };
const reviewUpTimers = {};
function syncReviewUp(id) {
  if (backend !== "cloud" || !id) return;
  setLocalUpdated(id, Date.now()); // mark dirty immediately
  clearTimeout(reviewUpTimers[id]);
  reviewUpTimers[id] = setTimeout(() => {
    const review = { srs: getSRS(id), sched: getSched(id), updated: localUpdated(id) };
    updateNote(id, { review }).catch(() => {}); // fire-and-forget; next grade retries
  }, 700);
}
function syncReviewDown(note) {
  if (backend !== "cloud" || !note) return;
  const cloud = note.review || null;
  const localHas = Object.keys(getSRS(note.id)).length || Object.keys(getSched(note.id)).length;
  if (cloud && typeof cloud.updated === "number" && cloud.updated > localUpdated(note.id)) {
    setSRS(note.id, cloud.srs || {});
    setSched(note.id, cloud.sched || {});
    setLocalUpdated(note.id, cloud.updated);
  } else if ((!cloud || !cloud.updated) && localHas) {
    syncReviewUp(note.id); // cloud empty but we have local progress -> migrate it up
  }
}
// Human-friendly "when next due".
function relDue(ts) {
  const ms = ts - Date.now();
  if (ms <= 0) return "now";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `in ${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `in ${hrs} h`;
  const days = Math.round(hrs / 24);
  return days <= 1 ? "tomorrow" : `in ${days} days`;
}

// Quiz attempt history, per note: [{ at, score, total }]. Per-device.
const getQuizHist = (id) => { try { return JSON.parse(localStorage.getItem("recall_quizhist_" + id) || "[]") || []; } catch { return []; } };
function pushQuizHist(id, score, total) {
  try {
    const h = getQuizHist(id);
    h.push({ at: new Date().toISOString(), score, total });
    localStorage.setItem("recall_quizhist_" + id, JSON.stringify(h.slice(-50)));
  } catch {}
}

// Per-note subject/folder (a simple label), stored per-device as { [id]: "Subject" }.
const getSubjects = () => { try { return JSON.parse(localStorage.getItem("recall_subjects") || "{}") || {}; } catch { return {}; } };
const getSubject = (id) => getSubjects()[id] || "";
const setSubject = (id, s) => {
  try {
    const m = getSubjects();
    if (s && s.trim()) m[id] = s.trim().slice(0, 40); else delete m[id];
    localStorage.setItem("recall_subjects", JSON.stringify(m));
  } catch {}
};

// downloadText, safeName → utils.js

// Study-tools bar (difficulty + how many) for the Flashcards / Quiz tabs.
function toolsBar(kind) {
  const cur = getDifficulty();
  const label = kind === "flashcards" ? "Cards" : "Questions";
  const n = getCount(kind, kind === "flashcards" ? 10 : 8);
  const counts = [5, 8, 10, 15, 20, 25];
  const diff = ["Easy", "Medium", "Hard"].map((d) => `<button class="diff-opt ${d === cur ? "active" : ""}" data-diff="${d}">${d}</button>`).join("");
  const nums = counts.map((c) => `<button class="num-opt ${c === n ? "active" : ""}" data-kind="${kind}" data-count="${c}">${c}</button>`).join("");
  return `<div class="tab-tools">
    <span class="tt-label">Difficulty</span><div class="diffbar">${diff}</div>
    <span class="tt-label">${label}</span><div class="numbar">${nums}</div>
  </div>`;
}

// ── Theme ────────────────────────────────────────────────────────────────────
function currentTheme() {
  return document.documentElement.dataset.theme ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
}
function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("recall_theme", next); } catch {}
  const btn = $("#theme-btn");
  if (btn) btn.textContent = next === "dark" ? "☀" : "☾";
}
(function initTheme() {
  try {
    const t = localStorage.getItem("recall_theme");
    if (t) document.documentElement.dataset.theme = t;
  } catch {}
})();

// ═════════════════════════════════════════════════════════════════════════════
//  RENDER
// ═════════════════════════════════════════════════════════════════════════════
function render() {
  if (state.recovery) { app.innerHTML = recoveryHTML(); wireRecovery(); return; }
  if (!state.user) { app.innerHTML = authHTML(); wireAuth(); return; }
  // Cloud mode: block anyone who isn't an approved member/admin (server-enforced too).
  if (backend === "cloud" && state.role !== "member" && state.role !== "admin") {
    app.innerHTML = gateHTML(); wireGate(); return;
  }
  app.innerHTML = topbarHTML() + `<main class="wrap" id="main"></main>`;
  wireTopbar();
  renderView();
}

function renderView() {
  const main = $("#main");
  if (!main) return;
  if (state.view === "library") { main.innerHTML = libraryHTML(); wireLibrary(); }
  else if (state.view === "capture") { main.innerHTML = captureHTML(); wireCapture(); }
  else if (state.view === "note") { main.innerHTML = noteHTML(); wireNote(); }
  else if (state.view === "ask") { main.innerHTML = askHTML(); wireAsk(); }
  else if (state.view === "exam") { main.innerHTML = examViewHTML(); wireExamView(); }
  else if (state.view === "today") { main.innerHTML = todayViewHTML(); wireTodayView(); }
  else if (state.view === "class") { main.innerHTML = classViewHTML(); wireClassView(); }
  else if (state.view === "admin") { main.innerHTML = adminHTML(); wireAdmin(); }
  typesetMath(main);
}

// ── Access gate (pending / blocked / loading) ────────────────────────────────
function gateHTML() {
  const r = state.role;
  let icon = "✺", title = "Checking your access…", msg = "";
  if (r === "blocked") {
    icon = "⛔"; title = "Access revoked";
    msg = "Your access to this app has been turned off. Contact the administrator if you think this is a mistake.";
  } else if (r === "pending") {
    icon = "⏳"; title = "Waiting for approval";
    msg = "Your account was created and is waiting for an administrator to approve it. You'll be able to sign in once they do.";
  }
  return `<div class="auth"><div class="auth-card" style="text-align:center">
    <div class="auth-logo" style="justify-content:center"><div class="mark">${icon}</div></div>
    <h1 style="font-size:1.5rem">${title}</h1>
    ${msg ? `<p class="sub">${msg}</p>` : `<div class="spinner" style="margin:18px auto"></div>`}
    <div style="font-size:.82rem;color:var(--muted);margin:6px 0 16px;word-break:break-all">${escapeHtml(state.user?.email || "")}</div>
    <button class="btn btn-outline" id="gate-signout" style="width:100%">Sign out</button>
  </div></div>`;
}
function wireGate() {
  const b = $("#gate-signout"); if (b) b.onclick = async () => { await signOut(); };
}

// ── Auth ─────────────────────────────────────────────────────────────────────
function authHTML() {
  const signup = state.authMode === "signup";
  const feats = [
    ["📝", "Notes from anything", "A lecture, PDF, photo, or YouTube link — cleaned up in seconds."],
    ["🎴", "Flashcards & quizzes", "Made for you automatically, with spaced repetition built in."],
    ["🎙", "Podcasts & teach-back", "Hear your notes, or explain them back and get scored."],
    ["🎓", "Tuned to your subject", "A study lens for 24 fields — medicine to languages."],
  ];
  return `<div class="auth auth-split">
    <div class="auth-wrap">
      <aside class="auth-brand">
        <div class="auth-logo"><div class="mark">✺</div><span class="auth-wordmark">Recall</span></div>
        <h2 class="auth-pitch">Turn lectures into things you'll actually <em>remember</em>.</h2>
        <p class="auth-pitch-sub">Your AI study companion — made with classmates, for classmates.</p>
        ${signup ? `<ul class="auth-feats">
          ${feats.map(([ic, t, d]) => `<li><span class="af-ic">${ic}</span><span class="af-tx"><strong>${t}</strong><span class="af-d">${d}</span></span></li>`).join("")}
        </ul>
        <p class="auth-brand-foot">Free for our class · installs like an app · works offline</p>` : ""}
      </aside>
      <div class="auth-card">
        <h1>${signup ? "Create your account" : "Welcome back"}</h1>
        <p class="sub">${signup ? "One account syncs your notes across every device." : "Pick up right where you left off."}</p>
        <form id="auth-form">
          <input class="input" type="email" id="email" placeholder="you@school.edu" autocomplete="email" required />
          <input class="input" type="password" id="password" placeholder="Password (min 6 chars)" autocomplete="${signup ? "new-password" : "current-password"}" minlength="6" required />
          <button class="btn btn-primary" type="submit" style="margin-top:6px">${signup ? "Sign up" : "Sign in"}</button>
          ${signup || backend !== "cloud" ? "" : `<button type="button" class="toggle auth-forgot" id="auth-forgot">Forgot password?</button>`}
          <div class="row">
            <span style="color:var(--text-2)">${signup ? "Already have an account?" : "New here?"}</span>
            <button type="button" class="toggle" id="auth-toggle">${signup ? "Sign in" : "Create one"}</button>
          </div>
        </form>
      </div>
    </div>
  </div>`;
}

function wireAuth() {
  $("#auth-toggle").onclick = () => { state.authMode = state.authMode === "signup" ? "signin" : "signup"; render(); };
  const forgot = $("#auth-forgot");
  if (forgot) forgot.onclick = async () => {
    const email = $("#email").value.trim();
    if (!email) { toast("Type your email above first, then tap “Forgot password”.", "error"); $("#email").focus(); return; }
    busy(true, "Sending reset link…");
    try {
      await resetPassword(email);
      toast("If that email has an account, a reset link is on its way. Check your inbox (and spam).", "success");
    } catch (err) {
      toast(err.message || "Couldn't send the reset email.", "error");
    } finally { busy(false); }
  };
  $("#auth-form").onsubmit = async (e) => {
    e.preventDefault();
    const email = $("#email").value.trim();
    const password = $("#password").value;
    busy(true, state.authMode === "signup" ? "Creating your account…" : "Signing in…");
    try {
      if (state.authMode === "signup") {
        const data = await signUp(email, password);
        if (!data.session) {
          toast("Check your email to confirm, then sign in.", "success");
          state.authMode = "signin";
          busy(false); render(); return;
        }
      } else {
        await signIn(email, password);
      }
      // onAuthChange handles the rest
    } catch (err) {
      toast(err.message || "Authentication failed.", "error");
    } finally {
      busy(false);
    }
  };
}

// ── Password recovery ────────────────────────────────────────────────────────
// Shown when the user arrives via a reset-email link (PASSWORD_RECOVERY event):
// they're holding a temporary session and just need to pick a new password.
function recoveryHTML() {
  return `<div class="auth"><div class="auth-card">
    <div class="auth-logo"><div class="mark">✺</div></div>
    <h1>Set a new password</h1>
    <p class="sub">Choose a new password for ${escapeHtml(state.user?.email || "your account")}.</p>
    <form id="recovery-form">
      <input class="input" type="password" id="new-password" placeholder="New password (min 6 chars)" autocomplete="new-password" minlength="6" required />
      <input class="input" type="password" id="new-password2" placeholder="Confirm new password" autocomplete="new-password" minlength="6" required />
      <button class="btn btn-primary" type="submit" style="margin-top:6px">Update password</button>
    </form>
  </div></div>`;
}
function wireRecovery() {
  $("#recovery-form").onsubmit = async (e) => {
    e.preventDefault();
    const p1 = $("#new-password").value;
    const p2 = $("#new-password2").value;
    if (p1.length < 6) { toast("Password must be at least 6 characters.", "error"); return; }
    if (p1 !== p2) { toast("Those passwords don't match.", "error"); return; }
    busy(true, "Updating your password…");
    try {
      await updatePassword(p1);
      state.recovery = false;
      toast("Password updated — you're signed in. 🎉", "success");
      await enterApp();
    } catch (err) {
      toast(err.message || "Couldn't update the password.", "error");
    } finally { busy(false); }
  };
}

// ── Topbar ───────────────────────────────────────────────────────────────────
function topbarHTML() {
  const initial = (state.user?.email || "U")[0].toUpperCase();
  const themeIcon = currentTheme() === "dark" ? "☀" : "☾";
  const info = levelInfo();
  return `<header class="topbar">
    <div class="brand" id="brand"><span class="mark">✺</span><span class="name">Recall</span></div>
    <div class="topbar-actions">
      <button class="xp-chip" id="xp-chip" title="Your progress, streak & achievements">
        <span class="xp-ring" style="--pct:${info.pct}"><span class="xp-lvl">Lv ${info.level}</span></span>
        <span class="xp-streak">🔥 ${state.streak}</span>
      </button>
      <button class="btn btn-icon btn-ghost" id="today-btn" title="Daily review" aria-label="Daily review">📅${(() => { const d = dueCountAll(); return d ? `<span class="today-badge">${d > 99 ? "99+" : d}</span>` : ""; })()}</button>
      <button class="btn btn-icon btn-ghost" id="theme-btn" title="Toggle theme" aria-label="Toggle theme">${themeIcon}</button>
      <div class="menu-wrap">
        <button class="avatar" id="avatar-btn" aria-label="Account">${escapeHtml(initial)}</button>
      </div>
    </div>
  </header>`;
}

function wireTopbar() {
  $("#brand").onclick = goLibrary;
  const today = $("#today-btn"); if (today) today.onclick = goToday;
  $("#theme-btn").onclick = toggleTheme;
  const xp = $("#xp-chip"); if (xp) xp.onclick = openStats;
  const avatar = $("#avatar-btn");
  avatar.onclick = (e) => {
    e.stopPropagation();
    if ($("#user-menu")) { $("#user-menu").remove(); return; }
    const menu = document.createElement("div");
    menu.className = "menu";
    menu.id = "user-menu";
    menu.innerHTML =
      `<div style="padding:8px 12px;color:var(--muted);font-size:.8rem;word-break:break-all">${escapeHtml(state.user.email)}</div>
       <div class="divider"></div>
       <button id="menu-key">🔑 ${hasGeminiKey() ? "Change" : "Add"} Gemini key</button>
       <div class="menu-lang"><span>🌐 Language</span><select id="menu-lang-select">${LANGS.map((l) => `<option value="${l.v}"${getLang() === l.v ? " selected" : ""}>${l.n}</option>`).join("")}</select></div>` +
      (backend === "cloud" ? `<div class="menu-lang"><span>🤖 AI model</span><select id="menu-ai-provider"><option value="gemini"${getAiProvider() === "gemini" ? " selected" : ""}>Gemini (default)</option><option value="claude"${getAiProvider() === "claude" ? " selected" : ""}>Claude</option></select></div>` : "") +
      (pushConfigured() && pushSupported() ? `<button id="menu-push">🔔 Daily reminders</button>` : "") +
      (state.role === "admin" ? `<button id="menu-admin">🛡 Admin panel</button>` : "") +
      `<button id="menu-export">⬇ Back up my notes</button>
       <button id="menu-import">⬆ Restore from backup</button>` +
      (backend === "cloud" ? `<button id="menu-migrate">⤴ Import notes from this device</button>` : "") +
      (canOfferInstall() ? `<button id="menu-install">⬇ Install app</button>` : "") +
      (backend === "local"
        ? `<button id="menu-clear" class="btn-danger">🗑 Clear local data</button>`
        : `<button id="menu-signout" class="btn-danger">⎋ Sign out</button>`);
    avatar.parentElement.appendChild(menu);
    $("#menu-key").onclick = () => { menu.remove(); keyWizard(getGeminiKey()); };
    const langSel = $("#menu-lang-select");
    if (langSel) langSel.onchange = () => {
      setLang(langSel.value);
      const name = (LANGS.find((l) => l.v === langSel.value) || {}).n || langSel.value;
      toast(langSel.value === "auto" ? "Language: auto — matches your material" : `Output language: ${name} ✓`, "success");
      menu.remove();
    };
    const provSel = $("#menu-ai-provider");
    if (provSel) provSel.onchange = () => {
      setAiProvider(provSel.value);
      toast(provSel.value === "claude" ? "AI model: Claude ✓ (videos & audio still use Gemini)" : "AI model: Gemini ✓", "success");
      menu.remove();
    };
    const pushBtn = $("#menu-push");
    if (pushBtn) {
      isPushOn().then((on) => { pushBtn.innerHTML = `🔔 Daily reminders: ${on ? "On ✓" : "Off"}`; });
      pushBtn.onclick = async () => { menu.remove(); (await isPushOn()) ? disablePush() : enablePush(); };
    }
    if (state.role === "admin") { const a = $("#menu-admin"); if (a) a.onclick = () => { menu.remove(); goAdmin(); }; }
    $("#menu-export").onclick = () => { menu.remove(); exportData(); };
    $("#menu-import").onclick = () => { menu.remove(); pickImportFile(); };
    if (backend === "cloud") { const m = $("#menu-migrate"); if (m) m.onclick = () => { menu.remove(); migrateFromDevice(); }; }
    if (canOfferInstall()) $("#menu-install").onclick = async () => {
      menu.remove();
      if (installEvent) { installEvent.prompt(); try { await installEvent.userChoice; } catch {} installEvent = null; }
      else showIOSInstallGuide();
    };
    if (backend === "local") {
      $("#menu-clear").onclick = () => {
        menu.remove();
        if (confirm("Delete all notes saved on this device? This can't be undone.")) { clearLocalData(); goLibrary(); }
      };
    } else {
      $("#menu-signout").onclick = async () => { await signOut(); };
    }
    setTimeout(() => document.addEventListener("click", function close(e) {
      if (menu.contains(e.target)) return; // keep open while using the menu (e.g. the language picker)
      menu.remove(); document.removeEventListener("click", close);
    }), 0);
  };
}

// ── Library ──────────────────────────────────────────────────────────────────
function libraryHTML() {
  const head = `<div class="page-head">
    <div>
      <h1>Your <span class="accent">notes</span>${state.streak >= 2 ? ` <span class="streak" title="${state.streak}-day study streak">🔥 ${state.streak}</span>` : ""}</h1>
      <p>${state.notes === null ? "Loading…" : `${state.notes.length} note${state.notes.length === 1 ? "" : "s"}`}${backend === "local" ? " · saved on this device" : ""}</p>
    </div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <div class="search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
        <input class="input" id="search" placeholder="Search notes & content" value="${escapeHtml(state.search)}" />
      </div>
      ${state.selectMode
        ? `<button class="btn btn-ghost" id="combine-cancel">Cancel</button>`
        : `${(state.notes && state.notes.length >= 2) ? `<button class="btn btn-ghost" id="combine-start" title="Merge several notes into one">⛓ Combine</button>` : ""}
           ${(state.notes && state.notes.length >= 1) ? `<div class="menu-wrap"><button class="btn btn-icon btn-ghost" id="lib-more" title="More actions" aria-label="More actions" aria-haspopup="menu">⋯</button></div>` : ""}
           <button class="btn btn-primary" id="new-note">＋ New note</button>`}
    </div>
  </div>`;

  if (state.notes === null) return head + `<div class="empty"><div class="spinner" style="margin:0 auto"></div></div>`;

  if (state.notes.length === 0) {
    return head + `<div class="empty">
      <div class="big">✨</div><h3>A blank slate — let's change that</h3>
      <p>Record a lecture, paste your notes, or drop a YouTube link. I'll turn it into something you can actually study — and you'll rack up XP doing it.</p>
      <button class="btn btn-primary" id="new-note-2" style="margin-top:16px">Make your first note</button>
    </div>`;
  }

  const sel = state.selectMode;
  const subjectsMap = getSubjects();
  const present = [...new Set(state.notes.map((n) => subjectsMap[n.id]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const anyNoSubject = state.notes.some((n) => !subjectsMap[n.id]);
  const chipsBar = (!sel && present.length)
    ? `<div class="subject-bar">
        <button class="subj-opt ${!state.subjectFilter ? "active" : ""}" data-subj="">All</button>
        ${present.map((s) => `<button class="subj-opt ${state.subjectFilter === s ? "active" : ""}" data-subj="${escapeHtml(s)}">🏷 ${escapeHtml(s)}</button>`).join("")}
        ${anyNoSubject ? `<button class="subj-opt ${state.subjectFilter === "__none__" ? "active" : ""}" data-subj="__none__">No subject</button>` : ""}
      </div>`
    : "";

  // Full-text search: match the title and, once note bodies are cached, the
  // content too (the cache is the same one the Ask feature uses).
  const q = (state.search || "").trim().toLowerCase();
  const bodyIndex = (q && askCorpus && askCorpus.items)
    ? new Map(askCorpus.items.map((it) => [it.id, (it.text || "").toLowerCase()]))
    : null;
  const filtered = state.notes.filter((n) => {
    if (q) {
      const inTitle = n.title.toLowerCase().includes(q);
      const inBody = !!bodyIndex && bodyIndex.has(n.id) && bodyIndex.get(n.id).includes(q);
      if (!inTitle && !inBody) return false;
    }
    if (state.subjectFilter) {
      const s = subjectsMap[n.id] || "";
      if (state.subjectFilter === "__none__") return !s;
      return s === state.subjectFilter;
    }
    return true;
  });

  if (filtered.length === 0) return head + chipsBar + `<div class="empty"><p>No notes here${state.search ? ` matching “${escapeHtml(state.search)}”` : ""}.</p></div>`;

  const cards = filtered.map((n, i) => {
    const on = state.selected.has(n.id);
    const subj = subjectsMap[n.id];
    const fid = getField(n.id);
    const f = FIELDS[fid] || FIELDS.none;
    const top = (fid && fid !== "none")
      ? `<div class="card-top"><span class="field-dot">${f.icon}</span><span class="field-name">${escapeHtml(f.name)}</span></div>`
      : "";
    return `<button class="note-card ${sel ? "selectable" : ""} ${on ? "selected" : ""}" data-id="${n.id}" style="--spine:${fieldHue(fid)};--i:${Math.min(i, 14)}">
      ${sel ? `<span class="note-check">${on ? "✓" : ""}</span>` : ""}
      ${top}
      <h3>${escapeHtml(n.title)}</h3>
      <div class="meta">
        ${subj ? `<span class="pill subject">🏷 ${escapeHtml(subj)}</span>` : ""}
        <span class="pill ${n.source_type}">${sourceLabel[n.source_type] || n.source_type}</span>
        <span>${fmtDate(n.updated_at)}</span>
      </div>
    </button>`;
  }).join("");
  const bar = sel
    ? `<div class="combine-bar">
        <span>${state.selected.size} selected</span>
        <button class="btn btn-primary" id="combine-go"${state.selected.size < 2 ? " disabled" : ""}>⛓ Combine ${state.selected.size >= 2 ? state.selected.size + " notes" : "notes"}</button>
       </div>`
    : "";
  return head + chipsBar + `<div class="note-grid">${cards}</div>` + bar;
}

function wireLibrary() {
  const nb = $("#new-note"); if (nb) nb.onclick = goCapture;
  const nb2 = $("#new-note-2"); if (nb2) nb2.onclick = goCapture;
  const more = $("#lib-more"); if (more) more.onclick = (e) => { e.stopPropagation(); openLibMenu(more); };
  const cs = $("#combine-start"); if (cs) cs.onclick = () => { state.selectMode = true; state.selected = new Set(); renderView(); };
  const cc = $("#combine-cancel"); if (cc) cc.onclick = exitSelectMode;
  const cg = $("#combine-go"); if (cg) cg.onclick = combineSelected;
  $$(".subj-opt").forEach((b) => (b.onclick = () => { state.subjectFilter = b.dataset.subj; renderView(); }));
  const s = $("#search");
  if (s) {
    s.oninput = () => {
      state.search = s.value;
      if (s.value.trim().length >= 2) ensureSearchCorpus(); // pull note bodies for content search
      const grid = $("#main");
      // re-render just the grid area without losing focus is overkill; debounce-lite:
      const pos = s.selectionStart;
      grid.innerHTML = libraryHTML(); wireLibrary();
      const s2 = $("#search"); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); }
    };
    s.onfocus = () => ensureSearchCorpus();
  }
  $$(".note-card").forEach((c) => (c.onclick = () => {
    if (state.selectMode) {
      const id = c.dataset.id;
      if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
      renderView();
    } else openNote(c.dataset.id);
  }));
}

// Library "⋯" overflow menu — holds the secondary action (Ask across notes) so
// the header stays calm. Mirrors the account menu's build + outside-click-to-close.
function openLibMenu(btn) {
  if ($("#lib-menu")) { $("#lib-menu").remove(); return; } // toggle closed
  const menu = document.createElement("div");
  menu.className = "menu lib-menu";
  menu.id = "lib-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = `<button id="lm-ask">✦ Ask across notes</button><button id="lm-exam">📝 Exam mode</button>${backend === "cloud" ? `<button id="lm-class">🏫 Class library</button>` : ""}<button id="lm-anki">⬇ Export all to Anki</button>`;
  btn.parentElement.appendChild(menu);
  const ask = $("#lm-ask"); if (ask) ask.onclick = () => { menu.remove(); goAsk(); };
  const exam = $("#lm-exam"); if (exam) exam.onclick = () => { menu.remove(); goExam(); };
  const cls = $("#lm-class"); if (cls) cls.onclick = () => { menu.remove(); goClassLibrary(); };
  const anki = $("#lm-anki"); if (anki) anki.onclick = () => { menu.remove(); exportAnkiAll(); };
  setTimeout(() => document.addEventListener("click", function close(e) {
    if (menu.contains(e.target) || e.target === btn) return;
    menu.remove(); document.removeEventListener("click", close);
  }), 0);
}

function exitSelectMode() { state.selectMode = false; state.selected = new Set(); renderView(); }

// Merge several notes into ONE new note. Gemini synthesises the selected notes
// into a single coherent set of study notes (overlaps merged, duplicates removed,
// reorganised) rather than just stacking them. The raw combined source is kept as
// the transcript so the result stays regenerable.
async function combineSelected() {
  const picked = (state.notes || []).filter((n) => state.selected.has(n.id));
  if (picked.length < 2) { toast("Pick at least 2 notes to combine.", "error"); return; }
  busy(true, "Merging your notes…");
  busyNoteSet("Reading and synthesising the notes into one — this can take a moment.");
  try {
    const stripTop = (md) => String(md || "").replace(/^\s*#\s+.*(\r?\n)+/, "");
    const sources = [];
    for (const meta of picked) {
      const full = await getNote(meta.id);
      const body = (full.notes_md || full.transcript || "").trim();
      if (body) sources.push(`### SOURCE: ${full.title}\n\n${full.notes_md ? stripTop(body) : body}`);
    }
    if (!sources.length) throw new Error("Those notes have no content to combine yet.");
    const combined = sources.join("\n\n");
    const notes_md = await aiGenerate("merge", { source: combined });
    if (!notes_md || !notes_md.trim()) throw new Error("The merge came back empty — try again.");
    const defTitle = picked.map((n) => n.title).join(" + ").slice(0, 80);
    const created = await createNote({
      title: titleFromMarkdown(notes_md, defTitle),
      source_type: "merge", source_ref: null,
      transcript: combined, notes_md, flashcards: [], quiz: [],
    });
    state.selectMode = false; state.selected = new Set();
    toast(`Merged ${picked.length} notes ✓`, "success");
    confetti();
    award(10);
    openNoteObject(created);
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Exam mode: a timed, mixed quiz across many notes ──────────────────────────
let examTimer = null;
function goExam() { stopExamTimer(); state.view = "exam"; state.exam = null; render(); }
function stopExamTimer() { if (examTimer) { clearInterval(examTimer); examTimer = null; } }

// ── Class deck library ───────────────────────────────────────────────────────
async function goClassLibrary() {
  if (backend !== "cloud") { toast("The class library needs the cloud backend.", "error"); return; }
  state.view = "class";
  state.classDecks = null; // loading
  render();
  try {
    state.classDecks = await listSharedDecks();
    renderView();
  } catch (err) { toast(err.message, "error"); state.classDecks = []; renderView(); }
}
function classViewHTML() {
  const me = state.user && state.user.id;
  const n = state.classDecks;
  const head = `<div class="page-head">
    <div><h1>Class <span class="accent">library</span></h1>
      <p>${n === null ? "Loading…" : `${n.length} shared deck${n.length === 1 ? "" : "s"}`}</p></div>
    <button class="btn btn-ghost" id="class-back">← Library</button>
  </div>`;
  if (n === null) return head + `<div class="empty"><div class="spinner" style="margin:0 auto"></div></div>`;
  if (!n.length) return head + `<div class="empty"><div class="big">🏫</div><h3>No shared decks yet</h3>
    <p>Be the first — open a note's <strong>Flashcards</strong> tab and tap <strong>🏫 Share to class</strong>.</p></div>`;
  const cards = n.map((d) => {
    const mine = d.owner === me;
    const who = mine ? "you" : (d.owner_email ? d.owner_email.split("@")[0] : "a classmate");
    return `<div class="cl-card">
      <div class="cl-main">
        <div class="cl-title">${escapeHtml(d.title)}</div>
        <div class="cl-meta">🎴 ${d.card_count || 0} cards · by ${escapeHtml(who)}${d.subject ? ` · 🏷 ${escapeHtml(d.subject)}` : ""}</div>
      </div>
      <div class="cl-actions">
        <button class="btn btn-primary btn-sm cl-import" data-id="${d.id}">⬇ Import</button>
        ${mine ? `<button class="btn btn-icon btn-ghost btn-danger cl-remove" data-id="${d.id}" title="Remove from library" aria-label="Remove">🗑</button>` : ""}
      </div>
    </div>`;
  }).join("");
  return head + `<div class="cl-list">${cards}</div>`;
}
function wireClassView() {
  const back = $("#class-back"); if (back) back.onclick = goLibrary;
  $$(".cl-import").forEach((b) => (b.onclick = () => importSharedDeck(b.dataset.id)));
  $$(".cl-remove").forEach((b) => (b.onclick = () => removeSharedDeck(b.dataset.id)));
}
async function importSharedDeck(id) {
  busy(true, "Importing deck…");
  try {
    const d = await getSharedDeck(id);
    const cards = (d.cards || []).filter((c) => c && c.front && c.back);
    if (!cards.length) throw new Error("That deck has no cards.");
    const note = await createNote({ title: d.title || "Imported deck", source_type: "paste", transcript: "", notes_md: "", flashcards: cards, quiz: [] });
    if (d.subject) setSubject(note.id, d.subject);
    setFcCount(note.id, cards.length);
    toast("Imported ✓ — added to your notes", "success");
    award(3);
    openNoteObject(note);
    state.noteTab = "flashcards"; renderView(); // land on the deck
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}
async function removeSharedDeck(id) {
  if (!window.confirm("Remove this deck from the class library? (Your own note is unaffected.)")) return;
  busy(true, "Removing…");
  try {
    await unshareDeck(id);
    state.classDecks = (state.classDecks || []).filter((d) => d.id !== id);
    renderView();
    toast("Removed from the class library", "success");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}
async function shareDeckToClass() {
  const nt = state.current;
  const cards = (nt.flashcards || []).filter((c) => c && c.front && c.back);
  if (!cards.length) { toast("Generate a flashcard deck first.", "error"); return; }
  if (!window.confirm(`Share "${nt.title}" (${cards.length} cards) to the class library? Classmates will be able to import a copy.`)) return;
  busy(true, "Sharing to class…");
  try {
    await shareDeck({ title: nt.title, subject: getSubject(nt.id), cards, source_note: nt.id });
    toast("Shared to the class library 🏫", "success");
    award(5);
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

function examViewHTML() {
  if (!state.exam) return examSetupHTML();
  if (state.exam.loading) {
    return `<div class="page-head"><div style="display:flex;align-items:center;gap:8px"><button class="btn btn-icon btn-ghost" id="exam-back" aria-label="Back">←</button><div><h1>Exam mode</h1></div></div></div>
      <div class="empty"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px;color:var(--text-2)">Writing your exam…</p></div>`;
  }
  return examRunHTML();
}

function examSetupHTML() {
  const subjects = [...new Set((state.notes || []).map((n) => getSubject(n.id)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const subjOpts = `<option value="">All notes</option>` + subjects.map((s) => `<option value="${escapeHtml(s)}">🏷 ${escapeHtml(s)}</option>`).join("");
  return `<div class="page-head">
      <div style="display:flex;align-items:center;gap:8px">
        <button class="btn btn-icon btn-ghost" id="exam-back" aria-label="Back">←</button>
        <div><h1>Exam mode</h1><p>A timed, mixed quiz across your notes.</p></div>
      </div>
    </div>
    <div class="panel exam-setup">
      <label class="exam-row"><span>Scope</span><select id="exam-scope">${subjOpts}</select></label>
      <label class="exam-row"><span>Questions</span><select id="exam-count"><option>10</option><option selected>20</option><option>30</option></select></label>
      <label class="exam-row"><span>Time limit</span><select id="exam-time"><option value="0">None</option><option value="10">10 min</option><option value="20" selected>20 min</option><option value="30">30 min</option><option value="45">45 min</option></select></label>
      <label class="exam-row"><span>Difficulty</span><select id="exam-diff"><option>Easy</option><option selected>Medium</option><option>Hard</option></select></label>
      <button class="btn btn-primary" id="exam-start" style="margin-top:8px;width:100%">Start exam</button>
      <p style="color:var(--muted);font-size:.82rem;margin-top:10px">Questions are generated fresh from the notes in scope — one Gemini call. Needs notes that have content.</p>
    </div>`;
}

function examScopeNotes(subject) {
  const notes = state.notes || [];
  return subject ? notes.filter((n) => getSubject(n.id) === subject) : notes;
}

async function startExam() {
  const subject = $("#exam-scope")?.value || "";
  const count = Math.max(5, Math.min(40, parseInt($("#exam-count")?.value, 10) || 20));
  const minutes = parseInt($("#exam-time")?.value, 10) || 0;
  const difficulty = $("#exam-diff")?.value || "Medium";
  const scopeNotes = examScopeNotes(subject);
  if (!scopeNotes.length) { toast("No notes in that scope.", "error"); return; }
  if (!hasGeminiKey() && !(await ensureKey())) return;
  state.exam = { loading: true, scopeLabel: subject || "All notes" };
  render();
  try {
    const corpus = await loadAskCorpus();
    const byId = new Map(corpus.map((it) => [it.id, it.text]));
    const parts = [];
    for (const n of scopeNotes) { const t = byId.get(n.id); if (t) parts.push(`# ${n.title}\n${t}`); }
    const source = parts.join("\n\n").slice(0, 60000);
    if (!source.trim()) throw new Error("Those notes have no content to examine yet.");
    const result = await aiGenerate("quiz", { source, count, difficulty });
    const questions = (Array.isArray(result) ? result : []).filter(
      (q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2
        && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length);
    if (!questions.length) throw new Error("No questions were generated. Try again.");
    state.exam = { questions, answers: {}, done: false, score: 0, startedAt: Date.now(), timeLimitMs: minutes * 60000, scopeLabel: subject || "All notes" };
    render();
  } catch (err) { toast(err.message, "error"); state.exam = null; render(); }
}

function examTimeLeftMs() {
  if (!state.exam || !state.exam.timeLimitMs) return Infinity;
  return state.exam.startedAt + state.exam.timeLimitMs - Date.now();
}
function examTimeLeftStr() {
  const ms = examTimeLeftMs();
  if (ms === Infinity) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  return `⏱ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function startExamTimer() {
  stopExamTimer();
  if (!state.exam || !state.exam.timeLimitMs || state.exam.done) return;
  examTimer = setInterval(() => {
    const el = $("#exam-timer");
    if (!el) { stopExamTimer(); return; }
    el.textContent = examTimeLeftStr();
    if (examTimeLeftMs() <= 0) { stopExamTimer(); toast("Time's up — exam submitted.", ""); finishExam(); }
  }, 1000);
}

function examCardHTML(qq, qi) {
  const ex = state.exam;
  const sel = ex.answers[qi];
  const opts = qq.options.map((opt, oi) => {
    let cls = "q-opt", tick = String.fromCharCode(65 + oi);
    if (ex.done) {
      if (oi === qq.answer) { cls += " correct"; tick = "✓"; }
      else if (oi === sel) { cls += " wrong"; tick = "✕"; }
    } else if (oi === sel) { cls += " chosen"; }
    return `<button class="${cls}" data-q="${qi}" data-o="${oi}" ${ex.done ? "disabled" : ""}><span class="tick">${tick}</span><span>${escapeHtml(mathify(opt))}</span></button>`;
  }).join("");
  const explain = ex.done
    ? `<div class="q-explain ${sel === qq.answer ? "ok" : "no"}"><div>${qq.explanation ? `${sel === qq.answer ? "✓ Correct. " : "✗ "}${escapeHtml(mathify(qq.explanation))}` : (sel === qq.answer ? "✓ Correct." : "✗ Not quite.")}</div></div>`
    : "";
  return `<div class="q-card"><div class="q">${qi + 1}. ${escapeHtml(mathify(qq.question))}</div><div class="q-opts">${opts}</div>${explain}</div>`;
}

function examRunHTML() {
  const ex = state.exam;
  const q = ex.questions;
  const answered = Object.keys(ex.answers).length;
  const header = `<div class="page-head">
      <div style="display:flex;align-items:center;gap:8px">
        <button class="btn btn-icon btn-ghost" id="exam-back" aria-label="Back">←</button>
        <div><h1>Exam${ex.done ? " — results" : ""}</h1><p>${escapeHtml(ex.scopeLabel)} · ${q.length} questions</p></div>
      </div>
      ${ex.done ? "" : `<div class="exam-meta">${ex.timeLimitMs ? `<span class="exam-timer" id="exam-timer">${examTimeLeftStr()}</span>` : ""}<span class="exam-prog">${answered}/${q.length}</span></div>`}
    </div>`;
  const cards = q.map((qq, qi) => examCardHTML(qq, qi)).join("");
  let footer;
  if (ex.done) {
    const pct = Math.round(ex.score / q.length * 100);
    footer = `<div class="quiz-score"><div class="num">${ex.score}/${q.length}</div>
      <p style="color:var(--text-2);margin:6px 0 14px">${pct >= 70 ? "Strong work." : pct >= 50 ? "Keep reviewing the misses above." : "Review the explanations and try again."} (${pct}%)</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" id="exam-again">↻ New exam</button>
        <button class="btn btn-outline btn-sm" id="exam-tolib">Back to notes</button>
      </div></div>`;
  } else {
    footer = `<div class="exam-submit"><button class="btn btn-primary" id="exam-submit">Submit exam · ${answered}/${q.length} answered</button></div>`;
  }
  return header + `<div class="panel exam">${cards}</div>` + footer;
}

function updateExamProgress() {
  const n = Object.keys(state.exam.answers).length, tot = state.exam.questions.length;
  const prog = $(".exam-prog"); if (prog) prog.textContent = `${n}/${tot}`;
  const sub = $("#exam-submit"); if (sub) sub.textContent = `Submit exam · ${n}/${tot} answered`;
}

function finishExam() {
  const ex = state.exam;
  if (!ex || ex.done) return;
  stopExamTimer();
  ex.score = ex.questions.reduce((s, q, i) => s + (ex.answers[i] === q.answer ? 1 : 0), 0);
  ex.done = true;
  render();
  if (ex.questions.length && ex.score / ex.questions.length >= 0.7) confetti();
  award(5 + ex.score * 2);
}

function wireExamView() {
  const back = $("#exam-back"); if (back) back.onclick = () => { stopExamTimer(); goLibrary(); };
  if (!state.exam) { const st = $("#exam-start"); if (st) st.onclick = startExam; return; } // setup
  if (state.exam.loading) return;
  if (!state.exam.done) {
    $$(".exam .q-opt").forEach((b) => (b.onclick = () => {
      const qi = +b.dataset.q;
      state.exam.answers[qi] = +b.dataset.o;
      $$(`.exam .q-opt[data-q="${qi}"]`).forEach((x) => x.classList.toggle("chosen", +x.dataset.o === state.exam.answers[qi]));
      updateExamProgress();
    }));
    const sub = $("#exam-submit"); if (sub) sub.onclick = () => {
      const n = Object.keys(state.exam.answers).length, tot = state.exam.questions.length;
      if (n < tot && !window.confirm(`You've answered ${n} of ${tot}. Submit anyway?`)) return;
      finishExam();
    };
    startExamTimer();
  } else {
    const again = $("#exam-again"); if (again) again.onclick = goExam;
    const tolib = $("#exam-tolib"); if (tolib) tolib.onclick = () => { stopExamTimer(); goLibrary(); };
  }
}

// ── Daily Review ("Today"): cross-note flashcard review + weak spots ──────────
function goToday() {
  stopExamTimer();
  state.view = "today";
  state.today = { loading: true, queue: [], i: 0, flipped: false, started: false, weak: [] };
  render();
  (async () => {
    let queue = [], weak = [], nextDue = Infinity;
    try { const r = await loadReviewQueue(); queue = r.queue; nextDue = r.nextDue; weak = weakQuizNotes(); } catch {}
    if (state.view !== "today") return;
    state.today = { loading: false, queue, nextDue, i: 0, flipped: false, started: false, weak };
    render();
  })();
}

// Collect every flashcard DUE across all notes (new cards are due immediately),
// most-overdue first, plus the earliest upcoming due time for the empty state.
async function loadReviewQueue() {
  const now = Date.now();
  const notes = state.notes || [];
  const fulls = await Promise.all(notes.map((m) => getNote(m.id).catch(() => null)));
  const cards = [];
  let nextDue = Infinity;
  fulls.forEach((full, k) => {
    if (!full) return;
    syncReviewDown(full); // adopt newer review progress from the account
    const fc = full.flashcards || [];
    if (!fc.length) return;
    const sched = getSched(full.id);
    fc.forEach((c, idx) => {
      if (!c || !c.front) return;
      if (cardDue(sched, idx, now)) {
        const due = sched[idx] && sched[idx].due ? sched[idx].due : 0;
        cards.push({ noteId: full.id, title: full.title || notes[k].title || "Untitled", index: idx, front: c.front, back: c.back, due });
      } else if (sched[idx] && sched[idx].due) {
        nextDue = Math.min(nextDue, sched[idx].due);
      }
    });
  });
  return { queue: cards.sort((a, b) => a.due - b.due), nextDue };
}

// Notes whose most recent quiz attempt was below 70%.
function weakQuizNotes() {
  return (state.notes || []).map((n) => {
    const h = getQuizHist(n.id);
    if (!h.length) return null;
    const last = h[h.length - 1];
    if (!last.total) return null;
    const pct = Math.round(last.score / last.total * 100);
    return pct < 70 ? { id: n.id, title: n.title, pct, score: last.score, total: last.total } : null;
  }).filter(Boolean).sort((a, b) => a.pct - b.pct);
}

function todayViewHTML() {
  const t = state.today || {};
  const header = `<div class="page-head">
      <div style="display:flex;align-items:center;gap:8px">
        <button class="btn btn-icon btn-ghost" id="today-back" aria-label="Back">←</button>
        <div><h1>Today${state.streak >= 2 ? ` <span class="streak">🔥 ${state.streak}</span>` : ""}</h1><p>Your daily review</p></div>
      </div>
    </div>`;
  if (t.loading) return header + `<div class="empty"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px;color:var(--text-2)">Gathering what to review…</p></div>`;

  const queue = t.queue || [];
  const noteCount = new Set(queue.map((c) => c.noteId)).size;
  let reviewBlock;
  if (!queue.length) {
    const when = (t.nextDue && t.nextDue !== Infinity) ? relDue(t.nextDue) : null;
    reviewBlock = `<div class="panel today-done"><div class="big">✅</div><h3>All caught up — nothing due!</h3>
      <p>${when ? `Your next cards are due <strong>${when}</strong>.` : "Generate flashcards on your notes, then come back to review them on schedule."}</p></div>`;
  } else if (!t.started) {
    reviewBlock = `<div class="panel today-start">
      <div class="today-count">🎴 ${queue.length} card${queue.length === 1 ? "" : "s"} due${noteCount ? ` across ${noteCount} note${noteCount === 1 ? "" : "s"}` : ""}</div>
      <p style="color:var(--text-2);margin:8px 0 16px">Most-overdue first, pulled from every note. Rate each honestly — the interval grows when you know it and resets when you don't.</p>
      <button class="btn btn-primary" id="review-start">Start review →</button>
    </div>`;
  } else if (t.i >= queue.length) {
    reviewBlock = `<div class="panel today-done"><div class="big">🎉</div><h3>Review complete!</h3><p>You went through ${queue.length} card${queue.length === 1 ? "" : "s"}. Mastery updated.</p>
      <button class="btn btn-outline btn-sm" id="review-restart" style="margin-top:12px">Review again</button></div>`;
  } else {
    const card = queue[t.i];
    const prev = getSched(card.noteId)[card.index];
    const good = nextSchedule(prev, "good", Date.now());
    const easy = nextSchedule(prev, "easy", Date.now());
    reviewBlock = `<div class="panel fc-stage${t.flipped ? " flipped" : ""}">
      <div class="fc-progress">Card ${t.i + 1} of ${queue.length} · <span class="fc-src">from “${escapeHtml(card.title)}”</span></div>
      <div class="flashcard ${t.flipped ? "flipped" : ""}" id="review-card">
        <div class="flashcard-inner">
          <div class="fc-face fc-front"><div><div class="kicker">Question</div><div class="body">${escapeHtml(mathify(card.front))}</div></div></div>
          <div class="fc-face fc-back"><div><div class="kicker">Answer</div><div class="body">${escapeHtml(mathify(card.back))}</div></div></div>
        </div>
      </div>
      <div class="fc-hint">Tap the card to reveal the answer</div>
      <div class="fc-rate">
        <span class="fc-rate-label">How well did you know it?</span>
        <div class="fc-rate-btns">
          <button class="fc-rate-btn again" data-rate="again">Again<span class="fc-rate-when">&lt;10m</span></button>
          <button class="fc-rate-btn good" data-rate="good">Good<span class="fc-rate-when">${good.interval}d</span></button>
          <button class="fc-rate-btn easy" data-rate="easy">Easy<span class="fc-rate-when">${easy.interval}d</span></button>
        </div>
      </div>
    </div>`;
  }

  const weak = t.weak || [];
  const weakBlock = weak.length ? `<div class="today-section"><h2 class="today-h">Weak spots</h2>
    <div class="weak-list">${weak.map((w) => `<button class="weak-item" data-id="${w.id}"><span class="weak-title">${escapeHtml(w.title)}</span><span class="weak-score">${w.score}/${w.total} · ${w.pct}%</span></button>`).join("")}</div>
    <p class="today-hint">Your last quiz on these was under 70% — open one to re-study or retake.</p></div>` : "";

  return header + reviewBlock + weakBlock;
}

function reviewRate(rate) {
  const t = state.today;
  const card = t && t.queue[t.i];
  if (!card) return;
  const { cur, nextLvl } = applyCardGrade(card.noteId, card.index, rate); // mastery + SR schedule
  if (cur < SRS_MASTERED && nextLvl >= SRS_MASTERED) award(2);
  t.i++;
  t.flipped = false;
  render();
  if (t.i >= t.queue.length) confetti();
}

function wireTodayView() {
  const back = $("#today-back"); if (back) back.onclick = goLibrary;
  const start = $("#review-start"); if (start) start.onclick = () => { state.today.started = true; state.today.i = 0; state.today.flipped = false; render(); };
  const restart = $("#review-restart"); if (restart) restart.onclick = () => goToday();
  const card = $("#review-card"); if (card) card.onclick = () => {
    state.today.flipped = !state.today.flipped;
    $("#review-card").classList.toggle("flipped");
    const stage = $(".fc-stage"); if (stage) stage.classList.toggle("flipped");
  };
  $$(".fc-rate-btn").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); reviewRate(b.dataset.rate); }));
  $$(".weak-item").forEach((b) => (b.onclick = () => openNote(b.dataset.id)));
}

// ── Admin panel (admins only; RLS enforces this on the server too) ───────────
async function goAdmin() {
  state.view = "admin";
  state.adminUsers = null;
  render();
  try { state.adminUsers = await listUsers(); }
  catch (err) { toast(err.message, "error"); state.adminUsers = []; }
  renderView();
}

function adminHTML() {
  const users = state.adminUsers;
  const head = `<div class="page-head">
    <div><h1>Admin</h1><p>Approve, block, or promote who can use Recall. Changes take effect immediately.</p></div>
    <button class="btn btn-ghost" id="admin-back">← Back to notes</button>
  </div>`;
  if (users === null) return head + `<div class="empty"><div class="spinner" style="margin:0 auto"></div></div>`;
  if (!users.length) return head + `<div class="empty"><p>No users yet.</p></div>`;

  const pending = users.filter((u) => u.role === "pending").length;
  const banner = pending
    ? `<div class="admin-banner">⏳ ${pending} ${pending === 1 ? "person is" : "people are"} waiting for approval.</div>` : "";

  const btn = (act, label, cls, id) => `<button class="btn btn-sm ${cls}" data-act="${act}" data-id="${id}">${label}</button>`;
  const rows = users.map((u) => {
    let actions;
    if (u.id === state.user.id) actions = `<span class="admin-you">you</span>`;
    else if (u.role === "pending") actions = btn("approve", "Approve", "btn-primary", u.id) + btn("block", "Reject", "btn-outline", u.id);
    else if (u.role === "member") actions = btn("promote", "Make admin", "btn-outline", u.id) + btn("block", "Block", "btn-outline btn-danger", u.id);
    else if (u.role === "admin") actions = btn("demote", "Remove admin", "btn-outline", u.id);
    else actions = btn("approve", "Restore", "btn-primary", u.id); // blocked
    return `<div class="admin-row">
      <div class="admin-user">
        <div class="admin-email">${escapeHtml(u.email || "—")}</div>
        <div class="admin-meta"><span class="role-badge ${u.role}">${u.role}</span> · joined ${fmtDate(u.created_at)}</div>
      </div>
      <div class="admin-actions">${actions}</div>
    </div>`;
  }).join("");
  return head + banner + `<div class="admin-list">${rows}</div>`;
}

function wireAdmin() {
  const back = $("#admin-back"); if (back) back.onclick = goLibrary;
  const ROLE = { approve: "member", block: "blocked", promote: "admin", demote: "member" };
  $$("[data-act]").forEach((b) => (b.onclick = async () => {
    const role = ROLE[b.dataset.act];
    if (b.dataset.act === "block" && !confirm("Remove this person's access? They won't be able to use the app until you restore them.")) return;
    if (b.dataset.act === "promote" && !confirm("Make this person an admin? They'll be able to manage users too.")) return;
    busy(true, "Updating access…");
    try {
      await setUserRole(b.dataset.id, role);
      state.adminUsers = await listUsers();
      renderView();
      toast("Access updated", "success");
    } catch (err) { toast(err.message, "error"); } finally { busy(false); }
  }));
}

// ── Capture ──────────────────────────────────────────────────────────────────
function captureHTML() {
  const mode = state.captureMode;
  const seg = ["record", "paste", "youtube", "image", "file", "link", "audio"].map((m) =>
    `<button data-mode="${m}" class="${m === mode ? "active" : ""}">${{ record: "🎙 Record", paste: "📄 Paste", youtube: "▶ YouTube", image: "📷 Photo", file: "📎 Files", link: "🔗 Web link", audio: "🎧 Audio" }[m]}</button>`).join("");

  let body = "";
  if (mode === "record") {
    const supported = "webkitSpeechRecognition" in window || "SpeechRecognition" in window;
    body = supported
      ? `<div class="record-stage">
          <button class="record-btn ${recording ? "recording" : ""}" id="rec-btn" aria-label="Record">${recording ? "■" : "●"}</button>
          <div class="record-hint">${recording ? "Listening… tap to stop" : "Tap to start recording your lecture"}</div>
          <div class="transcript-box" id="transcript">${escapeHtml(state.transcript)}<span class="interim" id="interim"></span></div>
        </div>`
      : `<div class="record-stage"><p style="color:var(--text-2)">Live recording isn't supported in this browser. Use <strong>Paste</strong> or <strong>YouTube</strong> instead — or type below.</p>
          <textarea class="input" id="paste-area" style="margin-top:16px" placeholder="Type or paste your material…">${escapeHtml(state.transcript)}</textarea></div>`;
  } else if (mode === "paste") {
    body = `<textarea class="input" id="paste-area" style="min-height:280px" placeholder="Paste your lecture transcript, textbook section, or messy notes here…">${escapeHtml(state.transcript)}</textarea>`;
  } else if (mode === "youtube") {
    body = `<label class="field-label" style="display:block;margin-bottom:6px">YouTube link</label>
      <input class="input" id="yt-url" placeholder="https://www.youtube.com/watch?v=…" value="${escapeHtml(state.sourceRef || "")}" />
      <p style="color:var(--muted);margin:10px 0 4px;font-size:.9rem">Paste the link and press <strong>Make lesson</strong> — Recall watches the video for you (no transcript needed). Best for clips under ~30&nbsp;min; watching a long video can take a minute or two.</p>
      <details class="yt-fallback" ${state.ytManual ? "open" : ""}>
        <summary>⚡ Faster for long videos — paste the transcript instead</summary>
        <textarea class="input" id="yt-manual" style="min-height:150px;margin-top:10px" placeholder="YouTube: ⋯ (or “Show transcript”) → select all → copy → paste here. This skips the slow video-watching step.">${escapeHtml(state.ytManual || "")}</textarea>
      </details>`;
  } else if (mode === "image") {
    const thumbs = state.images.map((im, i) =>
      `<div class="imgthumb"><img src="${im.url}" alt="" /><button class="imgrm" data-i="${i}" title="Remove" aria-label="Remove">✕</button></div>`).join("");
    body = `<label class="dropzone" id="imgdrop">
        <input type="file" id="img-input" accept="image/*" multiple hidden />
        <div class="dz-ic">📷</div>
        <div class="dz-main">Tap to add photos</div>
        <div class="dz-sub">Textbook pages, slides, handwriting, diagrams — add several, I'll read them all.</div>
      </label>
      <button class="btn btn-outline cam-btn" id="cam-btn" type="button">📸 Take a photo</button>
      ${state.images.length ? `<div class="imggrid">${thumbs}</div>` : ""}`;
  } else if (mode === "file") {
    const items = state.files.map((f, i) =>
      `<div class="filechip"><span class="fc-ic">${f.kind === "pdf" ? "📕" : "📄"}</span><span class="fc-name">${escapeHtml(f.name)}</span><span class="fc-size">${fmtSize(f.size)}</span><button class="filerm" data-i="${i}" title="Remove" aria-label="Remove">✕</button></div>`).join("");
    const scans = state.images.map((im, i) =>
      `<div class="imgthumb"><img src="${im.url}" alt="" /><button class="imgrm" data-i="${i}" title="Remove" aria-label="Remove">✕</button></div>`).join("");
    body = `<label class="dropzone" id="filedrop">
        <input type="file" id="file-input" accept=".pdf,.txt,.md,.markdown,.csv,application/pdf,text/plain,text/markdown,text/csv" multiple hidden />
        <div class="dz-ic">📎</div>
        <div class="dz-main">Tap to add files</div>
        <div class="dz-sub">PDFs and text files — including from Google Drive, iCloud, or Files on your phone. I'll read them into notes.</div>
      </label>
      ${driveEnabled() ? `<button class="btn btn-outline drive-btn" id="drive-btn" type="button">📁 Import from Google Drive</button>` : ""}
      <button class="btn btn-outline cam-btn" id="file-cam" type="button">📸 Scan a page with the camera</button>
      ${state.files.length ? `<div class="filelist">${items}</div>` : ""}
      ${state.images.length ? `<div class="imggrid">${scans}</div>` : ""}`;
  } else if (mode === "link") {
    body = `<label class="field-label" style="display:block;margin-bottom:6px">Web link</label>
      <input class="input" id="link-url" type="url" inputmode="url" autocomplete="off"
        placeholder="https://en.wikipedia.org/wiki/Photosynthesis" value="${escapeHtml(state.linkUrl || "")}" />
      <p style="color:var(--muted);margin:10px 0 4px;font-size:.9rem">Paste an article, documentation page, or blog post and press <strong>Read &amp; make notes</strong>. Recall fetches the page, reads it, and turns it into clean study notes.</p>
      <p style="color:var(--muted);margin:2px 0 0;font-size:.82rem">The page is fetched through a reader service, so only use public pages — not anything behind a login or paywall. Some sites block automated reading; if one does, open it and use <strong>Paste</strong> instead.</p>`;
  } else if (mode === "audio") {
    const a = state.audio;
    body = `<label class="dropzone" id="audiodrop">
        <input type="file" id="audio-input" accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac,.flac" hidden />
        <div class="dz-ic">🎧</div>
        <div class="dz-main">Tap to add a recording</div>
        <div class="dz-sub">An audio file of a lecture or study session (.mp3, .m4a, .wav…). I'll transcribe it and turn it into notes. Best under ~20&nbsp;min.</div>
      </label>
      ${a ? `<div class="filelist"><div class="filechip"><span class="fc-ic">🎧</span><span class="fc-name">${escapeHtml(a.name)}</span><span class="fc-size">${fmtSize(a.size)}</span><button class="filerm" id="audio-rm" title="Remove" aria-label="Remove">✕</button></div></div>` : ""}`;
  }

  const canTurbo = state.transcript.trim().length > 0 || mode === "paste" || mode === "youtube"
    || (mode === "image" && state.images.length > 0) || (mode === "file" && (state.files.length > 0 || state.images.length > 0))
    || (mode === "link" && (state.linkUrl || "").trim().length > 0)
    || (mode === "audio" && !!state.audio);
  const turboLabel = mode === "youtube" ? "✺ Make lesson"
    : mode === "audio" ? "✺ Transcribe & make notes"
    : (mode === "image" || mode === "file" || mode === "link") ? "✺ Read & make notes"
    : "✺ Turbo it";
  return `<div class="capture">
    <div class="note-head" style="margin-bottom:18px">
      <button class="btn btn-icon btn-ghost" id="back" aria-label="Back">←</button>
      <h1 style="font-size:1.5rem">New note</h1>
    </div>
    <div class="seg">${seg}</div>
    <div id="capture-body">${body}</div>
    <div class="turbo-bar">
      <button class="btn turbo-btn" id="turbo" ${canTurbo ? "" : "disabled"}>${turboLabel}</button>
    </div>
  </div>`;
}

function wireCapture() {
  $("#back").onclick = () => { stopRecognition(); goLibrary(); };
  $$(".seg button").forEach((b) => (b.onclick = () => {
    // capture any typed text before switching
    syncPasteArea();
    stopRecognition();
    state.captureMode = b.dataset.mode;
    renderView();
  }));

  const rec = $("#rec-btn");
  if (rec) rec.onclick = toggleRecognition;

  const imgInput = $("#img-input");
  if (imgInput) imgInput.onchange = () => { addImages(imgInput.files); imgInput.value = ""; };
  const camBtn = $("#cam-btn");
  if (camBtn) camBtn.onclick = () => openCamera();
  const fileCam = $("#file-cam");
  if (fileCam) fileCam.onclick = () => openCamera();
  $$(".imgrm").forEach((b) => (b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); state.images.splice(+b.dataset.i, 1); renderView(); }));

  const fileInput = $("#file-input");
  if (fileInput) fileInput.onchange = () => { addFiles(fileInput.files); fileInput.value = ""; };
  $$(".filerm[data-i]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); state.files.splice(+b.dataset.i, 1); renderView(); }));
  const driveBtn = $("#drive-btn");
  if (driveBtn) driveBtn.onclick = importFromDrive;

  const audioInput = $("#audio-input");
  if (audioInput) audioInput.onchange = () => { addAudio(audioInput.files); audioInput.value = ""; };
  const audioRm = $("#audio-rm");
  if (audioRm) audioRm.onclick = (e) => { e.preventDefault(); e.stopPropagation(); state.audio = null; renderView(); };

  const linkUrl = $("#link-url");
  if (linkUrl) {
    linkUrl.oninput = () => {
      state.linkUrl = linkUrl.value;
      const t = $("#turbo"); if (t) t.disabled = !linkUrl.value.trim();
    };
    linkUrl.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); runTurbo(); } };
  }

  const turbo = $("#turbo");
  if (turbo) turbo.onclick = runTurbo;
}

// Read + downscale picked images to keep requests small and fast.
function resizeImage(file, max = 1568, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        let w = img.width, h = img.height;
        if (w > max || h > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        const url = c.toDataURL("image/jpeg", quality);
        resolve({ url, data: url.split(",")[1] });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function addImages(fileList) {
  const files = [...(fileList || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  const room = 10 - state.images.length;
  if (room <= 0) { toast("That's the max of 10 photos.", "error"); return; }
  busy(true, "Processing photos…");
  try {
    for (const f of files.slice(0, room)) {
      const { data, url } = await resizeImage(f);
      state.images.push({ name: f.name, mime: "image/jpeg", data, url });
    }
    renderView();
  } catch { toast("Couldn't read one of those images.", "error"); } finally { busy(false); }
}

// ── In-app camera (reusable) ──────────────────────────────────────────────────
// A live camera right in the app. It's target-driven: openCamera(target) decides
// where captured photos go (the capture flow's photo list, or a test answer),
// how many are allowed, and what to re-render on close. Falls back to the
// device's own camera app where live capture isn't available or is blocked.
let camStream = null;
let camFacing = "environment"; // rear camera by default — best for pages & boards
let camTarget = null;          // { add(file)->Promise, count()->n, max, done() }

// Default target: the New-note photo capture list (resize → state.images → notes).
function captureCamTarget() {
  return {
    add: async (file) => { const { data, url } = await resizeImage(file); state.images.push({ name: file.name, mime: "image/jpeg", data, url }); },
    count: () => state.images.length,
    max: 10,
    done: () => renderView(),
  };
}

async function openCamera(target) {
  const t = target && target.add ? target : captureCamTarget();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { osCameraFallback(t); return; }
  if (t.count() >= t.max) { toast(`That's the max of ${t.max} photos.`, "error"); return; }
  camTarget = t;
  const ov = document.createElement("div");
  ov.className = "cam-overlay"; ov.id = "cam-overlay";
  ov.innerHTML = `<div class="cam-stage">
      <video id="cam-video" playsinline autoplay muted></video>
      <div class="cam-shade cam-top">
        <span class="cam-count" id="cam-count"></span>
        <button class="cam-x" id="cam-close" aria-label="Close camera">✕</button>
      </div>
      <div class="cam-shade cam-bot">
        <button class="cam-flip" id="cam-flip" aria-label="Switch camera" title="Switch camera">⟲</button>
        <button class="cam-shutter" id="cam-shot" aria-label="Take photo"></button>
        <button class="cam-done" id="cam-done">Done</button>
      </div>
    </div>`;
  document.body.appendChild(ov);
  $("#cam-close").onclick = closeCamera;
  $("#cam-done").onclick = closeCamera;
  $("#cam-shot").onclick = snapPhoto;
  $("#cam-flip").onclick = flipCamera;
  await startCamStream();
}

async function startCamStream() {
  stopCamStream();
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: camFacing } }, audio: false });
  } catch (err) {
    const t = camTarget;
    closeCamera();
    // Permission denied, no camera, or blocked — hand off to the OS camera instead.
    if (err && (err.name === "NotAllowedError" || err.name === "SecurityError"))
      toast("Camera blocked — opening your device camera instead.", "error");
    osCameraFallback(t);
    return;
  }
  const v = $("#cam-video");
  if (v) { v.srcObject = camStream; v.play().catch(() => {}); }
  updateCamCount();
}

function stopCamStream() {
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
}

function closeCamera() {
  stopCamStream();
  const ov = $("#cam-overlay"); if (ov) ov.remove();
  const t = camTarget; camTarget = null;
  if (t) t.done(); // re-render the relevant view to show captured photos
}

async function flipCamera() {
  camFacing = camFacing === "environment" ? "user" : "environment";
  await startCamStream();
}

function updateCamCount() {
  const c = $("#cam-count");
  if (c && camTarget) c.textContent = camTarget.count() ? `${camTarget.count()} / ${camTarget.max} added` : "";
}

async function snapPhoto() {
  const v = $("#cam-video");
  if (!v || !v.videoWidth || !camTarget) return;
  if (camTarget.count() >= camTarget.max) { toast(`That's the max of ${camTarget.max} photos.`, "error"); return; }
  const canvas = document.createElement("canvas");
  canvas.width = v.videoWidth; canvas.height = v.videoHeight;
  canvas.getContext("2d").drawImage(v, 0, 0);
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.92));
  if (!blob) { toast("Couldn't capture the photo.", "error"); return; }
  const file = new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" });
  try {
    await camTarget.add(file); // same resize pipeline as uploaded photos
    flashShutter(); updateCamCount();
    if (camTarget.count() >= camTarget.max) { toast(`That's the max of ${camTarget.max} photos.`, "success"); closeCamera(); }
  } catch { toast("Couldn't process the photo.", "error"); }
}

function flashShutter() {
  const stage = $(".cam-stage"); if (!stage) return;
  const fl = document.createElement("div"); fl.className = "cam-flash";
  stage.appendChild(fl);
  setTimeout(() => fl.remove(), 220);
}

// No live camera (or it was blocked): use a one-shot file input wired to the
// device's native camera, routed to the same target.
function osCameraFallback(target) {
  const t = target && target.add ? target : captureCamTarget();
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = "image/*"; inp.setAttribute("capture", "environment");
  inp.onchange = async () => {
    const files = [...(inp.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    busy(true, "Adding photo…");
    try {
      for (const f of files) { if (t.count() >= t.max) break; await t.add(f); }
      t.done();
    } catch { toast("Couldn't add that image.", "error"); } finally { busy(false); }
  };
  inp.click();
}

// ── File upload (PDF / text) for the Files capture mode ───────────────────────
const FILE_MAX_BYTES = 10 * 1024 * 1024; // 10 MB/file — base64 inflation keeps us under Gemini's inline limit
const TOTAL_PDF_MAX = 14 * 1024 * 1024;  // ~14 MB of PDFs → ~18.6 MB base64, under Gemini's ~20 MB inline request cap
// fmtSize → utils.js
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.readAsDataURL(file);
  });
}
function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(String(r.result || ""));
    r.readAsText(file);
  });
}

// Audio recording for the Audio capture mode. Gemini reads it inline, so we cap
// the size well under its ~20 MB inline-request limit (base64 inflates ~33%).
const AUDIO_MAX_BYTES = 18 * 1024 * 1024;
async function addAudio(fileList) {
  const f = [...(fileList || [])].find((x) => x.type.startsWith("audio/") || /\.(mp3|m4a|wav|ogg|aac|flac|mp4|aiff?)$/i.test(x.name));
  if (!f) { toast("That doesn't look like an audio file.", "error"); return; }
  if (f.size > AUDIO_MAX_BYTES) { toast(`That recording is ${fmtSize(f.size)} — too big to read inline (max ${fmtSize(AUDIO_MAX_BYTES)}). Try a shorter clip or a lower bitrate.`, "error"); return; }
  busy(true, "Loading your recording…");
  try {
    const data = await readFileAsBase64(f);
    state.audio = { name: f.name, mime: f.type || "audio/mpeg", data, size: f.size };
    renderView();
  } catch { toast("Couldn't read that audio file.", "error"); } finally { busy(false); }
}
async function addFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const room = 5 - state.files.length;
  if (room <= 0) { toast("That's the max of 5 files.", "error"); return; }
  busy(true, "Adding files…");
  try {
    for (const f of files.slice(0, room)) {
      const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
      const isText = (f.type && f.type.startsWith("text/")) || /\.(txt|md|markdown|csv|text|log)$/i.test(f.name);
      if (!isPdf && !isText) {
        toast(`"${f.name}" isn't a PDF or text file. For Word/PowerPoint, export to PDF first.`, "error");
        continue;
      }
      if (f.size > FILE_MAX_BYTES) {
        toast(`"${f.name}" is too large (max ${fmtSize(FILE_MAX_BYTES)}). Try splitting it.`, "error");
        continue;
      }
      if (isPdf) {
        const pdfBytes = state.files.filter((x) => x.kind === "pdf").reduce((s, x) => s + x.size, 0);
        if (pdfBytes + f.size > TOTAL_PDF_MAX) { toast(`Adding "${f.name}" would exceed the ${fmtSize(TOTAL_PDF_MAX)} total for PDFs. Add fewer or smaller PDFs.`, "error"); continue; }
        const data = await readFileAsBase64(f);
        if (!data) { toast(`Couldn't read "${f.name}".`, "error"); continue; }
        state.files.push({ name: f.name, kind: "pdf", mime: "application/pdf", data, size: f.size });
      } else {
        const text = await readFileAsText(f);
        if (!text.trim()) { toast(`"${f.name}" looks empty.`, "error"); continue; }
        state.files.push({ name: f.name, kind: "text", text, size: f.size });
      }
    }
    renderView();
  } catch { toast("Couldn't read one of those files.", "error"); } finally { busy(false); }
}

// ── Google Drive import (Picker) ─────────────────────────────────────────────
// One-tap import straight from Drive. Uses the drive.file scope, so the app only
// ever sees the files the user explicitly picks — no broad Drive access, and no
// Google verification review needed. Credentials live in drive-config.js.
function driveEnabled() { return !!(GOOGLE_CLIENT_ID && GOOGLE_API_KEY); }

let driveToken = null; // cached access token for this session

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src; s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Couldn't reach Google — check your connection."));
    document.head.appendChild(s);
  });
}

async function getDriveToken() {
  await loadScript("https://accounts.google.com/gsi/client");
  return new Promise((resolve, reject) => {
    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: "https://www.googleapis.com/auth/drive.file",
        callback: (resp) => {
          if (resp && resp.access_token) { driveToken = resp.access_token; resolve(resp.access_token); }
          else reject(new Error("Google sign-in didn't complete."));
        },
        error_callback: () => reject(new Error("Google sign-in was cancelled or blocked.")),
      });
      client.requestAccessToken({ prompt: driveToken ? "" : "consent" });
    } catch (e) { reject(e); }
  });
}

async function openDrivePicker(token) {
  await loadScript("https://apis.google.com/js/api.js");
  await new Promise((res) => gapi.load("picker", res));
  return new Promise((resolve) => {
    const view = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMimeTypes("application/pdf,text/plain,text/markdown,text/csv,application/vnd.google-apps.document")
      .setIncludeFolders(false)
      .setSelectFolderEnabled(false);
    const picker = new google.picker.PickerBuilder()
      .setOAuthToken(token)
      .setDeveloperKey(GOOGLE_API_KEY)
      .addView(view)
      .setCallback((data) => {
        const act = data[google.picker.Response.ACTION];
        if (act === google.picker.Action.PICKED) resolve(data[google.picker.Response.DOCUMENTS] || []);
        else if (act === google.picker.Action.CANCEL) resolve([]);
      })
      .build();
    picker.setVisible(true);
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.readAsDataURL(blob);
  });
}

// Download a picked Drive file into the same shape addFiles produces.
async function fetchDriveFile(doc, token) {
  const id = doc.id;
  const name = doc.name || "Drive file";
  const isGoogleDoc = doc.mimeType === "application/vnd.google-apps.document";
  const url = isGoogleDoc
    ? `https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=application/pdf`
    : `https://www.googleapis.com/drive/v3/files/${id}?alt=media`;
  const resp = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (!resp.ok) throw new Error(`Couldn't download "${name}" from Drive.`);
  const isPdf = isGoogleDoc || doc.mimeType === "application/pdf" || /\.pdf$/i.test(name);
  if (isPdf) {
    const blob = await resp.blob();
    if (blob.size > FILE_MAX_BYTES) throw new Error(`"${name}" is too large (max ${fmtSize(FILE_MAX_BYTES)}).`);
    const data = await blobToBase64(blob);
    const outName = isGoogleDoc && !/\.pdf$/i.test(name) ? name + ".pdf" : name;
    return { name: outName, kind: "pdf", mime: "application/pdf", data, size: blob.size };
  }
  const text = await resp.text();
  return { name, kind: "text", text, size: text.length };
}

async function importFromDrive() {
  if (!driveEnabled()) { toast("Google Drive isn't set up yet — add credentials in drive-config.js.", "error"); return; }
  if (state.files.length >= 5) { toast("That's the max of 5 files.", "error"); return; }
  try {
    busy(true, "Connecting to Google Drive…");
    const token = await getDriveToken();
    busy(false); // let the Picker modal show unobstructed
    const docs = await openDrivePicker(token);
    if (!docs.length) return;
    busy(true, "Importing from Drive…");
    for (const d of docs) {
      if (state.files.length >= 5) { toast("That's the max of 5 files.", "error"); break; }
      try {
        const f = await fetchDriveFile(d, token);
        if (f.kind === "pdf") {
          const pdfBytes = state.files.filter((x) => x.kind === "pdf").reduce((s, x) => s + x.size, 0);
          if (pdfBytes + f.size > TOTAL_PDF_MAX) { toast(`"${f.name}" would exceed the ${fmtSize(TOTAL_PDF_MAX)} total for PDFs.`, "error"); continue; }
        } else if (!f.text.trim()) { toast(`"${f.name}" looks empty.`, "error"); continue; }
        state.files.push(f);
      } catch (e) { toast(e.message, "error"); }
    }
    renderView();
  } catch (err) {
    toast(err.message || "Google Drive import failed.", "error");
  } finally {
    busy(false);
  }
}

function syncPasteArea() {
  const pa = $("#paste-area");
  if (pa) { state.transcript = pa.value; state.sourceType = state.captureMode === "record" ? "record" : "paste"; }
  const ym = $("#yt-manual");
  if (ym) state.ytManual = ym.value;
}

// ── Speech recognition ───────────────────────────────────────────────────────
function toggleRecognition() {
  if (recording) { stopRecognition(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  recognition = new SR();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = "en-US";
  recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) state.transcript += (state.transcript && !state.transcript.endsWith(" ") ? " " : "") + r[0].transcript.trim();
      else interim += r[0].transcript;
    }
    const box = $("#transcript");
    if (box) {
      box.innerHTML = escapeHtml(state.transcript) + `<span class="interim">${escapeHtml(interim ? " " + interim : "")}</span>`;
      box.scrollTop = box.scrollHeight;
    }
    const turbo = $("#turbo"); if (turbo && state.transcript.trim()) turbo.disabled = false;
  };
  recognition.onend = () => { if (recording) { try { recognition.start(); } catch {} } };
  recognition.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      toast("Microphone permission denied.", "error");
      stopRecognition(); renderView();
    }
  };
  try { recognition.start(); recording = true; state.sourceType = "record"; renderView(); }
  catch { toast("Couldn't start recording.", "error"); }
}

function stopRecognition() {
  recording = false;
  if (recognition) { try { recognition.stop(); } catch {} recognition = null; }
}

// ── Web link → readable text ──────────────────────────────────────────────────
// Add a protocol if the user typed a bare domain, and reject obvious non-URLs.
function normalizeUrl(raw) {
  let u = (raw || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try { const parsed = new URL(u); if (!parsed.hostname.includes(".")) return ""; return parsed.href; }
  catch { return ""; }
}

// Strip a raw HTML document down to its readable text (fallback path only).
function htmlToText(html) {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,noscript,svg,header,footer,nav,aside,form,iframe").forEach((e) => e.remove());
    const main = doc.querySelector("article") || doc.querySelector("main") || doc.body;
    return ((main && main.textContent) || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch { return ""; }
}

// fetch() with a hard timeout, so a slow or stuck endpoint can't freeze the app.
function fetchWithTimeout(resource, opts = {}, ms = 30_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(resource, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

// Fetch a public web page as clean text. A browser can't read most sites directly
// (CORS), so we use a reader service (r.jina.ai) that returns article-only
// Markdown with open CORS, and fall back to a direct fetch for sites that allow it.
// Both attempts are time-bounded so a hung reader never leaves the user stuck.
async function fetchPageText(url) {
  try {
    const r = await fetchWithTimeout("https://r.jina.ai/" + url, { headers: { Accept: "text/plain" } });
    if (r.ok) { const t = (await r.text()).trim(); if (t.length > 200) return t.slice(0, 200_000); }
  } catch {}
  try {
    const r = await fetchWithTimeout(url, {}, 15_000);
    if (r.ok) { const t = htmlToText(await r.text()); if (t.length > 200) return t.slice(0, 200_000); }
  } catch {}
  throw new Error("Couldn't read that page. Some sites block automated reading — open it and use Paste instead.");
}

// ── Turbo: transcript → notes/lesson → new note ──────────────────────────────
async function runTurbo() {
  const mode = state.captureMode;
  const isYouTube = mode === "youtube";
  let task, payload, transcript = "", busyLabel;

  if (mode === "file") {
    if (!state.files.length && !state.images.length) { toast("Add a file or scan a page first.", "error"); return; }
    const pdfs = state.files.filter((f) => f.kind === "pdf");
    const texts = state.files.filter((f) => f.kind === "text");
    const extraText = texts.map((f) => `# ${f.name}\n\n${f.text}`).join("\n\n");
    if (state.images.length) {
      // Scanned pages (optionally with any text files' content) → image pipeline.
      task = "image";
      payload = { images: state.images.map((i) => ({ mime: i.mime, data: i.data })), extraText };
      transcript = extraText;
      busyLabel = "Reading your scans…";
    } else if (pdfs.length) {
      task = "document";
      payload = { docs: pdfs.map((f) => ({ mime: f.mime, data: f.data })), extraText };
      transcript = extraText; // PDFs carry no text transcript; keep any text files' content
      busyLabel = "Reading your files…";
    } else {
      task = "notes"; payload = { source: extraText }; transcript = extraText; busyLabel = "Reading your files…";
    }
  } else if (mode === "image") {
    if (!state.images.length) { toast("Add at least one photo first.", "error"); return; }
    task = "image"; payload = { images: state.images.map((i) => ({ mime: i.mime, data: i.data })) }; busyLabel = "Reading your photos…";
  } else if (mode === "audio") {
    if (!state.audio) { toast("Add a recording first.", "error"); return; }
    task = "audio"; payload = { audio: { mime: state.audio.mime, data: state.audio.data } }; busyLabel = "Transcribing your recording…";
  } else if (isYouTube) {
    const manual = ($("#yt-manual")?.value || "").trim();
    const url = ($("#yt-url")?.value || "").trim();
    state.sourceRef = url || null;
    if (manual) { task = "lesson"; payload = { source: manual }; transcript = manual; busyLabel = "Building your lesson…"; }
    else if (url) { task = "video"; payload = { videoUrl: url }; busyLabel = "Watching the video…"; }
    else { toast("Paste a YouTube link (or a transcript) first.", "error"); return; }
  } else if (mode === "link") {
    const url = normalizeUrl($("#link-url")?.value || state.linkUrl || "");
    if (!url) { toast("Paste a valid web link first.", "error"); return; }
    state.sourceRef = url;
    busy(true, "Fetching the page…");
    busyNoteSet("Reading the page — this can take a few seconds for a long article.");
    try {
      const pageText = await fetchPageText(url);
      task = "notes"; payload = { source: pageText }; transcript = pageText; busyLabel = "Turbo is reading the page…";
    } catch (err) {
      busy(false); toast(err.message, "error"); return;
    }
  } else {
    const source = mode === "paste" ? ($("#paste-area")?.value || "").trim() : state.transcript.trim();
    if (!source) { toast("Add some material first.", "error"); return; }
    task = "notes"; payload = { source }; transcript = source; busyLabel = "Turbo is reading your material…";
  }

  busy(true, busyLabel);
  // Watching a video genuinely takes a while — keep a steady, honest message up
  // (with the faster alternative) instead of cycling the quick-task phrases.
  if (task === "video") busyNoteSet("Watching the video — this can take a minute or two for longer clips. Tip: pasting the transcript is much faster.");
  if (task === "document") busyNoteSet("Reading your file — a long PDF can take a minute.");
  if (task === "audio") busyNoteSet("Listening to your recording — a longer clip can take a minute or two.");
  try {
    const notes_md = await aiGenerate(task, payload);
    const note = await createNote({
      title: titleFromMarkdown(notes_md, state.ytTitle || "Untitled note"),
      source_type: mode === "file" ? (state.images.length ? "image" : "file") : mode === "image" ? "image" : mode === "link" ? "link" : mode === "audio" ? "audio" : isYouTube ? "youtube" : (mode === "record" ? "record" : "paste"),
      source_ref: state.sourceRef || null,
      transcript,
      notes_md,
      flashcards: [],
      quiz: [],
    });
    // reset capture state
    state.transcript = ""; state.sourceRef = null; state.ytTitle = ""; state.ytManual = ""; state.ytStatus = ""; state.images = []; state.files = []; state.linkUrl = ""; state.audio = null;
    openNoteObject(note);
    toast(praise(), "success");
    confetti();
    award(12);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    busy(false);
  }
}

// ── Note view ────────────────────────────────────────────────────────────────
async function openNote(id) {
  busy(true, "Opening…");
  try {
    const note = await getNote(id);
    openNoteObject(note);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    busy(false);
  }
}

function openNoteObject(note) {
  syncReviewDown(note); // adopt any newer review progress from the account first
  state.current = note;
  state.view = "note";
  state.noteTab = "notes";
  state.notesEditing = false;
  state.fc = { order: srsOrder(note.id, note.flashcards || []), i: 0, flipped: false };
  state.quiz = { answers: {} };
  state.chat = null;
  state.quizChat = [];
  state.feynman = null;
  state.feynmanText = "";
  state.podcastScript = getPodcastLS(note.id);
  state.advanced = getAdvancedLS(note.id);
  state.test = getTestLS(note.id); // { questions, answers, result } | null
  setFcCount(note.id, (note.flashcards || []).length); // cache deck size for the due badge
  state.testImages = {}; // per-written-question answer photos, in-session only (kept out of localStorage)
  ttsState = { playing: false, paused: false, rate: 1, volume: getPodVolume(), curTurn: 0 };
  render();
}

// Note sub-views, split into the reading tabs (shown on the bar) and the study
// tools (folded into one "✦ Study" menu to keep the bar calm instead of a
// scrolling strip of eight equal choices).
const READ_TABS = [["notes", "Notes"], ["mainpoints", "Main Points"], ["advanced", "Advanced"]];
const STUDY_TABS = [["flashcards", "Flashcards", "🎴"], ["quiz", "Quiz", "✓"], ["test", "Test", "📝"], ["teach", "Teach-back", "🗣"], ["podcast", "Podcast", "🎙"], ["chat", "Chat", "💬"]];

function noteHTML() {
  const n = state.current;
  const cf = FIELDS[getField(n.id)] || FIELDS.none;
  const readTabs = READ_TABS
    .map(([k, label]) => `<button data-tab="${k}" class="${state.noteTab === k ? "active" : ""}">${label}</button>`)
    .join("");
  const studyHit = studyTabs().find(([k]) => k === state.noteTab);
  const studyBtn = `<button id="study-btn" class="study-btn${studyHit ? " active" : ""}" aria-haspopup="menu" aria-expanded="false">✦ ${studyHit ? studyHit[1] : "Study"} <span class="caret">▾</span></button>`;

  return `<div class="note-wrap${cf.id !== "none" ? " has-field" : ""}" style="--spine:${fieldHue(cf.id)}">
    <div class="note-head">
      <button class="btn btn-icon btn-ghost" id="back" aria-label="Back">←</button>
      <h1 id="note-title">${escapeHtml(n.title)}</h1>
      ${backend === "cloud" ? `<button class="btn btn-icon btn-ghost${n.share_id ? " sharing" : ""}" id="share-note" title="${n.share_id ? "Shared — manage link" : "Share (read-only link)"}" aria-label="Share">🔗</button>` : ""}
      <button class="btn btn-icon btn-ghost" id="rename" title="Rename" aria-label="Rename">✎</button>
      <button class="btn btn-icon btn-ghost btn-danger" id="delete" title="Delete" aria-label="Delete">🗑</button>
    </div>
    <div class="note-sub">
      <span class="pill ${n.source_type}">${sourceLabel[n.source_type] || n.source_type}</span>
      <span>${fmtDate(n.updated_at)}</span>
      ${n.source_ref ? `· <a href="${escapeHtml(n.source_ref)}" target="_blank" rel="noopener">source</a>` : ""}
      <button class="subject-chip" id="note-subject">🏷 ${getSubject(n.id) ? escapeHtml(getSubject(n.id)) : "Add subject"}</button>
      <div class="field-wrap">
        <button class="field-trigger" id="field-trigger" aria-haspopup="listbox" aria-expanded="false" title="Field specialist lens — re-tones every feature and unlocks a signature tool">${cf.icon} ${escapeHtml(cf.name)} <span class="caret">▾</span></button>
      </div>
    </div>
    <div class="tabs"><div class="tabs-read">${readTabs}</div><div class="menu-wrap">${studyBtn}</div></div>
    <div id="note-panel"></div>
  </div>`;
}

function wireNote() {
  $("#back").onclick = goLibrary;
  const shn = $("#share-note"); if (shn) shn.onclick = openShareDialog;
  $("#rename").onclick = renameNote;
  $("#delete").onclick = removeNote;
  const sub = $("#note-subject");
  if (sub) sub.onclick = () => {
    const cur = getSubject(state.current.id);
    const v = window.prompt("Subject / folder for this note (leave blank to clear):", cur);
    if (v === null) return;
    setSubject(state.current.id, v);
    sub.textContent = "🏷 " + (getSubject(state.current.id) || "Add subject");
    toast(v.trim() ? "Subject set ✓" : "Subject cleared", "success");
  };
  const ft = $("#field-trigger");
  if (ft) ft.onclick = (e) => { e.stopPropagation(); openFieldPicker(ft); };
  $$(".tabs-read button").forEach((b) => (b.onclick = () => { state.noteTab = b.dataset.tab; state.notesEditing = false; renderNotePanel(); syncTabActive(); }));
  const studyBtn = $("#study-btn");
  if (studyBtn) studyBtn.onclick = (e) => { e.stopPropagation(); openStudyMenu(studyBtn); };
  renderNotePanel();
}

function syncTabActive() {
  $$(".tabs-read button").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.noteTab));
  const sbtn = $("#study-btn");
  if (sbtn) {
    const hit = studyTabs().find(([k]) => k === state.noteTab);
    sbtn.classList.toggle("active", !!hit);
    sbtn.innerHTML = `✦ ${hit ? hit[1] : "Study"} <span class="caret">▾</span>`;
  }
}

// The "✦ Study" dropdown: folds Flashcards / Quiz / Teach-back / Podcast / Chat
// into one menu so the tab bar stays calm. Mirrors the account menu's behaviour
// (reuses the .menu component + outside-click / Escape to close).
let studyMenuCleanup = null;
function openStudyMenu(btn) {
  if (studyMenuCleanup) { studyMenuCleanup(); return; } // toggle closed
  const menu = document.createElement("div");
  menu.className = "menu study-menu";
  menu.id = "study-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = studyTabs()
    .map(([k, label, icon]) => `<button role="menuitem" data-tab="${k}" class="${state.noteTab === k ? "active" : ""}"><span class="si-ico">${icon}</span>${label}</button>`)
    .join("");
  btn.parentElement.appendChild(menu);
  btn.setAttribute("aria-expanded", "true");

  const onDocClick = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) studyMenuCleanup && studyMenuCleanup(); };
  const onKey = (e) => { if (e.key === "Escape") studyMenuCleanup && studyMenuCleanup(); };
  studyMenuCleanup = () => {
    menu.remove();
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("click", onDocClick);
    document.removeEventListener("keydown", onKey);
    studyMenuCleanup = null;
  };

  $$("#study-menu button").forEach((mi) => (mi.onclick = () => {
    if (studyMenuCleanup) studyMenuCleanup();
    state.noteTab = mi.dataset.tab;
    state.notesEditing = false;
    renderNotePanel();
    syncTabActive();
  }));

  setTimeout(() => document.addEventListener("click", onDocClick), 0);
  document.addEventListener("keydown", onKey);
}

function renderNotePanel() {
  stopDictation();
  stopSpeech();
  const p = $("#note-panel");
  if (!p) return;
  const tab = state.noteTab;
  if (tab === "notes") p.innerHTML = notesTabHTML();
  else if (tab === "advanced") { p.innerHTML = advancedTabHTML(); wireAdvanced(); }
  else if (tab === "mainpoints") { p.innerHTML = mainPointsTabHTML(); wireAdvanced(); }
  else if (tab === "flashcards") { p.innerHTML = flashTabHTML(); wireFlash(); }
  else if (tab === "quiz") { p.innerHTML = quizTabHTML(); wireQuiz(); }
  else if (tab === "test") { p.innerHTML = testTabHTML(); wireTest(); }
  else if (tab === "teach") { p.innerHTML = teachTabHTML(); wireTeach(); }
  else if (tab === "podcast") { p.innerHTML = podcastTabHTML(); wirePodcast(); }
  else if (tab === "chat") { p.innerHTML = `<div class="empty"><div class="spinner" style="margin:0 auto"></div></div>`; loadAndRenderChat(); }
  else if (tab === "specialist") { p.innerHTML = specialistTabHTML(); wireSpecialist(); }
  if (tab === "notes") wireNotesTab();
  wireFocusBoxes();
  typesetMath(p);
}

// Notes tab
const NOTES_FOCUS_PH = "How should these notes be written? e.g. “focus on definitions and formulas”, “keep it concise”, “emphasise chapter 2”.";
function notesTabHTML() {
  const n = state.current;
  if (!n.notes_md) {
    return focusBoxHTML("notes", NOTES_FOCUS_PH)
      + genCTA("✎", "No notes yet", "Generate clean study notes from the captured material.", "gen-notes", "Generate notes");
  }
  if (state.notesEditing) {
    return `<div class="panel"><textarea class="input notes-editor" id="notes-editor" spellcheck="true">${escapeHtml(n.notes_md)}</textarea>
      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-primary btn-sm" id="notes-save">✓ Save</button>
        <button class="btn btn-ghost btn-sm" id="notes-cancel">Cancel</button>
        <span class="notes-edithint">Markdown: # Heading · - bullet · **bold**</span>
      </div></div>`;
  }
  return focusBoxHTML("notes", NOTES_FOCUS_PH) + `<div class="panel"><div class="prose">${mdToHtml(n.notes_md)}</div>
    <div style="margin-top:24px;display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn btn-outline btn-sm" id="edit-notes">✎ Edit</button>
      <button class="btn btn-outline btn-sm" id="regen-notes">↻ Regenerate</button>
      <button class="btn btn-outline btn-sm" id="translate-notes">🌐 Translate</button>
      <button class="btn btn-outline btn-sm" id="export-notes">⬇ Markdown</button>
      <button class="btn btn-outline btn-sm" id="print-notes">🖨 Print / PDF</button>
    </div></div>`;
}
function wireNotesTab() {
  const g = $("#gen-notes"); if (g) g.onclick = () => generateNotes();
  const r = $("#regen-notes"); if (r) r.onclick = () => generateNotes();
  const t = $("#translate-notes"); if (t) t.onclick = translateNote;
  const e = $("#edit-notes"); if (e) e.onclick = () => { state.notesEditing = true; renderNotePanel(); };
  const ex = $("#export-notes"); if (ex) ex.onclick = exportNoteMarkdown;
  const pr = $("#print-notes"); if (pr) pr.onclick = printNote;
  const sv = $("#notes-save"); if (sv) sv.onclick = saveEditedNotes;
  const cx = $("#notes-cancel"); if (cx) cx.onclick = () => { state.notesEditing = false; renderNotePanel(); };
}

async function saveEditedNotes() {
  const ta = $("#notes-editor");
  if (!ta) return;
  const md = ta.value.trim();
  if (!md) { toast("Notes can't be empty.", "error"); return; }
  busy(true, "Saving…");
  try {
    await patchNote({ notes_md: md, title: titleFromMarkdown(md, state.current.title) });
    state.notesEditing = false;
    renderNotePanel();
    const tt = $("#note-title"); if (tt) tt.textContent = state.current.title;
    toast("Saved ✓", "success");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Export / print the current note's Markdown.
function exportNoteMarkdown() {
  const n = state.current;
  const md = n.notes_md || n.transcript || "";
  if (!md.trim()) { toast("Nothing to export yet.", "error"); return; }
  downloadText(md, `${safeName(n.title)}.md`);
  toast("Markdown downloaded ✓", "success");
}
function printNote() {
  const n = state.current;
  const md = n.notes_md || "";
  if (!md.trim()) { toast("Nothing to print yet.", "error"); return; }
  const w = window.open("", "_blank");
  if (!w) { toast("Allow pop-ups to print.", "error"); return; }
  const css = `body{font:16px/1.6 Georgia,'Times New Roman',serif;max-width:720px;margin:40px auto;padding:0 24px;color:#111}
    h1{font-size:1.8rem;margin:0 0 .4em} h2{font-size:1.3rem;margin:1.4em 0 .3em;border-bottom:1px solid #ddd;padding-bottom:.2em}
    h3{font-size:1.1rem} code{background:#f2f2f2;padding:1px 5px;border-radius:4px;font-size:.9em}
    blockquote{border-left:3px solid #ccc;margin:1em 0;padding-left:1em;color:#555} ul,ol{padding-left:1.4em} a{color:#1a5fb4}
    @media print{a[href]:after{content:""}}`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(n.title)}</title><style>${css}</style></head><body>${mdToHtml(md)}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => { try { w.print(); } catch {} }, 350);
}

// Pop a language chooser overlay; calls onPick(languageValue) when one is chosen.
function pickLanguage(onPick) {
  const o = document.createElement("div");
  o.className = "stats-overlay";
  o.innerHTML = `<div class="stats-card" style="max-width:440px">
    <button class="stats-close" id="lp-close" aria-label="Close">✕</button>
    <h3 class="stats-h" style="margin-bottom:14px">Translate this note into…</h3>
    <div class="lang-grid">${LANGS.filter((l) => l.v !== "auto").map((l) => `<button class="lang-opt" data-v="${l.v}">${l.n}</button>`).join("")}</div>
  </div>`;
  document.body.appendChild(o);
  const close = () => o.remove();
  o.addEventListener("click", (e) => { if (e.target === o) close(); });
  $("#lp-close").onclick = close;
  o.querySelectorAll(".lang-opt").forEach((b) => (b.onclick = () => { close(); onPick(b.dataset.v); }));
}

// ── Explainer: an on-demand "explain this to me" conversation ────────────────
// Reused by the quiz (why an answer is right/wrong) and by selecting text in a
// note. Seeded with one question, then the student can ask for it simpler,
// deeper, like-they're-five, or in their own words. Answers come from the note.
function openExplainer({ heading, seedQuestion, seedLabel }) {
  const n = state.current || {};
  const context = (n.notes_md || n.transcript || "").trim();
  const history = [];

  const o = document.createElement("div");
  o.className = "stats-overlay explainer-overlay";
  o.innerHTML = `<div class="stats-card explainer-card">
    <button class="stats-close" id="ex-close" aria-label="Close">✕</button>
    <h3 class="stats-h" style="margin-bottom:12px">${escapeHtml(heading || "Explain this")}</h3>
    <div class="ex-body" id="ex-body"></div>
    <div class="ex-quick" id="ex-quick">
      <button class="chip-btn" data-style="eli5">🧒 Like I'm 5</button>
      <button class="chip-btn" data-style="more">🔬 More detail</button>
      <button class="chip-btn" data-style="simpler">🙂 Still confused</button>
      <button class="chip-btn" data-style="example">🧩 Give an example</button>
    </div>
    <form class="ex-form" id="ex-form">
      <input class="input" id="ex-input" placeholder="Ask a follow-up…" autocomplete="off" />
      <button class="btn btn-primary btn-sm" type="submit" aria-label="Ask">↑</button>
    </form>
  </div>`;
  document.body.appendChild(o);
  const body = $("#ex-body");
  const close = () => o.remove();
  $("#ex-close").onclick = close;
  o.addEventListener("click", (e) => { if (e.target === o) close(); });
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });

  let asking = false;
  async function ask(question, label) {
    if (asking || !question) return;
    asking = true;
    body.insertAdjacentHTML("beforeend",
      `<div class="ex-q">${escapeHtml(label || question)}</div><div class="ex-a" data-pending="1"><span class="spinner spinner-sm"></span></div>`);
    body.scrollTop = body.scrollHeight;
    const pending = body.querySelector('.ex-a[data-pending="1"]');
    try {
      const ans = await aiGenerate("chat", { context, history, question });
      history.push({ role: "user", content: question }, { role: "assistant", content: ans });
      if (history.length > 20) history.splice(0, history.length - 20);
      pending.innerHTML = `<div class="prose">${mdToHtml(ans)}</div>`;
      typesetMath(pending);
    } catch (err) {
      pending.innerHTML = `<span style="color:var(--bad)">${escapeHtml(err.message)}</span>`;
    }
    pending.removeAttribute("data-pending");
    body.scrollTop = body.scrollHeight;
    asking = false;
  }

  const STYLES = {
    eli5: "Explain that again as if I were five years old — very simple words and an everyday analogy.",
    more: "Go deeper on that: more detail and the underlying reasoning, while keeping it clear.",
    simpler: "I'm still confused — explain that more simply, step by step.",
    example: "Give me one concrete example that makes that click.",
  };
  o.querySelectorAll("#ex-quick .chip-btn").forEach((b) =>
    (b.onclick = () => ask(STYLES[b.dataset.style], b.textContent)));
  $("#ex-form").onsubmit = (e) => {
    e.preventDefault();
    const i = $("#ex-input"); const q = i.value.trim(); if (!q) return;
    i.value = ""; ask(q);
  };

  ask(seedQuestion, seedLabel || "Explain this");
}

// Explain a specific quiz question — why the right answer is right (and, if they
// missed it, why their pick was wrong), then let them dig in further.
function explainQuizQuestion(qi) {
  const quiz = state.current.quiz || [];
  const q = quiz[qi];
  if (!q || !Array.isArray(q.options)) return; // MCQ only
  const sel = state.quiz.answers[qi];
  const letters = q.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join("\n");
  const correct = String.fromCharCode(65 + q.answer);
  const chose = sel !== undefined ? String.fromCharCode(65 + sel) : null;
  const wrong = chose && sel !== q.answer;
  const seed = `I'm revising and just did this multiple-choice question. In clear detail, explain why the correct answer is right${wrong ? `, and why my answer (${chose}) is wrong` : ""}. Base it on the study notes.\n\nQuestion: ${q.question}\nOptions:\n${letters}\nCorrect answer: ${correct}.${chose ? ` My answer: ${chose}.` : ""}`;
  openExplainer({ heading: wrong ? "Why that's not quite right" : "Why this is the answer", seedQuestion: seed, seedLabel: q.question });
}

async function translateNote() {
  const n = state.current;
  const src = n.notes_md || n.transcript;
  if (!src || !src.trim()) { toast("Nothing to translate yet.", "error"); return; }
  pickLanguage(async (lang) => {
    const name = (LANGS.find((l) => l.v === lang) || {}).n || lang;
    busy(true, `Translating into ${name}…`);
    try {
      const translated = await aiGenerate("translate", { source: src, lang });
      await patchNote({ notes_md: translated, title: titleFromMarkdown(translated, n.title) });
      renderNotePanel();
      $("#note-title") && ($("#note-title").textContent = state.current.title);
      toast(`Translated into ${name} ✓`, "success");
    } catch (err) { toast(err.message, "error"); } finally { busy(false); }
  });
}
async function generateNotes() {
  const n = state.current;
  const source = n.transcript || n.notes_md;
  if (!source) { toast("Nothing to summarize.", "error"); return; }
  busy(true, "Writing your notes…");
  try {
    const result = await aiGenerate("notes", { source, context: getFocus(n.id, "notes"), field: getField(n.id) });
    await patchNote({ notes_md: result, title: titleFromMarkdown(result, n.title) });
    renderNotePanel();
    award(8);
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Advanced tab (Main Points + sophisticated Deep Dive)
const getAdvancedLS = (id) => { try { const s = localStorage.getItem("recall_advanced_" + id); return s ? JSON.parse(s) : null; } catch { return null; } };
const setAdvancedLS = (id, adv) => { try { localStorage.setItem("recall_advanced_" + id, JSON.stringify(adv)); } catch {} };

// Advanced tab — the meticulous, sophisticated elaboration (deep dive).
const ADV_FOCUS_PH = "Steer the breakdown — e.g. “focus on causes and consequences”, “go deeper on the math”, “explain the key people”.";
function advancedTabHTML() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) return genCTA("🧠", "Nothing to analyze yet", "Generate notes first, then unlock the advanced elaboration.", "gen-notes-adv", "Go to Notes");
  const adv = state.advanced;
  if (!adv || !adv.deepDive) return focusBoxHTML("advanced", ADV_FOCUS_PH) + genCTA("🧠", "Advanced", "A meticulous, precise, sophisticated elaboration of this material.", "gen-advanced", "Generate");
  return focusBoxHTML("advanced", ADV_FOCUS_PH) + `<div class="panel advanced">
    <div class="adv-section">
      <h2 class="adv-h">✦ Advanced</h2>
      <p class="adv-sub">A meticulous, precise elaboration.</p>
      <div class="prose">${mdToHtml(adv.deepDive)}</div>
    </div>
    <div style="text-align:center"><button class="btn btn-outline btn-sm" id="regen-advanced">↻ Regenerate</button></div>
  </div>`;
}

// Main Points tab — the simple, easy layer (significant events, actions, plans).
function mainPointsTabHTML() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) return genCTA("📌", "Nothing to break down yet", "Generate notes first, then get the main points.", "gen-notes-adv", "Go to Notes");
  const adv = state.advanced;
  if (!adv || !(adv.mainPoints || []).length) return focusBoxHTML("advanced", ADV_FOCUS_PH) + genCTA("📌", "Main Points", "The most important events, actions, and plans — explained simply.", "gen-advanced", "Generate");
  const mp = adv.mainPoints.map((m, i) =>
    `<div class="mp-item"><div class="mp-num">${i + 1}</div><div><div class="mp-point">${escapeHtml(mathify(m.point || ""))}</div><div class="mp-simple">${escapeHtml(mathify(m.simple || ""))}</div></div></div>`).join("");
  return focusBoxHTML("advanced", ADV_FOCUS_PH) + `<div class="panel advanced">
    <div class="adv-section">
      <h2 class="adv-h">✦ Main Points</h2>
      <p class="adv-sub">The most important events, actions &amp; plans — kept simple.</p>
      <div class="mp-list">${mp}</div>
    </div>
    <div style="text-align:center"><button class="btn btn-outline btn-sm" id="regen-advanced">↻ Regenerate</button></div>
  </div>`;
}

function wireAdvanced() {
  const gn = $("#gen-notes-adv"); if (gn) { gn.onclick = () => { state.noteTab = "notes"; renderNotePanel(); syncTabActive(); }; return; }
  const g = $("#gen-advanced"); if (g) { g.onclick = generateAdvanced; return; }
  const rg = $("#regen-advanced"); if (rg) rg.onclick = generateAdvanced;
}

async function generateAdvanced() {
  const n = state.current;
  busy(true, "Assembling the advanced breakdown…");
  try {
    const res = await aiGenerate("advanced", { source: n.notes_md || n.transcript, context: getFocus(n.id, "advanced"), field: getField(n.id) });
    const adv = {
      deepDive: String(res && res.deepDive || ""),
      mainPoints: (res && Array.isArray(res.mainPoints) ? res.mainPoints : []).filter((m) => m && m.point),
    };
    if (!adv.deepDive && !adv.mainPoints.length) throw new Error("Couldn't generate the breakdown — try again.");
    state.advanced = adv;
    setAdvancedLS(n.id, adv);
    renderNotePanel();
    award(6, ["advanced"]); markTool("advanced");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Flashcards tab
const FC_FOCUS_PH = "What should the deck cover? e.g. “only key terms and definitions”, “focus on chapter 3 vocab”, “formulas only”.";
function flashTabHTML() {
  const cards = state.current.flashcards || [];
  if (cards.length === 0) {
    return toolsBar("flashcards") + focusBoxHTML("flashcards", FC_FOCUS_PH) + genCTA("🎴", "No flashcards yet", "Generate a deck from your notes and start studying.", "gen-fc", "Generate flashcards");
  }
  const order = state.fc.order.length ? state.fc.order : cards.map((_, i) => i);
  const idx = order[state.fc.i];
  const card = cards[idx];
  const srs = getSRS(state.current.id);
  const mastered = cards.reduce((m, _, i) => m + ((srs[i] || 0) >= SRS_MASTERED ? 1 : 0), 0);
  // Projected next-review intervals for the current card (shown on the rate buttons).
  const sched = getSched(state.current.id);
  const good = nextSchedule(sched[idx], "good", Date.now());
  const easy = nextSchedule(sched[idx], "easy", Date.now());
  return toolsBar("flashcards") + focusBoxHTML("flashcards", FC_FOCUS_PH) + `<div class="panel fc-stage${state.fc.flipped ? " flipped" : ""}">
    <div class="fc-progress">Card ${state.fc.i + 1} of ${cards.length} · <span class="fc-mastered">Mastered ${mastered}/${cards.length}</span></div>
    <div class="flashcard ${state.fc.flipped ? "flipped" : ""}" id="flashcard">
      <div class="flashcard-inner">
        <div class="fc-face fc-front"><div><div class="kicker">Question</div><div class="body">${escapeHtml(mathify(card.front))}</div></div></div>
        <div class="fc-face fc-back"><div><div class="kicker">Answer</div><div class="body">${escapeHtml(mathify(card.back))}</div></div></div>
      </div>
    </div>
    <div class="fc-hint">Tap the card to reveal the answer</div>
    <div class="fc-rate">
      <span class="fc-rate-label">How well did you know it?</span>
      <div class="fc-rate-btns">
        <button class="fc-rate-btn again" data-rate="again">Again<span class="fc-rate-when">&lt;10m</span></button>
        <button class="fc-rate-btn good" data-rate="good">Good<span class="fc-rate-when">${good.interval}d</span></button>
        <button class="fc-rate-btn easy" data-rate="easy">Easy<span class="fc-rate-when">${easy.interval}d</span></button>
      </div>
    </div>
    <div class="fc-nav">
      <button class="btn btn-ghost btn-sm" id="fc-prev">← Prev</button>
      <button class="btn btn-outline btn-sm" id="fc-shuffle">⤮ Shuffle</button>
      <button class="btn btn-ghost btn-sm" id="fc-next">Next →</button>
    </div>
    <div style="text-align:center;margin-top:18px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
      <button class="btn btn-outline btn-sm" id="regen-fc">↻ Regenerate deck</button>
      <button class="btn btn-outline btn-sm" id="export-anki">⬇ Anki</button>
      ${backend === "cloud" ? `<button class="btn btn-outline btn-sm" id="share-class">🏫 Share to class</button>` : ""}
      <button class="btn btn-ghost btn-sm" id="reset-fc">Reset progress</button>
    </div>
  </div>`;
}
function wireFlash() {
  $$(".diff-opt").forEach((b) => (b.onclick = () => { setDifficulty(b.dataset.diff); renderNotePanel(); }));
  $$(".num-opt").forEach((b) => (b.onclick = () => { setCount(b.dataset.kind, +b.dataset.count); renderNotePanel(); }));
  const g = $("#gen-fc"); if (g) { g.onclick = () => generateFlashcards(); return; }
  $("#flashcard").onclick = () => {
    state.fc.flipped = !state.fc.flipped;
    $("#flashcard").classList.toggle("flipped");
    const stage = $(".fc-stage"); if (stage) stage.classList.toggle("flipped");
  };
  $$(".fc-rate-btn").forEach((b) => (b.onclick = (ev) => { ev.stopPropagation(); rateCard(b.dataset.rate); }));
  $("#fc-prev").onclick = () => { state.fc.i = (state.fc.i - 1 + state.current.flashcards.length) % state.current.flashcards.length; state.fc.flipped = false; renderNotePanel(); };
  $("#fc-next").onclick = () => { state.fc.i = (state.fc.i + 1) % state.current.flashcards.length; state.fc.flipped = false; renderNotePanel(); };
  $("#fc-shuffle").onclick = () => {
    const o = state.current.flashcards.map((_, i) => i);
    for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
    state.fc = { order: o, i: 0, flipped: false }; renderNotePanel();
  };
  $("#regen-fc").onclick = () => generateFlashcards();
  const ea = $("#export-anki"); if (ea) ea.onclick = exportAnki;
  const sc = $("#share-class"); if (sc) sc.onclick = shareDeckToClass;
  const rp = $("#reset-fc"); if (rp) rp.onclick = () => {
    if (!window.confirm("Reset your mastery and review schedule for this deck?")) return;
    resetCardMemory(state.current.id);
    state.fc = { order: srsOrder(state.current.id, state.current.flashcards || []), i: 0, flipped: false };
    renderNotePanel();
  };
}

// Convert our LaTeX ($…$, $$…$$) to Anki's MathJax delimiters so math renders.
function ankiMath(s) {
  return String(s || "")
    .replace(/\$\$([^$]+?)\$\$/g, (_, m) => `\\[${m}\\]`)
    .replace(/\$([^$\n]+?)\$/g, (_, m) => `\\(${m}\\)`);
}
const ankiEsc = (s) => `"${ankiMath(s).replace(/\r?\n+/g, " ").replace(/"/g, '""').trim()}"`;
const ankiDeckName = (title) => String(title || "Untitled").replace(/[\r\n]+/g, " ").replace(/::/g, "-").trim() || "Untitled";

// Export this deck as an Anki-importable CSV (Anki: File → Import → map the two
// columns to Front / Back). The #directives pre-configure Anki's importer.
function exportAnki() {
  const n = state.current;
  const cards = n.flashcards || [];
  if (!cards.length) { toast("No flashcards to export yet.", "error"); return; }
  const body = cards.map((c) => `${ankiEsc(c.front)},${ankiEsc(c.back)}`).join("\n");
  const content = `#separator:Comma\n#html:false\n#deck:${ankiDeckName(n.title)}\n${body}\n`;
  downloadText(content, safeName(n.title) + "-anki.csv", "text/csv");
  toast(`Exported ${cards.length} card${cards.length === 1 ? "" : "s"} for Anki ✓`, "success");
}

// Export EVERY note's deck into one CSV; each note becomes a sub-deck under
// "Recall" via Anki's deck-column directive.
async function exportAnkiAll() {
  const notes = state.notes || [];
  if (!notes.length) { toast("No notes to export.", "error"); return; }
  busy(true, "Gathering your decks…");
  try {
    const fulls = await Promise.all(notes.map((m) => getNote(m.id).catch(() => null)));
    const rows = [];
    let total = 0, decks = 0;
    fulls.forEach((full, k) => {
      if (!full) return;
      const cards = full.flashcards || [];
      if (!cards.length) return;
      decks++;
      const deck = "Recall::" + ankiDeckName(full.title || notes[k].title);
      cards.forEach((c) => { rows.push(`${ankiEsc(deck)},${ankiEsc(c.front)},${ankiEsc(c.back)}`); total++; });
    });
    if (!rows.length) { toast("None of your notes have flashcards yet.", "error"); return; }
    const content = `#separator:Comma\n#html:false\n#notetype:Basic\n#deck column:1\n${rows.join("\n")}\n`;
    downloadText(content, "recall-all-anki.csv", "text/csv");
    toast(`Exported ${total} cards from ${decks} deck${decks === 1 ? "" : "s"} ✓`, "success");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}
// Rate the current card (spaced repetition): raises/lowers its mastery level,
// persists it, and moves on. Weak cards float to the front next session.
function rateCard(rate) {
  const n = state.current;
  const cards = n.flashcards || [];
  if (!cards.length) return;
  const order = state.fc.order.length ? state.fc.order : cards.map((_, i) => i);
  const idx = order[state.fc.i];
  const { cur, nextLvl } = applyCardGrade(n.id, idx, rate); // updates mastery + SR schedule
  if (cur < SRS_MASTERED && nextLvl >= SRS_MASTERED) award(2); // first time this card is mastered
  state.fc.i = (state.fc.i + 1) % cards.length;
  state.fc.flipped = false;
  renderNotePanel();
}
async function generateFlashcards() {
  const n = state.current;
  busy(true, "Making flashcards…");
  try {
    const result = await aiGenerate("flashcards", { source: n.notes_md || n.transcript, difficulty: getDifficulty(), count: getCount("flashcards", 10), context: getFocus(n.id, "flashcards"), field: getField(n.id) });
    const cards = (Array.isArray(result) ? result : []).filter((c) => c && c.front && c.back);
    if (!cards.length) throw new Error("No cards were generated. Try again.");
    await patchNote({ flashcards: cards });
    resetCardMemory(n.id); // fresh deck — reset mastery + schedule
    setFcCount(n.id, cards.length);
    state.fc = { order: cards.map((_, i) => i), i: 0, flipped: false };
    renderNotePanel();
    updateDueBadge();
    award(6); markTool("flashcards");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Quiz tab. A quiz is mostly multiple-choice but may also include a few written
// questions (short/long) that are answered in text or with a photo of your work
// and marked by Gemini on submit — MCQ-only quizzes behave exactly as before.
const QUIZ_FOCUS_PH = "Tell the quiz what to focus on — e.g. “Only chapter 3; test dates and names, not definitions; add questions on the causes of the Revolution.”";
// qIsMcq / qIsWritten / quizOutcome are imported from ./quiz-logic.js (shared with the test).

// Just the question cards + score card (the part that updates when you answer).
// Kept separate from the panel so answering re-renders ONLY this, leaving the
// quiz-tutor chat (and any text you've typed / reply in flight) untouched.
function quizCardsHTML() {
  const quiz = state.current.quiz || [];
  const answered = state.quiz.answers;
  // MCQ-only. (Written questions live in the Test tool; render only MCQs here,
  // keeping original indices so any legacy stored quiz still works.)
  const { total, done, score } = quizOutcome(quiz, answered);

  const cards = quiz.map((q, qi) => {
    if (!qIsMcq(q)) return "";
    const sel = answered[qi];
    const opts = q.options.map((opt, oi) => {
      let cls = "q-opt", tick = String.fromCharCode(65 + oi);
      if (sel !== undefined) {
        if (oi === q.answer) { cls += " correct"; tick = "✓"; }
        else if (oi === sel) { cls += " wrong"; tick = "✕"; }
      }
      return `<button class="${cls}" data-q="${qi}" data-o="${oi}" ${sel !== undefined ? "disabled" : ""}>
        <span class="tick">${tick}</span><span>${escapeHtml(mathify(opt))}</span></button>`;
    }).join("");
    const explain = sel !== undefined
      ? `<div class="q-explain ${sel === q.answer ? "ok" : "no"}">
          <div>${q.explanation ? `${sel === q.answer ? "✓ Correct. " : "✗ "}${escapeHtml(mathify(q.explanation))}` : (sel === q.answer ? "✓ Correct." : "✗ Not quite.")}</div>
          <button class="btn btn-ghost btn-sm q-why" data-q="${qi}">💡 Explain in detail</button>
        </div>` : "";
    return `<div class="q-card"><div class="q">${qi + 1}. ${escapeHtml(mathify(q.question))}</div><div class="q-opts">${opts}</div>${explain}</div>`;
  }).join("");

  const scoreCard = done
    ? `<div class="quiz-score"><div class="num">${score}/${total}</div>
        <p style="color:var(--text-2);margin:6px 0 14px">${score === total ? "Perfect! 🎉" : score >= total * 0.7 ? "Nicely done." : "Keep studying — review the explanations above."}</p>
        <button class="btn btn-primary btn-sm" id="quiz-retake">↻ Retake</button></div>`
    : "";
  return cards + scoreCard;
}

function quizTabHTML() {
  const quiz = state.current.quiz || [];
  if (quiz.length === 0) {
    return toolsBar("quiz") + focusBoxHTML("quiz", QUIZ_FOCUS_PH)
      + genCTA("❓", "No quiz yet", "Generate a practice quiz from your notes.", "gen-quiz", "Generate quiz");
  }
  return toolsBar("quiz") + focusBoxHTML("quiz", QUIZ_FOCUS_PH) + `<div class="panel quiz">
      <div id="quiz-hist">${quizHistLine(state.current.id)}</div>
      <div id="quiz-cards">${quizCardsHTML()}</div>
      <div style="text-align:center;margin-top:10px"><button class="btn btn-outline btn-sm" id="regen-quiz">↻ New quiz</button></div>
    </div>` + quizChatHTML();
}

// A quiz tutor chat: discuss the questions and your answers, ask why something's
// right, or ask for more practice. In-memory for the session; knows the quiz +
// your answers + the note material + your focus text.
function quizChatHTML() {
  const msgs = state.quizChat && state.quizChat.length
    ? state.quizChat.map(quizChatMsgHTML).join("")
    : `<div class="chat-empty">Ask about any question or your answers — “Why is Q3 B?”, “Explain the ones I got wrong”, or “Give me 3 harder questions on this.”</div>`;
  return `<div class="panel quiz-chat">
    <div class="quiz-chat-h">💬 Quiz tutor</div>
    <div class="chat-scroll" id="quizchat-scroll">${msgs}</div>
    <form class="chat-form" id="quizchat-form">
      <input class="input" id="quizchat-input" placeholder="Ask about the quiz, or add context…" autocomplete="off" />
      <button class="btn btn-primary" type="submit" aria-label="Send">↑</button>
    </form>
  </div>`;
}
function quizChatMsgHTML(m) {
  return `<div class="msg ${m.role}">${m.role === "assistant" ? `<div class="prose">${mdToHtml(m.content)}</div>` : escapeHtml(m.content)}</div>`;
}
// A compact history strip of past attempts on this quiz (persisted per device).
function quizHistLine(id) {
  const h = getQuizHist(id);
  if (!h.length) return "";
  const best = h.reduce((b, a) => (a.total && a.score / a.total >= (b.total ? b.score / b.total : -1)) ? a : b, h[0]);
  const chips = h.slice(-6).map((a) => `<span class="qh-chip">${a.score}/${a.total}</span>`).join("");
  return `<div class="quiz-hist"><span class="qh-label">Best ${best.score}/${best.total} · ${h.length} attempt${h.length === 1 ? "" : "s"}</span><div class="qh-chips">${chips}</div></div>`;
}
// Wire just the cards region (#quiz-cards): option clicks + "explain" + retake.
// Re-called after each partial refresh.
function wireQuizCards() {
  $$("#quiz-cards .q-opt").forEach((b) => (b.onclick = () => onQuizOptionClick(+b.dataset.q, +b.dataset.o)));
  $$("#quiz-cards .q-why").forEach((b) => (b.onclick = () => explainQuizQuestion(+b.dataset.q)));
  const rt = $("#quiz-retake"); if (rt) rt.onclick = () => { state.quiz = { answers: {} }; refreshQuizCards(); };
}
// Re-render ONLY the cards + score (and refresh the history strip) — never the
// quiz-tutor chat below it.
function refreshQuizCards() {
  const c = $("#quiz-cards"); if (!c) return;
  c.innerHTML = quizCardsHTML();
  wireQuizCards();
  typesetMath(c);
  const h = $("#quiz-hist"); if (h) h.innerHTML = quizHistLine(state.current.id);
}
function onQuizOptionClick(qi, oi) {
  if (state.quiz.answers[qi] !== undefined) return; // already answered
  state.quiz.answers[qi] = oi;
  const { total, done, score } = quizOutcome(state.current.quiz || [], state.quiz.answers);
  if (done) pushQuizHist(state.current.id, score, total); // record before refresh so the strip shows it
  refreshQuizCards();
  if (done) {
    if (score / total >= 0.7) confetti();
    award(4 + score * 2);
    if (score === total) celebrate("quiz-ace");
  }
}
function wireQuiz() {
  $$(".diff-opt").forEach((b) => (b.onclick = () => { setDifficulty(b.dataset.diff); renderNotePanel(); }));
  $$(".num-opt").forEach((b) => (b.onclick = () => { setCount(b.dataset.kind, +b.dataset.count); renderNotePanel(); }));
  // (The focus box is wired centrally in renderNotePanel via wireFocusBoxes.)
  const g = $("#gen-quiz"); if (g) { g.onclick = () => generateQuiz(); return; }
  wireQuizCards();
  const rq = $("#regen-quiz"); if (rq) rq.onclick = () => generateQuiz();

  const qcf = $("#quizchat-form");
  if (qcf) {
    qcf.onsubmit = onQuizChatSubmit;
    const sc = $("#quizchat-scroll"); if (sc) sc.scrollTop = sc.scrollHeight;
  }
}

// Build the context the quiz tutor sees: the note material, every question with
// its options / correct answer / the student's pick, and the student's focus.
function buildQuizChatContext() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").slice(0, 12000);
  const quiz = n.quiz || [];
  const ans = (state.quiz && state.quiz.answers) || {};
  const L = (i) => String.fromCharCode(65 + i);
  const qText = quiz.map((q, i) => {
    if (qIsWritten(q)) {
      const typed = typeof ans[i] === "string" && ans[i].trim() ? ans[i] : "(not answered)";
      return `Q${i + 1}. ${q.question}\n   (written answer)\n   Model answer: ${q.model || "—"}\n   Student wrote: ${typed}`;
    }
    const chosen = ans[i] !== undefined ? `${L(ans[i])}) ${q.options[ans[i]]}` : "(not answered)";
    const opts = q.options.map((o, oi) => `${L(oi)}) ${o}`).join("   ");
    return `Q${i + 1}. ${q.question}\n   Options: ${opts}\n   Correct: ${L(q.answer)}) ${q.options[q.answer]}\n   Student chose: ${chosen}${q.explanation ? `\n   Explanation: ${q.explanation}` : ""}`;
  }).join("\n\n");
  const focus = getFocus(n.id, "quiz");
  return `STUDY MATERIAL:\n${material}\n\nTHE QUIZ:\n${qText || "(no questions yet)"}${focus ? `\n\nSTUDENT'S STATED FOCUS: ${focus}` : ""}`;
}

async function onQuizChatSubmit(e) {
  e.preventDefault();
  const input = $("#quizchat-input");
  const q = (input?.value || "").trim();
  if (!q || quizChatBusy) return;
  const scroll = $("#quizchat-scroll");
  if (!scroll) return;
  quizChatBusy = true;
  input.value = "";
  if (!state.quizChat.length) scroll.innerHTML = ""; // drop the empty-state hint
  const userMsg = { role: "user", content: q };
  state.quizChat.push(userMsg);
  scroll.insertAdjacentHTML("beforeend", quizChatMsgHTML(userMsg));
  scroll.insertAdjacentHTML("beforeend", `<div class="msg assistant" id="qc-pending"><div class="spinner"></div></div>`);
  scroll.scrollTop = scroll.scrollHeight;
  try {
    const history = state.quizChat.slice(0, -1).slice(-10);
    const answer = await aiGenerate("quizchat", { context: buildQuizChatContext(), history, question: q });
    $("#qc-pending")?.remove();
    const aMsg = { role: "assistant", content: answer };
    state.quizChat.push(aMsg);
    scroll.insertAdjacentHTML("beforeend", quizChatMsgHTML(aMsg));
    typesetMath(scroll);
    scroll.scrollTop = scroll.scrollHeight;
  } catch (err) {
    $("#qc-pending")?.remove();
    toast(err.message, "error");
  } finally { quizChatBusy = false; }
}
async function generateQuiz() {
  const n = state.current;
  busy(true, "Writing quiz questions…");
  try {
    const result = await aiGenerate("quiz", { source: n.notes_md || n.transcript, difficulty: getDifficulty(), count: getCount("quiz", 8), context: getFocus(n.id, "quiz"), field: getField(n.id) });
    const quiz = (Array.isArray(result) ? result : []).filter(
      (q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2
        && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length);
    if (!quiz.length) throw new Error("No questions were generated. Try again.");
    await patchNote({ quiz });
    state.quiz = { answers: {} };
    renderNotePanel();
    award(6); markTool("quiz");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Test tab ─────────────────────────────────────────────────────────────────
// A mixed-format practice paper (multiple-choice + true/false + written short &
// long answers). Objective questions are marked locally; the written answers are
// sent to Gemini, which marks them like a teacher (marks + per-answer feedback +
// a model answer). Stored per-device in localStorage, so no DB migration needed.
const getTestLS = (id) => { try { const s = localStorage.getItem("recall_test_" + id); return s ? JSON.parse(s) : null; } catch { return null; } };
const setTestLS = (id, obj) => { try { localStorage.setItem("recall_test_" + id, JSON.stringify(obj)); } catch {} };

const TEST_IMG_MAX = 4; // photos per written answer
const qPoints = (q) => Math.max(1, parseInt(q && q.points, 10) || (q && q.type === "long" ? 5 : q && q.type === "short" ? 2 : 1));
const testMaxMarks = (qs) => qs.reduce((s, q) => s + qPoints(q), 0);
const testImgs = (qi) => (state.testImages && state.testImages[qi]) || [];
function isAnswered(q, qi, answers) {
  if (q.type === "mcq" || q.type === "truefalse") return Number.isInteger(answers[qi]);
  const a = answers[qi];
  return (typeof a === "string" && a.trim().length > 0) || testImgs(qi).length > 0;
}
// Validate + normalise the model's test (true/false becomes a 2-option MCQ).
function normalizeTest(arr) {
  const out = [];
  for (const q of (arr || [])) {
    if (!q || typeof q.question !== "string" || !q.question.trim()) continue;
    const type = ["mcq", "truefalse", "short", "long"].includes(q.type)
      ? q.type : (Array.isArray(q.options) ? "mcq" : "short");
    if (type === "truefalse") {
      const ans = (q.answer === true || q.answer === "true" || q.answer === 0) ? 0 : 1;
      out.push({ type, question: q.question, options: ["True", "False"], answer: ans, points: qPoints(q) });
    } else if (type === "mcq") {
      if (!Array.isArray(q.options) || q.options.length < 2) continue;
      let a = Number.isInteger(q.answer) ? q.answer : 0;
      if (a < 0 || a >= q.options.length) a = 0;
      out.push({ type, question: q.question, options: q.options.map(String), answer: a, points: qPoints(q) });
    } else {
      out.push({ type, question: q.question, model: typeof q.model === "string" ? q.model : "", points: qPoints(q) });
    }
  }
  return out;
}

const TEST_FOCUS_PH = "Tell the test what to cover — e.g. “chapter 3 only”, “more written questions than multiple-choice”, “test applying the formulas, not just definitions”.";
function testTabHTML() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) {
    return genCTA("📝", "Nothing to test yet", "Generate notes first, then sit a mixed practice test on them.", "gen-notes-test", "Go to Notes");
  }
  const t = state.test;
  if (!t || !Array.isArray(t.questions) || !t.questions.length) {
    return toolsBar("test") + focusBoxHTML("test", TEST_FOCUS_PH)
      + genCTA("📝", "No test yet", "Gemini writes you a mixed practice paper — multiple-choice, true/false and written questions — then marks your written answers like a teacher.", "gen-test", "Make a practice test");
  }
  const questions = t.questions;
  const answers = t.answers || {};
  const result = t.result || null;

  const cards = questions.map((q, qi) => testQuestionHTML(q, qi, answers, result)).join("");

  let head;
  if (result) {
    const pct = result.max ? Math.round((result.awarded / result.max) * 100) : 0;
    const ring = pct >= 80 ? "var(--good)" : pct >= 50 ? "var(--accent-2)" : "var(--bad)";
    head = `<div class="test-score">
      <div class="score-ring" style="--val:${pct};--ring:${ring}"><span>${pct}<small>%</small></span></div>
      <div class="test-score-tx">
        <div class="test-score-mk">${result.awarded} / ${result.max} marks</div>
        ${result.overall ? `<p>${escapeHtml(mathify(result.overall))}</p>` : ""}
      </div></div>`;
  } else {
    const done = questions.filter((q, i) => isAnswered(q, i, answers)).length;
    head = `<div class="test-head-row"><span class="test-progress">${done} / ${questions.length} answered · ${testMaxMarks(questions)} marks total</span></div>`;
  }

  const action = result
    ? `<div class="test-actions"><button class="btn btn-outline btn-sm" id="test-retake">↻ Retake this test</button><button class="btn btn-outline btn-sm" id="test-new">✦ New test</button></div>`
    : `<div class="test-submit"><button class="btn btn-primary" id="test-submit">✓ Submit for marking</button></div>`;

  return toolsBar("test") + focusBoxHTML("test", TEST_FOCUS_PH)
    + `<div class="panel test">${head}${cards}${action}</div>`;
}

// Shared written-answer UI (used by Test questions and the quiz's written ones).
// `prefix` namespaces the control classes so each tab wires its own handlers.
function writtenInputHTML(qi, type, textVal, imgs, prefix) {
  const full = imgs.length >= TEST_IMG_MAX;
  const field = type === "long"
    ? `<textarea class="input ${prefix}-textarea" data-q="${qi}" placeholder="Write your answer… (or attach a photo of your work)">${escapeHtml(textVal || "")}</textarea>`
    : `<input class="input ${prefix}-input" data-q="${qi}" placeholder="Your answer… (or attach a photo)" value="${escapeHtml(textVal || "")}" />`;
  const thumbs = imgs.length
    ? `<div class="test-imgs">${imgs.map((im, ii) => `<div class="test-imgthumb"><img src="${im.url}" alt="" /><button class="${prefix}-imgrm" data-q="${qi}" data-ii="${ii}" title="Remove" aria-label="Remove">✕</button></div>`).join("")}</div>`
    : "";
  const attach = `<div class="test-attach">
    <input type="file" class="${prefix}-file" data-q="${qi}" accept="image/*" multiple hidden />
    <span class="test-attach-lbl">Photo of your work:</span>
    <button class="btn btn-outline btn-sm ${prefix}-cam" data-q="${qi}" ${full ? "disabled" : ""}>📸 Camera</button>
    <button class="btn btn-outline btn-sm ${prefix}-upload" data-q="${qi}" ${full ? "disabled" : ""}>🖼 Upload</button>
    ${imgs.length ? `<span class="test-attach-n">${imgs.length}/${TEST_IMG_MAX}</span>` : ""}
  </div>`;
  return field + attach + thumbs;
}
function writtenGradedHTML(textVal, imgs, r, model) {
  const has = typeof textVal === "string" && textVal.trim();
  const imgHtml = imgs.length ? `<div class="test-imgs">${imgs.map((im) => `<div class="test-imgthumb"><img src="${im.url}" alt="" /></div>`).join("")}</div>` : "";
  const blankLabel = r.hadImage ? "<em>(answered with a photo)</em>" : "<em>(left blank)</em>";
  let h = `<div class="test-ans ${r.verdict}"><span class="test-ans-lbl">Your answer</span><div>${has ? escapeHtml(mathify(textVal)) : (imgs.length ? "" : blankLabel)}</div>${imgHtml}</div>`;
  if (r.feedback) h += `<div class="test-fb"><strong>Feedback:</strong> ${escapeHtml(mathify(r.feedback))}</div>`;
  if (model) h += `<details class="test-model"><summary>Model answer</summary><div class="prose">${mdToHtml(mathify(model))}</div></details>`;
  return h;
}

const TEST_TYPE_LABEL = { mcq: "Multiple choice", truefalse: "True / false", short: "Short answer", long: "Long answer" };
function testQuestionHTML(q, qi, answers, result) {
  const pts = qPoints(q);
  const r = result ? (result.perQuestion && result.perQuestion[qi]) || null : null;
  const badge = r
    ? `<span class="test-mark ${r.verdict}">${r.awarded}/${pts}</span>`
    : `<span class="test-pts">${pts} mark${pts === 1 ? "" : "s"}</span>`;
  const head = `<div class="test-q-head"><span class="test-type">${TEST_TYPE_LABEL[q.type] || ""}</span>${badge}</div>
    <div class="q">${qi + 1}. ${escapeHtml(mathify(q.question))}</div>`;

  let body = "";
  if (q.type === "mcq" || q.type === "truefalse") {
    body = `<div class="q-opts">${(q.options || []).map((opt, oi) => {
      let cls = "q-opt", tick = q.type === "truefalse" ? "" : String.fromCharCode(65 + oi), dis = "";
      if (r) {
        dis = "disabled";
        if (oi === q.answer) { cls += " correct"; tick = "✓"; }
        else if (oi === answers[qi]) { cls += " wrong"; tick = "✕"; }
      } else if (answers[qi] === oi) { cls += " selected"; }
      return `<button class="${cls}" data-q="${qi}" data-o="${oi}" ${dis}><span class="tick">${tick}</span><span>${escapeHtml(mathify(opt))}</span></button>`;
    }).join("")}</div>`;
  } else if (!r) {
    body = writtenInputHTML(qi, q.type, answers[qi], testImgs(qi), "test");
  } else {
    body = writtenGradedHTML(answers[qi], testImgs(qi), r, q.model);
  }
  return `<div class="test-q">${head}${body}</div>`;
}

// Update the "X / N answered" counter in place (no re-render).
function updateTestProgress() {
  const el = $(".test-progress");
  const t = state.test;
  if (!el || !t || !Array.isArray(t.questions)) return;
  const qs = t.questions, answers = t.answers || {};
  const done = qs.filter((q, i) => isAnswered(q, i, answers)).length;
  el.textContent = `${done} / ${qs.length} answered · ${testMaxMarks(qs)} marks total`;
}
function wireTest() {
  $$(".diff-opt").forEach((b) => (b.onclick = () => { setDifficulty(b.dataset.diff); renderNotePanel(); }));
  $$(".num-opt").forEach((b) => (b.onclick = () => { setCount(b.dataset.kind, +b.dataset.count); renderNotePanel(); }));
  const gN = $("#gen-notes-test"); if (gN) { gN.onclick = () => { state.noteTab = "notes"; renderNotePanel(); syncTabActive(); }; return; }
  const g = $("#gen-test"); if (g) { g.onclick = () => generateTest(); return; }

  const t = state.test;
  const graded = t && t.result;
  if (t && !graded) {
    $$(".test .q-opt").forEach((b) => (b.onclick = () => {
      const qi = +b.dataset.q, oi = +b.dataset.o;
      state.test.answers[qi] = oi;
      setTestLS(state.current.id, state.test);
      // Toggle the highlight on just this question — no full re-render, so any
      // written answer you're typing keeps its focus and text.
      const card = b.closest(".test-q");
      if (card) card.querySelectorAll(".q-opt").forEach((o) => o.classList.toggle("selected", +o.dataset.o === oi));
      updateTestProgress();
    }));
    $$(".test-input, .test-textarea").forEach((el) => {
      el.oninput = () => { state.test.answers[+el.dataset.q] = el.value; setTestLS(state.current.id, state.test); updateTestProgress(); };
    });
    $$(".test-cam").forEach((b) => (b.onclick = () => openCamera(testCamTarget(+b.dataset.q))));
    $$(".test-upload").forEach((b) => (b.onclick = () => { const fi = b.parentElement.querySelector(".test-file"); if (fi) fi.click(); }));
    $$(".test-file").forEach((fi) => (fi.onchange = () => { addTestImages(+fi.dataset.q, fi.files); fi.value = ""; }));
    $$(".test-imgrm").forEach((b) => (b.onclick = () => {
      const qi = +b.dataset.q, ii = +b.dataset.ii;
      if (state.testImages[qi]) { state.testImages[qi].splice(ii, 1); renderNotePanel(); }
    }));
    const sub = $("#test-submit"); if (sub) sub.onclick = submitTest;
  }
  const rt = $("#test-retake"); if (rt) rt.onclick = () => { state.test.result = null; state.test.answers = {}; state.testImages = {}; setTestLS(state.current.id, state.test); renderNotePanel(); };
  const nw = $("#test-new"); if (nw) nw.onclick = () => generateTest();
}

async function generateTest() {
  const n = state.current;
  busy(true, "Setting your practice test…");
  try {
    const result = await aiGenerate("test", { source: n.notes_md || n.transcript, difficulty: getDifficulty(), count: getCount("test", 8), context: getFocus(n.id, "test"), field: getField(n.id) });
    const questions = normalizeTest(Array.isArray(result) ? result : []);
    if (!questions.length) throw new Error("No test was generated. Try again.");
    state.test = { questions, answers: {}, result: null };
    state.testImages = {};
    setTestLS(n.id, state.test);
    renderNotePanel();
    award(6); markTool("test");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Per-written-answer photos — shared by Test and the quiz's written questions.
// `store` is the answer→photos map (currently state.testImages).
function answerCamTarget(store, qi) {
  return {
    add: async (file) => { const { data, url } = await resizeImage(file); if (!store[qi]) store[qi] = []; store[qi].push({ mime: "image/jpeg", data, url }); },
    count: () => (store[qi] || []).length,
    max: TEST_IMG_MAX,
    done: () => renderNotePanel(),
  };
}
async function addAnswerImages(store, qi, fileList) {
  const files = [...(fileList || [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  if (!store[qi]) store[qi] = [];
  const room = TEST_IMG_MAX - store[qi].length;
  if (room <= 0) { toast(`Up to ${TEST_IMG_MAX} photos per answer.`, "error"); return; }
  busy(true, "Adding photo…");
  try {
    for (const f of files.slice(0, room)) { const { data, url } = await resizeImage(f); store[qi].push({ mime: "image/jpeg", data, url }); }
    renderNotePanel();
  } catch { toast("Couldn't add that image.", "error"); } finally { busy(false); }
}
const testCamTarget = (qi) => answerCamTarget(state.testImages, qi);
const addTestImages = (qi, fileList) => addAnswerImages(state.testImages, qi, fileList);

async function submitTest() {
  const t = state.test;
  if (!t || !Array.isArray(t.questions)) return;
  const qs = t.questions, answers = t.answers || {};
  const blank = qs.filter((q, i) => !isAnswered(q, i, answers)).length;
  if (blank && !window.confirm(`${blank} question${blank === 1 ? " is" : "s are"} unanswered. Submit for marking anyway?`)) return;

  // Mark objective questions locally; collect written ones for Gemini.
  const perQuestion = {};
  const written = [];
  qs.forEach((q, i) => {
    const pts = qPoints(q);
    if (q.type === "mcq" || q.type === "truefalse") {
      const ok = answers[i] === q.answer;
      perQuestion[i] = { awarded: ok ? pts : 0, max: pts, verdict: ok ? "correct" : "incorrect",
        feedback: ok ? "Correct." : `The correct answer is ${q.type === "truefalse" ? (q.options[q.answer]) : String.fromCharCode(65 + q.answer)}.` };
    } else {
      written.push({ i, question: q.question, model: q.model || "", points: pts, answer: typeof answers[i] === "string" ? answers[i] : "", images: testImgs(i) });
    }
  });

  busy(true, written.length ? "Marking your test…" : "Marking…");
  try {
    let overall = "";
    if (written.length) {
      const graded = await aiGenerate("testgrade", { items: written, source: state.current.notes_md || state.current.transcript });
      const gitems = (graded && Array.isArray(graded.items)) ? graded.items : [];
      if (graded && typeof graded.overall === "string") overall = graded.overall;
      const byIdx = new Map(gitems.map((it) => [Number(it.i), it]));
      for (const w of written) {
        const gg = byIdx.get(w.i) || {};
        const awarded = Math.max(0, Math.min(w.points, parseInt(gg.awarded, 10) || 0));
        const verdict = ["correct", "partial", "incorrect"].includes(gg.verdict)
          ? gg.verdict : (awarded >= w.points ? "correct" : awarded > 0 ? "partial" : "incorrect");
        perQuestion[w.i] = { awarded, max: w.points, verdict, feedback: typeof gg.feedback === "string" ? gg.feedback : "", hadImage: (w.images && w.images.length) > 0 };
      }
    }
    const awarded = qs.reduce((s, q, i) => s + (perQuestion[i] ? perQuestion[i].awarded : 0), 0);
    const max = testMaxMarks(qs);
    state.test.result = { awarded, max, perQuestion, overall };
    setTestLS(state.current.id, state.test);
    renderNotePanel();
    const pct = max ? awarded / max : 0;
    if (pct >= 0.7) confetti();
    award(6 + Math.round(pct * 10)); markTool("test");
    $(".test-score")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Teach-back tab (Feynman technique)
function teachTabHTML() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) {
    return genCTA("🧑‍🏫", "Nothing to teach yet", "Generate notes first, then explain them back in your own words.", "gen-notes-teach", "Go to Notes");
  }
  return `<div class="panel teach">
    <p style="color:var(--text-2);margin-bottom:14px">Explain <strong>${escapeHtml(n.title)}</strong> in your own words — like you're teaching a friend. Retrieving it from memory is what makes it stick; then I'll score your understanding and show your gaps.</p>
    <div style="position:relative">
      <textarea class="input" id="feynman-input" style="min-height:170px" placeholder="Start explaining in your own words… (or tap the mic to speak)">${escapeHtml(state.feynmanText || "")}</textarea>
      <button class="btn btn-icon btn-ghost" id="feynman-mic" title="Speak your explanation" aria-label="Speak" style="position:absolute;right:10px;bottom:10px">🎤</button>
    </div>
    <div style="display:flex;justify-content:flex-end;margin-top:12px">
      <button class="btn btn-primary" id="feynman-grade">Grade my understanding</button>
    </div>
    <div id="feynman-result">${state.feynman ? feynmanResultHTML(state.feynman) : ""}</div>
  </div>`;
}

function feynmanResultHTML(r) {
  const score = Math.max(0, Math.min(100, Math.round(Number(r.score) || 0)));
  const ring = score >= 80 ? "var(--good)" : score >= 50 ? "var(--accent-2)" : "var(--bad)";
  const verdict = score >= 80 ? "Strong understanding 🎉" : score >= 50 ? "Getting there — mind the gaps." : "Worth another pass.";
  const block = (title, arr, cls) =>
    (arr && arr.length) ? `<div class="teach-block"><div class="teach-h ${cls}">${title}</div><ul>${arr.map((x) => `<li>${escapeHtml(String(x))}</li>`).join("")}</ul></div>` : "";
  return `<div class="teach-result">
    <div class="score-ring" style="--val:${score};--ring:${ring}"><span>${score}<small>%</small></span></div>
    <p style="text-align:center;color:var(--text-2);margin:-4px 0 16px">${verdict}</p>
    <div class="teach-cols">
      ${block("✓ You nailed", r.nailed, "good")}
      ${block("△ Gaps to review", r.gaps, "warn")}
      ${block("✗ Misconceptions", r.misconceptions, "bad")}
    </div>
    ${r.tip ? `<div class="teach-tip">💡 ${escapeHtml(String(r.tip))}</div>` : ""}
  </div>`;
}

function wireTeach() {
  const g = $("#gen-notes-teach");
  if (g) { g.onclick = () => { state.noteTab = "notes"; renderNotePanel(); syncTabActive(); }; return; }
  const ta = $("#feynman-input");
  if (ta) ta.oninput = () => { state.feynmanText = ta.value; };
  const mic = $("#feynman-mic");
  if (mic) mic.onclick = () => dictateInto(ta, mic);
  const grade = $("#feynman-grade");
  if (grade) grade.onclick = gradeFeynman;
}

async function gradeFeynman() {
  const ta = $("#feynman-input");
  const explanation = (ta?.value || "").trim();
  if (explanation.length < 15) { toast("Write a bit more of your explanation first.", "error"); return; }
  state.feynmanText = explanation;
  stopDictation();
  busy(true, "Grading your understanding…");
  try {
    const r = await aiGenerate("feynman", { context: state.current.notes_md || state.current.transcript, explanation });
    state.feynman = r;
    renderNotePanel();
    const sc = Number(r.score) || 0;
    if (sc >= 80) confetti();
    award(4 + Math.round(sc / 10)); markTool("teach");
    if (sc >= 90) celebrate("teach-master");
    $("#feynman-result")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Voice dictation into a textarea (independent of the capture recorder).
function dictateInto(ta, btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast("Voice input isn't supported in this browser.", "error"); return; }
  if (dictation) { stopDictation(); btn.classList.remove("recording"); return; }
  dictation = new SR();
  dictation.continuous = true;
  dictation.interimResults = false;
  dictation.lang = "en-US";
  dictation.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) {
        const t = e.results[i][0].transcript.trim();
        ta.value += (ta.value && !ta.value.endsWith(" ") ? " " : "") + t;
        state.feynmanText = ta.value;
      }
    }
  };
  dictation.onend = () => { if (dictation) { try { dictation.start(); } catch {} } };
  dictation.onerror = () => { stopDictation(); btn.classList.remove("recording"); };
  try { dictation.start(); btn.classList.add("recording"); }
  catch { toast("Couldn't start the mic.", "error"); }
}

function stopDictation() {
  if (dictation) { try { dictation.stop(); } catch {} dictation = null; }
}

// Podcast tab (AI script + browser text-to-speech "audio overview")
const getPodcastLS = (id) => { try { const s = localStorage.getItem("recall_podcast_" + id); return s ? JSON.parse(s) : null; } catch { return null; } };
const setPodcastLS = (id, script) => { try { localStorage.setItem("recall_podcast_" + id, JSON.stringify(script)); } catch {} };
const HOSTS = { A: "Alex", B: "Sam" };

const POD_FOCUS_PH = "Steer the episode — e.g. “focus on the experiments”, “explain it simply for a beginner”, “spend more time on causes”.";
function podcastTabHTML() {
  const n = state.current;
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) return genCTA("🎧", "Nothing to narrate yet", "Generate notes first, then turn them into a listen-along podcast.", "gen-notes-pod", "Go to Notes");
  const script = state.podcastScript;
  if (!script) return focusBoxHTML("podcast", POD_FOCUS_PH) + genCTA("🎙️", "Podcast mode", "Turn this note into a fun audio overview — two hosts chatting through the key ideas, read aloud so you can study hands-free.", "gen-podcast", "Generate podcast");

  const supported = "speechSynthesis" in window;
  const lines = script.map((t, i) =>
    `<div class="pod-line ${t.speaker === "B" ? "b" : "a"}" data-idx="${i}"><span class="pod-who">${HOSTS[t.speaker] || HOSTS.A}</span><span class="pod-text">${escapeHtml(t.text)}</span></div>`).join("");
  const picks = pickVoices();
  const voices = allEnglishVoices();
  const vopts = (curName) => voices.map((v) =>
    `<option value="${escapeHtml(v.name)}"${v.name === curName ? " selected" : ""}>${escapeHtml(v.name.replace(/\(.*?\)/g, "").trim() || v.name)}${v.localService === false ? " · online" : ""}</option>`).join("");
  const voiceRow = (supported && voices.length)
    ? `<div class="pod-voices">
        <label>🔊 Alex<select id="voice-a">${vopts(picks.a && picks.a.name)}</select></label>
        <label>Sam<select id="voice-b">${vopts(picks.b && picks.b.name)}</select></label>
      </div>` : "";
  const vol = Math.round(getPodVolume() * 100);
  const mins = getPodMinutes();
  const minOpts = [2, 3, 5, 8, 10].map((m) => `<option value="${m}"${m === mins ? " selected" : ""}>${m} min</option>`).join("");
  const player = supported
    ? `<div class="pod-player">
        <button class="btn btn-primary btn-icon" id="pod-play" aria-label="Play">▶</button>
        <button class="btn btn-ghost btn-icon" id="pod-stop" aria-label="Stop">■</button>
        <label class="pod-rate">Speed
          <select id="pod-rate"><option value="0.8">0.8×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option></select>
        </label>
        <label class="pod-vol" title="Volume">🔊<input type="range" id="pod-vol" min="0" max="100" value="${vol}" aria-label="Volume"></label>
        <label class="pod-rate" title="Applies when you make a new script">Length
          <select id="pod-minutes">${minOpts}</select>
        </label>
        <button class="btn btn-outline btn-sm" id="regen-pod" style="margin-left:auto">↻ New script</button>
      </div>`
    : `<p style="color:var(--text-2);margin-bottom:12px">Audio playback isn't supported in this browser — here's the script to read:</p>
       <div style="display:flex;gap:10px;align-items:center;justify-content:flex-end;margin-bottom:8px">
         <label class="pod-rate" title="Applies when you make a new script">Length<select id="pod-minutes">${minOpts}</select></label>
         <button class="btn btn-outline btn-sm" id="regen-pod">↻ New script</button>
       </div>`;
  return focusBoxHTML("podcast", POD_FOCUS_PH) + `<div class="panel podcast">${player}${voiceRow}<div class="pod-script" id="pod-script">${lines}</div>
    <p style="color:var(--muted);font-size:.8rem;margin-top:14px;text-align:center">${voices.length ? "Pick the voices you like — then press play. " : "Voices load from your device. "}Tap any line to start from there.</p></div>`;
}

function wirePodcast() {
  const gn = $("#gen-notes-pod"); if (gn) { gn.onclick = () => { state.noteTab = "notes"; renderNotePanel(); syncTabActive(); }; return; }
  const gp = $("#gen-podcast"); if (gp) { gp.onclick = generatePodcast; return; }
  const play = $("#pod-play"); if (play) play.onclick = togglePodcast;
  const stop = $("#pod-stop"); if (stop) stop.onclick = stopPodcast;
  const rate = $("#pod-rate"); if (rate) rate.onchange = () => { ttsState.rate = parseFloat(rate.value) || 1; };
  ttsState.volume = getPodVolume();
  const vol = $("#pod-vol"); if (vol) vol.oninput = () => { ttsState.volume = (parseInt(vol.value, 10) || 0) / 100; setPodVolume(ttsState.volume); };
  const mins = $("#pod-minutes"); if (mins) mins.onchange = () => setPodMinutes(parseInt(mins.value, 10) || 5);
  const rg = $("#regen-pod"); if (rg) rg.onclick = generatePodcast;
  const va = $("#voice-a"); if (va) va.onchange = () => { setSavedVoice("a", va.value); previewVoice(va.value, "Hi, I'm Alex — this is how I'll sound."); };
  const vb = $("#voice-b"); if (vb) vb.onchange = () => { setSavedVoice("b", vb.value); previewVoice(vb.value, "And I'm Sam. Ready when you are."); };
  $$(".pod-line").forEach((el) => (el.onclick = () => startPodcast(+el.dataset.idx)));
}

// Speak a short sample so the user can hear a voice before committing.
function previewVoice(name, text) {
  const synth = window.speechSynthesis; if (!synth) return;
  stopSpeech();
  const u = new SpeechSynthesisUtterance(text);
  const v = voiceByName(name); if (v) u.voice = v;
  u.rate = ttsState.rate || 1;
  u.volume = getPodVolume();
  try { synth.speak(u); } catch {}
}

async function generatePodcast() {
  const n = state.current;
  stopSpeech();
  busy(true, "Recording your podcast…");
  try {
    const raw = await aiGenerate("podcast", { source: n.notes_md || n.transcript, minutes: getPodMinutes(), context: getFocus(n.id, "podcast"), field: getField(n.id) });
    const script = (Array.isArray(raw) ? raw : [])
      .filter((t) => t && t.text)
      .map((t) => ({ speaker: (t.speaker === "B" || /sam|host ?2|b\b/i.test(String(t.speaker))) ? "B" : "A", text: String(t.text) }));
    if (!script.length) throw new Error("Couldn't write a script — try again.");
    state.podcastScript = script;
    setPodcastLS(n.id, script);
    renderNotePanel();
    award(6, ["podcast"]); markTool("podcast");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Specialist tool (the selected field's signature breakdown) ───────────────
function specialistTabHTML() {
  const n = state.current;
  const f = currentField();
  if (!f || !f.tool) {
    return genCTA("✦", "Pick a field first", "Choose a field at the top of this note (next to the subject) to unlock its specialist tool — Clinical case, IRAC brief, Worked problems and more.", "spec-pick", "Choose a field");
  }
  const material = (n.notes_md || n.transcript || "").trim();
  if (!material) return genCTA(f.tool.icon, f.tool.name, "Generate notes first, then build this.", "gen-notes-spec", "Go to Notes");
  const ph = `Anything specific for the ${f.tool.name.toLowerCase()}? (optional)`;
  const saved = getSpecialistLS(n.id, f.id);
  if (!saved) {
    return focusBoxHTML("specialist", ph)
      + genCTA(f.tool.icon, f.tool.name, `A ${f.name} specialist's breakdown of this note, in their own way of thinking.`, "gen-specialist", `Generate ${f.tool.name.toLowerCase()}`);
  }
  return focusBoxHTML("specialist", ph)
    + `<div class="panel"><div class="spec-head">${f.tool.icon} ${escapeHtml(f.tool.name)} · <span>${escapeHtml(f.name)} lens</span></div>
       <div class="prose">${mdToHtml(saved)}</div>
       <div style="margin-top:20px;text-align:center"><button class="btn btn-outline btn-sm" id="regen-specialist">↻ Regenerate</button></div></div>`;
}
function wireSpecialist() {
  const pick = $("#spec-pick"); if (pick) { pick.onclick = () => { const t = $("#field-trigger"); if (t) openFieldPicker(t); }; return; }
  const gn = $("#gen-notes-spec"); if (gn) { gn.onclick = () => { state.noteTab = "notes"; renderNotePanel(); syncTabActive(); }; return; }
  const g = $("#gen-specialist"); if (g) g.onclick = generateSpecialist;
  const rg = $("#regen-specialist"); if (rg) rg.onclick = generateSpecialist;
}
async function generateSpecialist() {
  const n = state.current;
  const f = currentField();
  if (!f || !f.tool) { toast("Pick a field for this note first.", "error"); return; }
  const source = (n.notes_md || n.transcript || "").trim();
  if (!source) { toast("Generate notes first.", "error"); return; }
  busy(true, `Building your ${f.tool.name.toLowerCase()}…`);
  try {
    const md = await aiGenerate("specialist", { source, field: f.id, context: getFocus(n.id, "specialist") });
    if (!md || !md.trim()) throw new Error("Nothing came back — try again.");
    setSpecialistLS(n.id, f.id, md);
    renderNotePanel();
    award(8);
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Text-to-speech engine ────────────────────────────────────────────────────
const allEnglishVoices = () => (window.speechSynthesis?.getVoices() || []).filter((v) => /^en/i.test(v.lang));
const savedVoice = (who) => { try { return localStorage.getItem("recall_voice_" + who) || ""; } catch { return ""; } };
const setSavedVoice = (who, name) => { try { localStorage.setItem("recall_voice_" + who, name || ""); } catch {} };
const voiceByName = (name) => (name ? allEnglishVoices().find((v) => v.name === name) || null : null);

// Score a voice — higher is more natural/pleasant.
function rankVoice(v) {
  const n = v.name.toLowerCase(), l = (v.lang || "").toLowerCase();
  let s = 0;
  if (/natural|neural/.test(n)) s += 60;               // MS "Natural" neural voices
  if (/\bgoogle\b/.test(n)) s += 50;                   // Chrome Google voices
  if (/online/.test(n)) s += 40;
  if (/premium|enhanced|siri/.test(n)) s += 30;
  if (v.localService === false) s += 12;               // network voices tend to be nicer
  if (l.startsWith("en-us")) s += 14; else if (l.startsWith("en-gb")) s += 11; else if (l.startsWith("en")) s += 6;
  if (/david|mark|hazel|zira|microsoft (david|mark|zira|hazel)/.test(n)) s -= 10; // dated/robotic
  return s;
}

// Two distinct, pleasant voices (honours saved preferences; tries female + male for variety).
function pickVoices() {
  const all = allEnglishVoices();
  if (!all.length) return { a: null, b: null };
  const ranked = [...all].sort((x, y) => rankVoice(y) - rankVoice(x));
  const FEM = /female|aria|jenny|michelle|clara|sonia|libby|natasha|samantha|emma|ava|nova|zira|google us english$|uk english female/i;
  const MALE = /\bmale\b|guy|davis|david|mark|ryan|william|brian|eric|uk english male/i;
  const a = voiceByName(savedVoice("a")) || ranked.find((v) => FEM.test(v.name)) || ranked[0];
  const b = voiceByName(savedVoice("b")) || ranked.find((v) => v.name !== a.name && MALE.test(v.name)) || ranked.find((v) => v.name !== a.name) || a;
  return { a, b };
}
function setPlayBtn(sym) { const b = $("#pod-play"); if (b) b.textContent = sym; }
function highlightPodLine(ti) {
  ttsState.curTurn = ti;
  $$(".pod-line").forEach((el) => el.classList.toggle("speaking", +el.dataset.idx === ti));
  const el = $(`.pod-line[data-idx="${ti}"]`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
}
function togglePodcast() {
  const synth = window.speechSynthesis;
  if (!synth) return;
  if (ttsState.playing && !ttsState.paused) { synth.pause(); ttsState.paused = true; setPlayBtn("▶"); return; }
  if (ttsState.playing && ttsState.paused) { synth.resume(); ttsState.paused = false; setPlayBtn("⏸"); return; }
  startPodcast(ttsState.curTurn || 0);
}
function startPodcast(startTurn) {
  const synth = window.speechSynthesis;
  const script = state.podcastScript || [];
  if (!synth || !script.length) return;
  synth.cancel();
  ttsState.playing = true; ttsState.paused = false; setPlayBtn("⏸");
  const voices = pickVoices();
  const queue = [];
  script.forEach((turn, ti) => {
    if (ti < startTurn) return;
    (String(turn.text).match(/[^.!?]+[.!?]*/g) || [turn.text]).forEach((s) => { if (s.trim()) queue.push({ ti, sp: turn.speaker, text: s.trim() }); });
  });
  let qi = 0, prevTi = -1;
  (function next() {
    if (!ttsState.playing) return;
    if (qi >= queue.length) { finishPodcast(); return; }
    const item = queue[qi];
    // A short breath between speakers makes the exchange feel more human.
    const gap = (prevTi !== -1 && item.ti !== prevTi) ? 280 : 55;
    prevTi = item.ti;
    setTimeout(() => {
      if (!ttsState.playing) return;
      highlightPodLine(item.ti);
      const u = new SpeechSynthesisUtterance(item.text);
      u.rate = ttsState.rate || 1;
      u.volume = ttsState.volume ?? 1;
      u.pitch = item.sp === "B" ? 0.92 : 1.08;   // give the two hosts distinct voices
      const v = item.sp === "B" ? voices.b : voices.a;
      if (v) u.voice = v;
      u.onend = () => { qi++; next(); };
      u.onerror = () => { qi++; next(); };
      synth.speak(u);
    }, gap);
  })();
}
function finishPodcast() {
  ttsState.playing = false; ttsState.paused = false; ttsState.curTurn = 0;
  setPlayBtn("▶");
  $$(".pod-line").forEach((el) => el.classList.remove("speaking"));
}
function stopPodcast() { stopSpeech(); setPlayBtn("▶"); $$(".pod-line").forEach((el) => el.classList.remove("speaking")); }
function stopSpeech() {
  if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch {} }
  ttsState.playing = false; ttsState.paused = false;
}

// Chat tab
async function loadAndRenderChat() {
  try {
    if (state.chat === null) state.chat = await listChat(state.current.id);
  } catch (err) {
    state.chat = [];
    toast(err.message, "error");
  }
  const p = $("#note-panel");
  if (!p || state.noteTab !== "chat") return;
  p.innerHTML = `<div class="panel chat">
    <div class="chat-scroll" id="chat-scroll">${state.chat.length ? state.chat.map(chatMsgHTML).join("") : `<div class="chat-empty">Ask anything about “${escapeHtml(state.current.title)}”. I'll answer from your notes.</div>`}</div>
    <form class="chat-form" id="chat-form">
      <input class="input" id="chat-input" placeholder="Ask a question about your notes…" autocomplete="off" />
      <button class="btn btn-primary" type="submit" aria-label="Send">↑</button>
    </form>
  </div>`;
  const scroll = $("#chat-scroll"); scroll.scrollTop = scroll.scrollHeight;
  typesetMath(p);
  $("#chat-form").onsubmit = onChatSubmit;
  $("#chat-input").focus();
}
function chatMsgHTML(m) {
  return `<div class="msg ${m.role}">${m.role === "assistant" ? `<div class="prose">${mdToHtml(m.content)}</div>` : escapeHtml(m.content)}</div>`;
}
async function onChatSubmit(e) {
  e.preventDefault();
  const input = $("#chat-input");
  const q = input.value.trim();
  if (!q || chatBusy) return;
  chatBusy = true;
  input.value = "";
  const scroll = $("#chat-scroll");
  if (state.chat.length === 0) scroll.innerHTML = "";
  const userMsg = { role: "user", content: q };
  state.chat.push(userMsg);
  scroll.insertAdjacentHTML("beforeend", chatMsgHTML(userMsg));
  scroll.insertAdjacentHTML("beforeend", `<div class="msg assistant" id="pending"><div class="spinner"></div></div>`);
  scroll.scrollTop = scroll.scrollHeight;
  try {
    addChat(state.current.id, "user", q).catch(() => {}); // fire-and-forget persistence
    const history = state.chat.slice(0, -1).slice(-10);
    const result = await aiGenerate("chat", {
      context: state.current.notes_md || state.current.transcript,
      history,
      question: q,
    });
    $("#pending")?.remove();
    const aMsg = { role: "assistant", content: result };
    state.chat.push(aMsg);
    scroll.insertAdjacentHTML("beforeend", chatMsgHTML(aMsg));
    typesetMath(scroll);
    scroll.scrollTop = scroll.scrollHeight;
    addChat(state.current.id, "assistant", result).catch(() => {});
  } catch (err) {
    $("#pending")?.remove();
    toast(err.message, "error");
  } finally { chatBusy = false; }
}

// ── Ask across all notes ─────────────────────────────────────────────────────
// A library-wide tutor (NotebookLM-style): searches every note, answers only
// from them, and cites which note each part of the answer came from. The thread
// is kept in memory for the session so it survives opening a cited note.
let askThread = [];       // [{ role, content, sources? }]
let askCorpus = null;     // { sig, items:[{id,title,text}] } — cached note bodies
const ASK_STOPWORDS = new Set("the a an and or of to in on for is are was were be been being with as at by from that this these those it its into about over under than then so if but not no do does did can could should would will your you my our their his her they them we us what which who whom whose how why when where".split(" "));
const ASK_SUGGESTIONS = [
  "What are the key themes across all my notes?",
  "Give me a 5-point summary of everything.",
  "What should I review before an exam?",
];

function corpusSig(notes) { return (notes || []).map((n) => n.id + ":" + (n.updated_at || "")).join("|"); }

// Load every note's body once and cache it; re-loads only when the note set or
// any note's updated_at changes (so edits/new notes/deletes invalidate it).
async function loadAskCorpus() {
  const notes = state.notes || [];
  const sig = corpusSig(notes);
  if (askCorpus && askCorpus.sig === sig) return askCorpus.items;
  const items = await Promise.all(notes.map(async (meta) => {
    try {
      const full = await getNote(meta.id);
      return { id: meta.id, title: full.title || meta.title || "Untitled", text: String(full.notes_md || full.transcript || "").trim() };
    } catch {
      return { id: meta.id, title: meta.title || "Untitled", text: "" };
    }
  }));
  askCorpus = { sig, items: items.filter((it) => it.text) };
  return askCorpus.items;
}

// Lazily load note bodies so library search can match content, then re-render
// the library grid if a content search is still active. Loads at most once per
// change to the note set (the corpus is cached and shared with Ask).
let searchCorpusLoading = false;
async function ensureSearchCorpus() {
  if (!state.notes || !state.notes.length) return;
  if (askCorpus && askCorpus.sig === corpusSig(state.notes)) return; // already current
  if (searchCorpusLoading) return;
  searchCorpusLoading = true;
  try { await loadAskCorpus(); } catch {} finally { searchCorpusLoading = false; }
  if (state.view === "library" && (state.search || "").trim().length >= 2) {
    const grid = $("#main");
    if (!grid) return;
    const wasFocused = document.activeElement === $("#search");
    const pos = $("#search") ? $("#search").selectionStart : null;
    grid.innerHTML = libraryHTML(); wireLibrary();
    if (wasFocused) { const s2 = $("#search"); if (s2) { s2.focus(); if (pos != null) s2.setSelectionRange(pos, pos); } }
  }
}

function askKeywords(q) {
  return [...new Set(String(q).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !ASK_STOPWORDS.has(w)))];
}

// Pick the notes most relevant to the question (keyword overlap, title weighted).
// Falls back to the most recent notes when nothing matches, so the model can
// still say "your notes don't cover this".
function rankNotes(items, q, k) {
  const kw = askKeywords(q);
  if (!kw.length) return items.slice(0, Math.min(k, items.length));
  const scored = items.map((it) => {
    const title = it.title.toLowerCase(), body = it.text.toLowerCase();
    let score = 0;
    for (const w of kw) {
      if (title.includes(w)) score += 5;
      let idx = 0, c = 0;
      while (c < 25 && (idx = body.indexOf(w, idx)) !== -1) { c++; idx += w.length; }
      score += c;
    }
    return { it, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const hits = scored.filter((s) => s.score > 0).slice(0, k).map((s) => s.it);
  return hits.length ? hits : items.slice(0, Math.min(k, items.length));
}

function buildAskContext(sources) {
  const CAP = 2600; // keep each source compact so several fit comfortably
  return sources.map((s) => `[${s.n}] "${s.title}"\n${s.text.slice(0, CAP)}`).join("\n\n----\n\n");
}

// Render an answer: Markdown + inline [n] citation chips + a Sources footer.
function renderAskAnswer(content, sources) {
  let html = mdToHtml(content);
  const cited = new Set();
  html = html.replace(/\[(\d+)\]/g, (m, d) => {
    const n = +d;
    const src = sources.find((s) => s.n === n);
    if (!src) return m;
    cited.add(n);
    return `<button class="cite" data-note="${escapeHtml(src.id)}" title="${escapeHtml(src.title)}">${n}</button>`;
  });
  const used = sources.filter((s) => cited.has(s.n));
  const foot = used.length
    ? `<div class="cite-sources"><span class="cs-label">Sources</span>${used.map((s) => `<button class="cite-src" data-note="${escapeHtml(s.id)}">${escapeHtml(s.title.slice(0, 44))} ↗</button>`).join("")}</div>`
    : "";
  return `<div class="prose">${html}</div>${foot}`;
}

function askMsgHTML(m) {
  if (m.role === "user") return `<div class="msg user">${escapeHtml(m.content)}</div>`;
  return `<div class="msg assistant">${renderAskAnswer(m.content, m.sources || [])}</div>`;
}

function askHTML() {
  const n = (state.notes || []).length;
  const body = askThread.length
    ? askThread.map(askMsgHTML).join("")
    : `<div class="chat-empty">
        <div class="ask-hi">Ask anything across your ${n} note${n === 1 ? "" : "s"}.<br>I'll answer from them and show which note each part came from.</div>
        <div class="ask-suggest">${ASK_SUGGESTIONS.map((s) => `<button class="ask-sugg" type="button">${escapeHtml(s)}</button>`).join("")}</div>
      </div>`;
  return `<div class="page-head">
      <div style="display:flex;align-items:center;gap:8px">
        <button class="btn btn-icon btn-ghost" id="ask-back" aria-label="Back">←</button>
        <div>
          <h1>Ask your notes</h1>
          <p>Answered from all ${n} of your note${n === 1 ? "" : "s"}, with sources.</p>
        </div>
      </div>
      ${askThread.length ? `<button class="btn btn-ghost" id="ask-clear">Clear</button>` : ""}
    </div>
    <div class="chat ask-chat">
      <div class="chat-scroll" id="ask-scroll">${body}</div>
      <form class="chat-form" id="ask-form">
        <input class="input" id="ask-input" placeholder="Ask across all your notes…" autocomplete="off" />
        <button class="btn btn-primary" type="submit" aria-label="Send">↑</button>
      </form>
    </div>`;
}

function wireAsk() {
  const back = $("#ask-back"); if (back) back.onclick = goLibrary;
  const clear = $("#ask-clear"); if (clear) clear.onclick = () => { askThread = []; renderView(); };
  const scroll = $("#ask-scroll");
  if (scroll) {
    scroll.scrollTop = scroll.scrollHeight;
    scroll.onclick = (e) => { const b = e.target.closest(".cite,.cite-src"); if (b && b.dataset.note) openNote(b.dataset.note); };
  }
  $$(".ask-sugg").forEach((b) => (b.onclick = () => { const inp = $("#ask-input"); if (inp) inp.value = b.textContent; submitAsk(); }));
  const form = $("#ask-form"); if (form) form.onsubmit = (e) => { e.preventDefault(); submitAsk(); };
  const inp = $("#ask-input"); if (inp) inp.focus();
}

async function submitAsk() {
  const input = $("#ask-input");
  if (!input) return;
  const q = input.value.trim();
  if (!q || askBusy) return;
  const scroll = $("#ask-scroll");
  if (!scroll) return;
  askBusy = true;
  input.value = "";
  const firstTurn = askThread.length === 0;
  if (firstTurn) scroll.innerHTML = ""; // drop the empty-state / suggestions
  const userMsg = { role: "user", content: q };
  askThread.push(userMsg);
  scroll.insertAdjacentHTML("beforeend", askMsgHTML(userMsg));
  scroll.insertAdjacentHTML("beforeend", `<div class="msg assistant" id="ask-pending"><div class="spinner"></div><span class="ask-pending-label">Searching your notes…</span></div>`);
  scroll.scrollTop = scroll.scrollHeight;
  if (firstTurn) ensureAskClearBtn();
  try {
    const corpus = await loadAskCorpus();
    if (!corpus.length) throw new Error("None of your notes have content to search yet.");
    const picked = rankNotes(corpus, q, 5);
    const sources = picked.map((it, i) => ({ n: i + 1, id: it.id, title: it.title, text: it.text }));
    const context = buildAskContext(sources);
    const history = askThread.slice(0, -1).slice(-8).map((m) => ({ role: m.role, content: String(m.content).replace(/\[(\d+)\]/g, "") }));
    const answer = await aiGenerate("ask", { context, history, question: q });
    $("#ask-pending")?.remove();
    const msg = { role: "assistant", content: answer, sources: sources.map(({ n, id, title }) => ({ n, id, title })) };
    askThread.push(msg);
    const sc = $("#ask-scroll");
    if (sc) { sc.insertAdjacentHTML("beforeend", askMsgHTML(msg)); typesetMath(sc); sc.scrollTop = sc.scrollHeight; }
  } catch (err) {
    $("#ask-pending")?.remove();
    toast(err.message, "error");
  } finally { askBusy = false; }
}

// Reveal the header "Clear" button once a conversation has started (the header
// isn't re-rendered mid-thread, so add it in place the first time).
function ensureAskClearBtn() {
  if ($("#ask-clear")) return;
  const h = $(".page-head");
  if (!h) return;
  h.insertAdjacentHTML("beforeend", `<button class="btn btn-ghost" id="ask-clear">Clear</button>`);
  const c = $("#ask-clear"); if (c) c.onclick = () => { askThread = []; renderView(); };
}

function goAsk() { state.view = "ask"; renderView(); }

// ── Note actions ─────────────────────────────────────────────────────────────
async function patchNote(patch) {
  const updated = await updateNote(state.current.id, patch);
  state.current = updated;
  return updated;
}
async function renameNote() {
  const title = window.prompt("Rename note", state.current.title);
  if (!title || !title.trim()) return;
  try { await patchNote({ title: title.trim() }); $("#note-title").textContent = title.trim(); toast("Renamed", "success"); }
  catch (err) { toast(err.message, "error"); }
}
async function removeNote() {
  if (!window.confirm("Delete this note and its flashcards, quiz, and chat? This can't be undone.")) return;
  busy(true, "Deleting…");
  try { await deleteNote(state.current.id); toast("Note deleted", "success"); await goLibrary(); }
  catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Share links (owner side) ─────────────────────────────────────────────────
const noteShareUrl = (token) => location.origin + location.pathname + "?share=" + token;
function openShareDialog() {
  const n = state.current;
  const o = document.createElement("div");
  o.className = "stats-overlay"; o.id = "share-ov";
  const paint = () => {
    const shared = !!n.share_id;
    const url = shared ? noteShareUrl(n.share_id) : "";
    o.innerHTML = `<div class="stats-card" style="max-width:460px">
      <button class="stats-close" id="share-close" aria-label="Close">✕</button>
      <h2 class="stats-h" style="font-size:1.3rem;margin-bottom:6px">Share note</h2>
      ${shared
        ? `<p style="color:var(--text-2);margin-bottom:14px"><strong>Anyone with this link can view</strong> this note (read-only, no account needed). Only share with people you want to see it.</p>
           <div class="share-link"><input id="share-url" class="input" readonly value="${escapeHtml(url)}" /><button class="btn btn-primary btn-sm" id="share-copy">Copy</button></div>
           <button class="btn btn-ghost btn-sm btn-danger" id="share-stop" style="margin-top:14px">Stop sharing</button>`
        : `<p style="color:var(--text-2);margin-bottom:16px">Create a read-only link so classmates can view this note without an account. You can turn it off anytime.</p>
           <button class="btn btn-primary" id="share-create">🔗 Create share link</button>`}
    </div>`;
    $("#share-close").onclick = () => o.remove();
    const copy = $("#share-copy");
    if (copy) copy.onclick = async () => {
      try { await navigator.clipboard.writeText(url); } catch { const i = $("#share-url"); if (i) { i.select(); try { document.execCommand("copy"); } catch {} } }
      toast("Link copied ✓", "success");
    };
    const create = $("#share-create");
    if (create) create.onclick = async () => {
      create.disabled = true;
      const token = (crypto.randomUUID && crypto.randomUUID()) || ("id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
      try { await updateNote(n.id, { share_id: token }); n.share_id = token; paint(); }
      catch (err) { toast(err.message, "error"); create.disabled = false; }
    };
    const stop = $("#share-stop");
    if (stop) stop.onclick = async () => {
      if (!window.confirm("Stop sharing? The existing link will stop working.")) return;
      stop.disabled = true;
      try { await updateNote(n.id, { share_id: null }); n.share_id = null; paint(); toast("Sharing stopped.", "success"); }
      catch (err) { toast(err.message, "error"); stop.disabled = false; }
    };
  };
  paint();
  document.body.appendChild(o);
  o.addEventListener("click", (e) => { if (e.target === o) o.remove(); });
}

// ── Shared note (public, read-only viewer) ───────────────────────────────────
let shared = null; // read-only viewer state: { note, fcI, fcFlipped, quiz: {} }
const openRecall = () => { location.href = location.origin + location.pathname; };
const sharedCards = () => (shared.note.flashcards || []).filter((c) => c && c.front);
const sharedQuiz = () => (shared.note.quiz || []).filter((q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2);

async function showSharedNote(token) {
  app.innerHTML = `<div class="shared-wrap"><div class="empty"><div class="spinner" style="margin:0 auto"></div><p style="margin-top:12px;color:var(--text-2)">Loading shared note…</p></div></div>`;
  try {
    const note = await getSharedNote(token);
    if (!note) throw new Error("not found");
    shared = { note, fcI: 0, fcFlipped: false, quiz: {} };
    renderSharedView();
  } catch {
    app.innerHTML = `<div class="shared-wrap"><div class="empty"><div class="big">🔗</div>
      <h3 style="font-family:var(--font-display);font-weight:600;font-size:1.3rem">Link unavailable</h3>
      <p style="color:var(--text-2)">This shared note was removed, or the link is invalid.</p>
      <button class="btn btn-primary" id="shared-open" style="margin-top:14px">Open Recall</button></div></div>`;
    const o = $("#shared-open"); if (o) o.onclick = openRecall;
  }
}

function renderSharedView() {
  const y = window.scrollY;
  app.innerHTML = sharedNoteHTML();
  wireSharedView();
  typesetMath(app);
  window.scrollTo(0, y);
}

function sharedNoteHTML() {
  const note = shared.note;
  const md = note.notes_md || note.transcript || "";
  const cards = sharedCards();
  const quiz = sharedQuiz();

  let fcSection = "";
  if (cards.length) {
    const i = Math.min(shared.fcI, cards.length - 1);
    const c = cards[i];
    fcSection = `<div class="shared-section"><h2 class="shared-h">🎴 Flashcards</h2>
      <div class="fc-stage${shared.fcFlipped ? " flipped" : ""}">
        <div class="fc-progress">Card ${i + 1} of ${cards.length}</div>
        <div class="flashcard ${shared.fcFlipped ? "flipped" : ""}" id="sh-card">
          <div class="flashcard-inner">
            <div class="fc-face fc-front"><div><div class="kicker">Question</div><div class="body">${escapeHtml(mathify(c.front))}</div></div></div>
            <div class="fc-face fc-back"><div><div class="kicker">Answer</div><div class="body">${escapeHtml(mathify(c.back))}</div></div></div>
          </div>
        </div>
        <div class="fc-hint">Tap the card to flip</div>
        <div class="fc-nav">
          <button class="btn btn-ghost btn-sm" id="sh-prev">← Prev</button>
          <button class="btn btn-ghost btn-sm" id="sh-next">Next →</button>
        </div>
      </div></div>`;
  }

  let quizSection = "";
  if (quiz.length) {
    const cardsHtml = quiz.map((q, qi) => {
      const sel = shared.quiz[qi];
      const opts = q.options.map((opt, oi) => {
        let cls = "q-opt", tick = String.fromCharCode(65 + oi);
        if (sel !== undefined) {
          if (oi === q.answer) { cls += " correct"; tick = "✓"; }
          else if (oi === sel) { cls += " wrong"; tick = "✕"; }
        }
        return `<button class="${cls}" data-q="${qi}" data-o="${oi}" ${sel !== undefined ? "disabled" : ""}><span class="tick">${tick}</span><span>${escapeHtml(mathify(opt))}</span></button>`;
      }).join("");
      const explain = sel !== undefined
        ? `<div class="q-explain ${sel === q.answer ? "ok" : "no"}"><div>${q.explanation ? `${sel === q.answer ? "✓ Correct. " : "✗ "}${escapeHtml(mathify(q.explanation))}` : (sel === q.answer ? "✓ Correct." : "✗ Not quite.")}</div></div>`
        : "";
      return `<div class="q-card"><div class="q">${qi + 1}. ${escapeHtml(mathify(q.question))}</div><div class="q-opts">${opts}</div>${explain}</div>`;
    }).join("");
    quizSection = `<div class="shared-section"><h2 class="shared-h">❓ Quiz</h2><div class="shared-quiz">${cardsHtml}</div></div>`;
  }

  return `<div class="shared-wrap">
    <header class="shared-top">
      <div class="brand"><span class="mark">✺</span><span class="name">Recall</span></div>
      <button class="btn btn-outline btn-sm" id="shared-open">Open Recall</button>
    </header>
    <div class="shared-note">
      <div class="shared-badge">🔗 Shared note · read-only</div>
      <h1 class="shared-title">${escapeHtml(note.title || "Untitled note")}</h1>
      ${md.trim() ? `<div class="prose">${mdToHtml(md)}</div>` : `<p style="color:var(--text-2)">This note has no written content yet.</p>`}
    </div>
    ${fcSection}
    ${quizSection}
    <footer class="shared-foot">Made with <strong>Recall</strong> — turn lectures into study notes.</footer>
  </div>`;
}

function wireSharedView() {
  const o = $("#shared-open"); if (o) o.onclick = openRecall;
  const card = $("#sh-card");
  if (card) card.onclick = () => {
    shared.fcFlipped = !shared.fcFlipped; // flip in place (animated), state kept for re-renders
    card.classList.toggle("flipped");
    const stage = card.closest(".fc-stage"); if (stage) stage.classList.toggle("flipped");
  };
  const n = sharedCards().length;
  const prev = $("#sh-prev"); if (prev) prev.onclick = () => { shared.fcI = (shared.fcI - 1 + n) % n; shared.fcFlipped = false; renderSharedView(); };
  const next = $("#sh-next"); if (next) next.onclick = () => { shared.fcI = (shared.fcI + 1) % n; shared.fcFlipped = false; renderSharedView(); };
  $$(".q-opt").forEach((b) => (b.onclick = () => {
    const qi = +b.dataset.q;
    if (shared.quiz[qi] !== undefined) return;
    shared.quiz[qi] = +b.dataset.o;
    renderSharedView();
  }));
}

// Shared generate call-to-action block
function genCTA(icon, title, sub, btnId, btnLabel) {
  return `<div class="panel gen-cta"><div class="big">${icon}</div>
    <h3 style="font-family:var(--font-display);font-weight:600;font-size:1.25rem">${title}</h3>
    <p>${sub}</p><button class="btn btn-primary" id="${btnId}">${btnLabel}</button></div>`;
}

// ── Backup / restore (export & import the individual's data) ─────────────────
// downloadJSON → utils.js

async function exportData() {
  busy(true, "Preparing your backup…");
  try {
    const list = await listNotes();
    const notes = [];
    for (const meta of list) {
      const full = await getNote(meta.id);
      let chat = [];
      try { chat = await listChat(meta.id); } catch {}
      notes.push({
        title: full.title, source_type: full.source_type, source_ref: full.source_ref,
        transcript: full.transcript, notes_md: full.notes_md,
        flashcards: full.flashcards, quiz: full.quiz, chat,
      });
    }
    downloadJSON({ app: "recall", version: 1, exportedAt: new Date().toISOString(), notes },
      `recall-backup-${new Date().toISOString().slice(0, 10)}.json`);
    toast(`Backed up ${notes.length} note${notes.length === 1 ? "" : "s"} ✓`, "success");
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

function pickImportFile() {
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = "application/json,.json";
  inp.onchange = () => { if (inp.files && inp.files[0]) importData(inp.files[0]); };
  inp.click();
}

async function importData(file) {
  let backup;
  try { backup = JSON.parse(await file.text()); }
  catch { toast("That file isn't valid JSON.", "error"); return; }
  if (!backup || !Array.isArray(backup.notes)) { toast("That's not a Recall backup file.", "error"); return; }
  if (!confirm(`Restore ${backup.notes.length} note${backup.notes.length === 1 ? "" : "s"}? They'll be added to your current notes.`)) return;
  busy(true, "Restoring your notes…");
  try {
    for (const n of backup.notes) {
      const created = await createNote({
        title: n.title || "Untitled note", source_type: n.source_type || "paste",
        source_ref: n.source_ref || null, transcript: n.transcript || "",
        notes_md: n.notes_md || "", flashcards: n.flashcards || [], quiz: n.quiz || [],
      });
      if (Array.isArray(n.chat)) {
        for (const m of n.chat) { if (m && m.role && m.content) { try { await addChat(created.id, m.role, m.content); } catch {} } }
      }
    }
    toast("Backup restored ✓", "success");
    await goLibrary();
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// Import notes saved in this browser's local mode into the cloud account.
async function migrateFromDevice() {
  let localNotes = [];
  try { localNotes = JSON.parse(localStorage.getItem("recall_notes") || "[]"); } catch {}
  if (!localNotes.length) { toast("No notes are saved on this device to import.", "error"); return; }
  if (!confirm(`Import ${localNotes.length} note${localNotes.length === 1 ? "" : "s"} saved on this device into your account?`)) return;
  busy(true, "Importing your notes…");
  try {
    let done = 0;
    for (const ln of localNotes) {
      const created = await createNote({
        title: ln.title || "Untitled note", source_type: ln.source_type || "paste",
        source_ref: ln.source_ref || null, transcript: ln.transcript || "",
        notes_md: ln.notes_md || "", flashcards: ln.flashcards || [], quiz: ln.quiz || [],
      });
      let chat = [];
      try { chat = JSON.parse(localStorage.getItem("recall_chat_" + ln.id) || "[]"); } catch {}
      for (const m of chat) { if (m && m.role && m.content) { try { await addChat(created.id, m.role, m.content); } catch {} } }
      done++;
    }
    toast(`Imported ${done} note${done === 1 ? "" : "s"} into your account ✓`, "success");
    await goLibrary();
  } catch (err) { toast(err.message, "error"); } finally { busy(false); }
}

// ── Navigation ───────────────────────────────────────────────────────────────
function goCapture() {
  stopRecognition();
  state.view = "capture";
  state.captureMode = "record";
  state.transcript = ""; state.sourceRef = null; state.ytTitle = ""; state.sourceType = "record";
  state.ytManual = ""; state.ytStatus = ""; state.images = []; state.files = [];
  renderView();
}
async function goLibrary() {
  stopRecognition();
  stopSpeech();
  state.view = "library";
  state.notes = null;
  state.selectMode = false; state.selected = new Set();
  state.subjectFilter = "";
  render();
  try {
    state.notes = await listNotes();
    renderView();
    updateDueBadge(); // notes are loaded — reflect the real due count in the topbar
    if (state.notes.length >= 1) celebrate("first-note");
    if (state.notes.length >= 10) celebrate("ten-notes");
    if (state.streakGained) {
      state.streakGained = false;
      award(15);
      if (state.streak >= 3) celebrate("streak-3");
      if (state.streak >= 7) celebrate("streak-7");
      toast(`🔥 ${state.streak}-day streak — +15 XP`, "success");
    }
  } catch (err) { toast(err.message, "error"); state.notes = []; renderView(); }
}

// ── Install / "Add to Home Screen" ───────────────────────────────────────────
// Android & desktop Chromium fire `beforeinstallprompt`, so we can show a real
// one-tap Install button. iOS/iPadOS never fire it: there, installing is a
// manual Safari flow (Share → Add to Home Screen), so we show a how-to instead.

// Already running as an installed app? Then hide every install affordance.
function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}
// iPhone / iPad / iPod — including iPadOS 13+, which reports itself as a Mac with a touchscreen.
function isIOS() {
  const ua = navigator.userAgent || "";
  return /iPad|iPhone|iPod/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
}
// On iOS, Add to Home Screen exists only in Safari — not Chrome/Firefox/Edge for iOS.
function isIOSSafari() {
  return isIOS() && !/CriOS|FxiOS|EdgiOS|OPiOS|mercury/i.test(navigator.userAgent || "");
}
// Offer an install option when we can prompt (Chromium) or when it's iOS (manual flow).
function canOfferInstall() {
  return !isStandalone() && (!!installEvent || isIOS());
}

// Step-by-step overlay for iOS/iPadOS, where there's no programmatic install.
function showIOSInstallGuide() {
  const safari = isIOSSafari();
  const share = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="Share" style="vertical-align:-4px"><path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/></svg>`;
  const o = document.createElement("div");
  o.className = "stats-overlay";
  o.id = "ios-install";
  o.innerHTML = `<div class="stats-card" style="max-width:420px">
    <button class="stats-close" id="ios-close" aria-label="Close">✕</button>
    <h2 class="stats-h" style="font-size:1.3rem;margin-bottom:6px">Install Recall on your ${isIOS() && /iPad|Macintosh/.test(navigator.userAgent) ? "iPad" : "iPhone"}</h2>
    ${safari
      ? `<p style="color:var(--text-2);margin-bottom:18px">Add Recall to your Home Screen and it opens like a real app — full screen, its own icon, and it still works offline.</p>
         <ol class="ios-steps">
           <li><span class="ios-step-n">1</span><span>Tap the <strong>Share</strong> button ${share} in Safari's toolbar — it's at the <strong>top</strong> on iPad, the <strong>bottom</strong> on iPhone.</span></li>
           <li><span class="ios-step-n">2</span><span>Scroll down the list and tap <strong>Add to Home Screen</strong>.</span></li>
           <li><span class="ios-step-n">3</span><span>Tap <strong>Add</strong> — Recall now lives on your Home Screen.</span></li>
         </ol>`
      : `<p style="color:var(--text-2);margin-bottom:16px">On iPhone and iPad, installing a web app only works in <strong>Safari</strong> — other browsers can't do it.</p>
         <ol class="ios-steps">
           <li><span class="ios-step-n">1</span><span>Open <strong>Safari</strong> and go to <strong>le-study-arby.vercel.app</strong>.</span></li>
           <li><span class="ios-step-n">2</span><span>Tap the <strong>Share</strong> button ${share}, then <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</span></li>
         </ol>`}
  </div>`;
  document.body.appendChild(o);
  const close = () => o.remove();
  $("#ios-close").onclick = close;
  o.addEventListener("click", (e) => { if (e.target === o) close(); });
}

// A gentle, one-time nudge on iOS so people discover the Home-Screen install.
function maybeShowInstallHint() {
  try {
    if (isStandalone() || !isIOS()) return;
    if (localStorage.getItem("recall_a2hs_dismissed")) return;
  } catch { return; }
  const b = document.createElement("div");
  b.className = "a2hs-banner";
  b.innerHTML = `<span class="a2hs-ic">📲</span>
    <p>Install Recall on your Home Screen for a full-screen, app-like experience.</p>
    <button class="a2hs-go" id="a2hs-go">How</button>
    <button class="a2hs-x" id="a2hs-x" aria-label="Dismiss">✕</button>`;
  const dismiss = () => { b.remove(); try { localStorage.setItem("recall_a2hs_dismissed", "1"); } catch {} };
  document.body.appendChild(b);
  $("#a2hs-go").onclick = () => { dismiss(); showIOSInstallGuide(); };
  $("#a2hs-x").onclick = dismiss;
}

// ═════════════════════════════════════════════════════════════════════════════
//  BOOTSTRAP
// ═════════════════════════════════════════════════════════════════════════════
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; });
window.addEventListener("appinstalled", () => { installEvent = null; try { localStorage.setItem("recall_a2hs_dismissed", "1"); } catch {} });
window.addEventListener("load", () => setTimeout(maybeShowInstallHint, 2500));

if ("serviceWorker" in navigator) {
  // When a new version takes over, reload once so the user always gets the latest.
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}

// Warm up TTS voices (some browsers load them asynchronously).
if (window.speechSynthesis) {
  try {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.onvoiceschanged = () => {
      window.speechSynthesis.getVoices();
      // Voices often load a moment late — refresh the podcast picker once they do.
      if (state.view === "note" && state.noteTab === "podcast" && !ttsState.playing) renderNotePanel();
    };
  } catch {}
}
// Stop any narration if the app is closed/backgrounded.
window.addEventListener("pagehide", () => { try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch {} });

// Resolve the signed-in user's role, then route to the app or the access gate.
async function enterApp() {
  if (backend === "local") { state.role = "member"; await goLibrary(); return; }
  state.role = null; render(); // show "checking access…" gate while we load the role
  try {
    const profile = await getProfile();
    state.role = profile?.role || "pending";
  } catch { state.role = "pending"; }
  if (state.role === "member" || state.role === "admin") await goLibrary();
  else render(); // pending / blocked
}

// ── Select-to-explain: highlight text in a note to get a deeper explanation ──
let explainPill = null;
function hideExplainPill() { if (explainPill) { explainPill.remove(); explainPill = null; } }
function setupSelectExplain() {
  const onSelect = () => {
    if (state.view !== "note") { hideExplainPill(); return; }
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    const panel = document.getElementById("note-panel");
    if (!text || text.length < 8 || !panel || !sel.rangeCount || !panel.contains(sel.anchorNode)) { hideExplainPill(); return; }
    let rect;
    try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch { return; }
    if (!rect || (!rect.width && !rect.height)) return;
    hideExplainPill();
    const snippet = text.slice(0, 600);
    const b = document.createElement("button");
    b.className = "explain-pill";
    b.textContent = "💡 Explain";
    b.style.left = Math.max(10, Math.min(window.innerWidth - 110, rect.left + rect.width / 2)) + "px";
    b.style.top = Math.max(8, rect.top - 44) + "px";
    b.addEventListener("mousedown", (e) => e.preventDefault()); // don't drop the selection
    b.onclick = () => {
      hideExplainPill();
      openExplainer({
        heading: "Explain this",
        seedQuestion: `Explain this in more detail so a student really understands it. Use the study notes for context:\n\n"${snippet}"`,
        seedLabel: snippet.length > 120 ? snippet.slice(0, 120) + "…" : snippet,
      });
      try { window.getSelection().removeAllRanges(); } catch {}
    };
    document.body.appendChild(b);
    explainPill = b;
  };
  document.addEventListener("mouseup", () => setTimeout(onSelect, 10));
  document.addEventListener("touchend", () => setTimeout(onSelect, 10));
  document.addEventListener("scroll", hideExplainPill, true);
  document.addEventListener("mousedown", (e) => { if (explainPill && e.target !== explainPill) hideExplainPill(); });
}
setupSelectExplain();

async function boot() {
  // Public read-only shared note (?share=<token>): render it without requiring
  // sign-in, and skip the whole auth/app flow.
  const shareToken = new URLSearchParams(location.search).get("share");
  if (shareToken && backend === "cloud") { await showSharedNote(shareToken); return; }

  const s = updateStreak();
  state.streak = s.streak;
  state.streakGained = s.gained;
  onAuthChange((user, event) => {
    if (event === "PASSWORD_RECOVERY") { state.user = user; state.recovery = true; render(); return; }
    if (state.recovery) return; // mid password-reset — ignore other auth events until it's set
    const was = state.user;
    state.user = user;
    if (user && !was) enterApp();
    else if (!user) { state.role = null; state.notes = null; state.current = null; render(); }
  });
  state.user = await getUser();
  if (state.recovery) return;      // arrived via a reset link; recovery screen is showing
  if (state.user) {
    await enterApp();
    // Opened from a review reminder notification → jump straight to Daily Review.
    if (new URLSearchParams(location.search).get("review") === "1") goToday();
  } else render();
}
boot();
