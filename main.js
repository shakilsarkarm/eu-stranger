import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const ADMIN_SECRET_HASH = '#/eu-secret-admin';
const RULES_ACCEPTED_KEY = 'eu-rules-accepted-v1';
const app = document.querySelector('#app');

let supabase, adminSupabase, user, chatId = null;
let currentView = 'home';
let matchTimer = null, heartbeatTimer = null, messagePollTimer = null;
let messageChannel = null, chatChannel = null, presenceChannel = null;
let activeMemberCount = 1;
let peakActiveMembersToday = 1;
let matchingBusy = false, sendingBusy = false, leavingBusy = false;
let chatEnded = false;
let lastMessageAt = null, roomOpenedAt = null, replyTarget = null, typingTimeout = null;
let activeReactionBar = null, activeReactionTray = null;
let leaveConfirmArmed = false, leaveConfirmTimer = null;
let nextConfirmArmed = false, nextConfirmTimer = null;
let adminIncludeResolved = false, adminIncludeInactive = false;

const renderedMessageIds = new Set();
const renderingMessageIds = new Set();
const scannedAbuseMessageIds = new Set();
const messageCache = new Map();
const BAN_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_ABUSE_WARNINGS = 5;
const ABUSE_WARN_KEY = (uid) => `eu-abuse-warns-${uid || 'anon'}`;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeForCheck = (text) =>
  String(text || '').toLowerCase().normalize('NFKC').replace(/['’]/g, '').replace(/[_]+/g, ' ');

const BN_ABUSE_WORDS = ['bal','baal','baler','balchal','banchod','madarchod','khanki','khankir','choda','chudi','chud','haramjada','haramkhor','shala','bokachoda','fokinni','luchcha','bolod','abal','beshya','magi','bara','lund','hoga','pacha'];
const EN_ABUSE_WORDS = ['fuck','fck','fuk','fucking','fucked','fucker','motherfucker','mf','shit','bullshit','bitch','btch','asshole','bastard','dick','cock','pussy','whore','slut','cunt','idiot','moron','retard'];
const PHRASE_ABUSE_WORDS = ['fuck off','fuck you','go fuck yourself','shut the fuck up','stfu','gtfo','wtf','piss off','eat shit'];

const buildWordRegex = (words) => new RegExp(`(?<![a-z0-9])(?:${words.map((w) => escapeRegex(w).replace(/[-\s]+/g, '[\\s-]+')).join('|')})(?![a-z0-9])`, 'i');
const ABUSE_PATTERNS = [buildWordRegex(BN_ABUSE_WORDS), buildWordRegex(EN_ABUSE_WORDS), buildWordRegex(PHRASE_ABUSE_WORDS)];
const isAbusive = (text) => ABUSE_PATTERNS.some((re) => re.test(normalizeForCheck(text)));

const ANY_NUMBER_PATTERN = /[\d\u09E6-\u09EF\u0660-\u0669]/;
const USERNAME_HANDLE_PATTERN = /(^|[\s([{"'.,!?؛:])@[a-z0-9._-]{1,}/i;
const PHONE_NUMBER_PATTERN = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{3,5}/;

const containsAnyNumber = (text) => ANY_NUMBER_PATTERN.test(String(text || '').normalize('NFKC'));
const containsUsername = (text) => USERNAME_HANDLE_PATTERN.test(String(text || '').normalize('NFKC').toLowerCase());
const containsPhoneNumber = (text) => {
  const cleaned = String(text || '').trim();
  return cleaned.replace(/\D/g, '').length >= 7 && PHONE_NUMBER_PATTERN.test(cleaned);
};

const RECENT_EMOJI_KEY = 'eu-recent-emojis';
const QUICK_REACTIONS = ['👍','❤️','😂','😮','😢','🔥','👏'];
const WHATSAPP_EMOJI_GROUPS = [
  { label: 'Reactions & Love', items: ['❤️','🩷','💜','💙','💚','💛','🧡','🔥','✨','💯','🎉','👏','🙌','👍','👎','👌','✌️','🙏'] },
  { label: 'Smileys', items: ['😀','😃','😄','😁','😅','🤣','😂','🙂','😉','😊','😇','😋','😜','😎','🤗','🤔','😐','🙄','😒','😔','😴'] },
  { label: 'Moods', items: ['😷','🤒','🤢','🤮','🥵','🥶','🤯','🥺','😢','😭','😤','😠','😡','🤬','😈','💀','👻','🤖'] },
  { label: 'Fun & Extras', items: ['🎈','🎁','🏆','⚽','🎮','🎵','🍕','🍔','☕','🌸','🌹','🌙','⭐','🌈','⚡','💎'] }
];

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const time = (v) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const $ = (s) => document.querySelector(s);

async function safeRpc(client, fn, params = {}) {
  if (!client) return { data: null, error: new Error('No client') };
  try {
    return await client.rpc(fn, params);
  } catch (error) {
    return { data: null, error };
  }
}

function hasAcceptedRules() { return localStorage.getItem(RULES_ACCEPTED_KEY) === '1'; }
function markRulesAccepted() { localStorage.setItem(RULES_ACCEPTED_KEY, '1'); }

function getDhakaDateOffset(daysAgo = 0) {
  const now = new Date(Date.now() - daysAgo * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
}

function getAdminClient() {
  if (!adminSupabase) {
    adminSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
  }
  return adminSupabase;
}

function euLogoSvg() {
  return `<svg class="eu-logo-svg" viewBox="0 0 36 36" width="28" height="28" aria-hidden="true"><defs><linearGradient id="euLogoGrad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#9b8cf5"/><stop offset="100%" stop-color="#d99adf"/></linearGradient></defs><circle cx="18" cy="18" r="16.5" fill="url(#euLogoGrad)"/><text x="18" y="21.5" text-anchor="middle" fill="#1d152e" font-family="system-ui,-apple-system,sans-serif" font-size="11.5" font-weight="800" letter-spacing="0.6">EU</text></svg>`;
}

function getRecentEmojis() {
  try { const raw = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) || '[]'); return Array.isArray(raw) ? raw.slice(0, 14) : []; }
  catch { return []; }
}
function saveRecentEmoji(emoji) {
  localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify([emoji, ...getRecentEmojis().filter((x) => x !== emoji)].slice(0, 14)));
}

function buildEmojiPickerHtml(activeGroupIndex = 0) {
  const recents = getRecentEmojis();
  const groups = recents.length ? [{ label: 'Recents', items: recents }, ...WHATSAPP_EMOJI_GROUPS] : WHATSAPP_EMOJI_GROUPS;
  const safeIdx = Math.max(0, Math.min(activeGroupIndex, groups.length - 1));
  const group = groups[safeIdx];
  return `
    <div class="eu-emoji-tabs" role="tablist">
      ${groups.map((g, i) => `<button type="button" role="tab" class="${i === safeIdx ? 'active' : ''}" data-emoji-tab="${i}">${esc(g.items[0] || '😀')}</button>`).join('')}
      <button type="button" id="closeEmojiPicker">✕</button>
    </div>
    <div class="eu-emoji-scroll">
      <div class="eu-emoji-label">${esc(group.label)}</div>
      <div class="eu-emoji-grid">${group.items.map((x) => `<button type="button" data-emoji="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    </div>
  `;
}

function bindEmojiPickerEvents() {
  const picker = $('#emojiPicker');
  if (!picker) return;
  picker.querySelectorAll('[data-emoji-tab]').forEach((btn) => btn.addEventListener('click', () => {
    const idx = Number(btn.dataset.emojiTab);
    picker.dataset.tabIndex = String(idx);
    picker.innerHTML = buildEmojiPickerHtml(idx);
    bindEmojiPickerEvents();
  }));
  picker.querySelectorAll('[data-emoji]').forEach((btn) => btn.addEventListener('click', () => insertEmoji(btn.dataset.emoji)));
  picker.querySelector('#closeEmojiPicker')?.addEventListener('click', () => { picker.hidden = true; delete picker.dataset.reactMessageId; });
}

function ensureChatEnhancementStyles() {
  if (document.getElementById('eu-chat-enhancements')) return;
  const style = document.createElement('style');
  style.id = 'eu-chat-enhancements';
  style.textContent = `
    .brand-mini { display:inline-flex !important; align-items:center !important; gap:9px !important; cursor:pointer; }
    .eu-logo-svg { flex:0 0 auto; border-radius:999px; }
    .message-row { display:flex !important; width:100%; position:relative; touch-action:pan-y; transition:transform .16s ease; }
    .message-row.mine { justify-content:flex-end !important; }
    .message-row.theirs { justify-content:flex-start !important; }
    .message-row.swiping { transition:none; }
    .message-row .bubble { position:relative; padding-right:34px; cursor:pointer; user-select:none; -webkit-user-select:none; }
    .eu-reply-cue { position:absolute; left:-32px; top:50%; transform:translateY(-50%); font-size:16px; opacity:0; transition:opacity .12s ease; pointer-events:none; }
    .message-row.reply-ready .eu-reply-cue { opacity:1; }
    .eu-react-corner { position:absolute; top:6px; right:6px; width:24px; height:24px; border:0; border-radius:999px; background:rgba(255,255,255,.55); color:#2b2340; font-size:13px; cursor:pointer; }
    .reply-preview { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:0 12px 6px; padding:8px 12px; border-left:3px solid #9b8cf5; border-radius:10px; background:rgba(155,140,245,.16); font-size:13px; }
    .reply-preview[hidden] { display:none !important; }
    .reply-preview-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .reply-cancel-btn { border:0; background:transparent; color:inherit; font-size:16px; cursor:pointer; padding:0 4px; }
    .eu-quick-reactions { position:fixed; z-index:9998; display:flex; gap:4px; padding:6px 10px; border-radius:999px; background:rgba(34,38,44,.96); }
    .eu-quick-reactions button { width:34px; height:34px; border:0; border-radius:999px; background:transparent; color:#fff; font-size:20px; cursor:pointer; }
    .eu-wa-tray-backdrop { position:fixed; inset:0; z-index:9999; display:flex; align-items:flex-end; justify-content:center; background:rgba(12,10,24,.45); }
    .eu-wa-tray { width:min(100%,520px); max-height:62vh; display:flex; flex-direction:column; border-radius:22px 22px 0 0; background:var(--card-bg,#22262c); color:var(--text,#fff); overflow:hidden; }
    .eu-wa-tray-head { display:flex; justify-content:space-between; padding:12px 16px; border-bottom:1px solid rgba(255,255,255,.1); }
    .eu-wa-tray-close { border:0; background:rgba(255,255,255,.12); color:inherit; width:30px; height:30px; border-radius:999px; cursor:pointer; }
    .eu-wa-tray-scroll { padding:10px 14px 18px; overflow-y:auto; }
    .eu-wa-group-title { font-size:12px; opacity:.72; margin:10px 4px 6px; }
    .eu-wa-grid { display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px; }
    .eu-wa-grid button { height:40px; border:0; border-radius:10px; background:transparent; color:inherit; font-size:24px; cursor:pointer; }
    .eu-emoji-picker { position:fixed !important; left:50% !important; bottom:12px !important; transform:translateX(-50%) !important; width:min(calc(100% - 20px),520px) !important; max-height:46vh !important; z-index:9997 !important; display:flex !important; flex-direction:column !important; border-radius:20px !important; background:var(--card-bg,#22262c) !important; color:var(--text,#fff) !important; overflow:hidden !important; }
    .eu-emoji-picker[hidden] { display:none !important; }
    .eu-emoji-tabs { display:flex; gap:4px; padding:8px 10px; border-bottom:1px solid rgba(150,140,170,.18); }
    .eu-emoji-tabs button { flex:1; height:34px; border:0; border-radius:10px; background:transparent; color:inherit; font-size:17px; cursor:pointer; opacity:.72; }
    .eu-emoji-tabs button.active { opacity:1; background:rgba(155,140,245,.24); }
    .eu-emoji-scroll { padding:8px 12px 14px; overflow-y:auto; }
    .eu-emoji-label { font-size:12px; font-weight:600; opacity:.7; margin:8px 4px 6px; }
    .eu-emoji-grid { display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px; }
    .eu-emoji-grid button { height:40px; border:0; border-radius:10px; background:transparent; color:inherit; font-size:24px; cursor:pointer; }
    .next-btn.armed { background:rgba(155,140,245,.26) !important; color:#e6dcff !important; }
    .leave-btn.armed { background:rgba(235,90,120,.22) !important; color:#ff9eb5 !important; }
    .eu-chat-ended { margin:10px 14px; padding:12px 14px; border-radius:14px; text-align:center; font-size:14px; background:rgba(230,190,255,.16); }
    .eu-confirm-backdrop { position:fixed; inset:0; z-index:9999; display:flex; align-items:center; justify-content:center; padding:22px; background:rgba(12,10,24,.68); }
    .eu-confirm-card { width:min(100%,390px); padding:22px; border-radius:22px; background:var(--card-bg,#292438); color:var(--text,#fff); }
    .eu-report-reasons { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
    .eu-report-chip { border:1px solid rgba(155,140,245,.35); background:rgba(155,140,245,.12); color:inherit; border-radius:999px; padding:6px 12px; font-size:12.5px; cursor:pointer; }
    .eu-report-chip.active { background:linear-gradient(110deg,#d99adf,#9b8cf5); color:#241b35; font-weight:600; }
    .eu-report-input { width:100%; box-sizing:border-box; border-radius:12px; border:1px solid rgba(150,140,170,.32); background:rgba(0,0,0,.18); color:inherit; padding:10px 12px; font:inherit; }
    .eu-confirm-actions { display:flex; justify-content:flex-end; gap:10px; margin-top:18px; }
    .eu-confirm-actions button { min-height:40px; padding:0 16px; border:0; border-radius:12px; font:inherit; font-weight:600; cursor:pointer; }
    .eu-confirm-cancel { background:rgba(150,140,170,.2); color:inherit; }
    .eu-confirm-yes { background:linear-gradient(110deg,#d99adf,#9b8cf5); color:#241b35; }
  `;
  document.head.append(style);
}

function ensureModernAdminStyles() {
  if (document.getElementById('eu-modern-admin-css')) return;
  const style = document.createElement('style');
  style.id = 'eu-modern-admin-css';
  style.textContent = `
    .eu-adm-wrap { min-height:100dvh; background:#0b0d14; color:#eef2ff; padding:24px 16px 48px; font-family:system-ui,-apple-system,sans-serif; }
    .eu-adm-shell { max-width:1160px; margin:0 auto; }
    .eu-adm-top { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; padding:18px 22px; border-radius:20px; background:rgba(20,24,38,.9); border:1px solid rgba(148,163,184,.18); }
    .eu-adm-title { margin:0; font-size:20px; font-weight:700; }
    .eu-adm-sub { margin:3px 0 0; font-size:12.5px; color:#94a3b8; }
    .eu-adm-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:14px; margin:18px 0; }
    .eu-kpi { padding:18px; border-radius:18px; background:rgba(20,24,38,.85); border:1px solid rgba(148,163,184,.16); }
    .eu-kpi span { font-size:12px; color:#94a3b8; display:block; }
    .eu-kpi strong { font-size:28px; font-weight:800; margin-top:6px; display:block; color:#fff; }
    .eu-panel { margin-top:16px; padding:20px; border-radius:20px; background:rgba(20,24,38,.9); border:1px solid rgba(148,163,184,.16); }
    .eu-panel-head { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; margin-bottom:14px; }
    .eu-tabs { display:flex; gap:8px; flex-wrap:wrap; }
    .eu-tab { padding:8px 14px; border-radius:11px; border:1px solid rgba(148,163,184,.2); background:transparent; color:#cbd5e1; font-weight:600; font-size:13px; cursor:pointer; }
    .eu-tab.active { background:linear-gradient(135deg,#7c3aed,#2563eb); color:#fff; border-color:transparent; }
    .eu-table-wrap { overflow-x:auto; }
    .eu-table { width:100%; border-collapse:collapse; font-size:13px; }
    .eu-table th, .eu-table td { padding:12px 10px; border-bottom:1px solid rgba(148,163,184,.12); text-align:left; vertical-align:middle; }
    .eu-table th { color:#94a3b8; font-size:11.5px; text-transform:uppercase; }
    .eu-badge { display:inline-block; padding:4px 9px; border-radius:999px; font-size:11.5px; font-weight:700; }
    .b-ok { background:rgba(16,185,129,.18); color:#6ee7b7; }
    .b-warn { background:rgba(245,158,11,.2); color:#fcd34d; }
    .b-bad { background:rgba(244,63,94,.22); color:#fda4af; }
    .eu-actions { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
    .eu-btn { border:0; border-radius:9px; padding:7px 11px; font-size:12px; font-weight:600; cursor:pointer; background:rgba(99,102,241,.24); color:#e0e7ff; }
    .eu-btn.ok { background:rgba(16,185,129,.24); color:#a7f3d0; }
    .eu-btn.danger { background:rgba(244,63,94,.26); color:#fecdd3; }
    .eu-btn.primary { background:linear-gradient(135deg,#7c3aed,#2563eb); color:#fff; }
    .eu-input { padding:7px 10px; border-radius:9px; border:1px solid rgba(148,163,184,.25); background:rgba(15,23,42,.85); color:#fff; font-size:12.5px; }
    .eu-login-card { max-width:400px; margin:72px auto; padding:28px; border-radius:22px; background:rgba(20,24,38,.92); border:1px solid rgba(148,163,184,.2); }
    .eu-login-card form { display:flex; flex-direction:column; gap:12px; margin-top:16px; }
    .eu-login-card input { padding:12px 14px; border-radius:12px; border:1px solid rgba(148,163,184,.25); background:rgba(15,23,42,.9); color:#fff; }
  `;
  document.head.append(style);
}

function formatBanRemaining(bannedUntilMsOrIso) {
  const targetMs = typeof bannedUntilMsOrIso === 'number' ? bannedUntilMsOrIso : new Date(bannedUntilMsOrIso).getTime();
  const ms = targetMs - Date.now();
  if (ms <= 0) return 'Expired';
  const totalMins = Math.ceil(ms / 60000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function getLocalAbuseWarnings() {
  try {
    const raw = JSON.parse(localStorage.getItem(ABUSE_WARN_KEY(user?.id)) || '{}');
    if (raw.banUntil && Date.now() < raw.banUntil) return { count: MAX_ABUSE_WARNINGS, banUntil: raw.banUntil };
    if (raw.banUntil && Date.now() >= raw.banUntil) localStorage.removeItem(ABUSE_WARN_KEY(user?.id));
    return { count: Number(raw.count) || 0, banUntil: null };
  } catch { return { count: 0, banUntil: null }; }
}

async function recordAbuseAndMaybeBan() {
  const local = getLocalAbuseWarnings();
  const nextLocal = local.count + 1;
  let serverCount = nextLocal;
  let autoBanned = nextLocal >= MAX_ABUSE_WARNINGS;
  let banUntil = autoBanned ? Date.now() + BAN_DURATION_MS : null;
  const { data, error } = await safeRpc(supabase, 'record_auto_abuse_warning', { p_user_id: user.id });
  if (!error && data?.[0]) {
    serverCount = Number(data[0].warning_count || nextLocal);
    autoBanned = Boolean(data[0].auto_banned);
    banUntil = data[0].banned_until ? new Date(data[0].banned_until).getTime() : banUntil;
  }
  localStorage.setItem(ABUSE_WARN_KEY(user?.id), JSON.stringify({ count: serverCount, banUntil }));
  return { count: serverCount, bannedNow: autoBanned };
}

async function syncPeakActiveMembers(count) {
  const safeCount = Math.max(1, Number(count) || 1);
  if (safeCount > peakActiveMembersToday) peakActiveMembersToday = safeCount;
  if (!supabase || !user) return;
  const { data } = await safeRpc(supabase, 'record_peak_active_members', { p_count: safeCount });
  if (typeof data === 'number') peakActiveMembersToday = data;
}

function updateActiveMemberUi(count) {
  activeMemberCount = Math.max(1, Number(count) || 1);
  syncPeakActiveMembers(activeMemberCount);
  const el = $('#connectionStatus');
  if (el && currentView === 'chat' && !chatEnded) el.textContent = `${activeMemberCount} active members`;
}

async function joinSitePresence() {
  if (!supabase || !user) return;
  if (presenceChannel) { await presenceChannel.track({ user_id: user.id, view: currentView, at: Date.now() }); return; }
  presenceChannel = supabase.channel('eu-site-presence', { config: { presence: { key: user.id } } });
  const syncCount = () => updateActiveMemberUi(Object.keys(presenceChannel.presenceState() || {}).length || 1);
  presenceChannel
    .on('presence', { event: 'sync' }, syncCount)
    .on('presence', { event: 'join' }, syncCount)
    .on('presence', { event: 'leave' }, syncCount)
    .subscribe(async (status) => { if (status === 'SUBSCRIBED') { await presenceChannel.track({ user_id: user.id, view: currentView, at: Date.now() }); syncCount(); } });
}
function closeReactionBar() { activeReactionBar?.remove(); activeReactionBar = null; }
function closeReactionTray() { activeReactionTray?.remove(); activeReactionTray = null; }
function resetLeaveConfirm() { leaveConfirmArmed = false; clearTimeout(leaveConfirmTimer); leaveConfirmTimer = null; const btn = $('#leaveBtn'); if (btn) { btn.textContent = 'Leave chat'; btn.classList.remove('armed'); } }
function resetNextConfirm() { nextConfirmArmed = false; clearTimeout(nextConfirmTimer); nextConfirmTimer = null; const btn = $('#nextBtn'); if (btn) { btn.textContent = chatEnded ? '⟳ Find next stranger' : '⟳ Next stranger'; btn.classList.remove('armed'); } }

function stopTimers() { clearInterval(matchTimer); clearInterval(heartbeatTimer); clearInterval(messagePollTimer); matchTimer = heartbeatTimer = messagePollTimer = null; }
async function removeChatChannels() {
  const mc = messageChannel, cc = chatChannel;
  messageChannel = chatChannel = null;
  try { if (mc) await supabase?.removeChannel(mc); } catch (_) {}
  try { if (cc) await supabase?.removeChannel(cc); } catch (_) {}
}
function resetMessageTracking() {
  closeReactionBar(); closeReactionTray(); resetLeaveConfirm(); resetNextConfirm();
  lastMessageAt = null;
  roomOpenedAt = new Date().toISOString();
  renderedMessageIds.clear(); renderingMessageIds.clear(); scannedAbuseMessageIds.clear(); messageCache.clear();
}
function setNotice(message, kind = 'error') { const el = $('#chatNotice') || $('#pageNotice'); if (el) { el.textContent = message || ''; el.dataset.kind = kind; } }

function setReplyTarget(m) {
  if (!m) return clearReply();
  replyTarget = { id: m.id, body: m.body, sender_id: m.sender_id };
  const box = $('#replyPreview');
  if (!box) return;
  const who = m.sender_id === user?.id ? 'You' : 'Stranger';
  box.innerHTML = `<div class="reply-preview-text">Replying to <strong>${esc(who)}</strong>: ${esc(m.body)}</div><button type="button" class="reply-cancel-btn" id="cancelReplyBtn" aria-label="Cancel reply">✕</button>`;
  box.hidden = false;
  box.querySelector('#cancelReplyBtn')?.addEventListener('click', clearReply);
  $('#messageInput')?.focus();
}

function clearReply() {
  replyTarget = null;
  const p = $('#replyPreview');
  if (p) { p.hidden = true; p.innerHTML = ''; }
}

document.addEventListener('click', (e) => {
  if (activeReactionBar && !e.target.closest('.eu-quick-reactions, .eu-react-corner')) closeReactionBar();
  const picker = $('#emojiPicker');
  if (picker && !picker.hidden && !e.target.closest('#emojiPicker, #emojiBtn')) { picker.hidden = true; delete picker.dataset.reactMessageId; }
  if (leaveConfirmArmed && !e.target.closest('#leaveBtn')) resetLeaveConfirm();
  if (nextConfirmArmed && !e.target.closest('#nextBtn')) resetNextConfirm();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeReactionBar(); closeReactionTray(); resetLeaveConfirm(); resetNextConfirm(); clearReply();
    $('#reportModal')?.remove();
    const picker = $('#emojiPicker');
    if (picker) { picker.hidden = true; delete picker.dataset.reactMessageId; }
  }
});

function shell(content) {
  ensureChatEnhancementStyles();
  app.innerHTML = `
    <main class="page">
      <header class="topbar">
        <a class="brand-mini" href="#home" id="brandHome" title="Go to Home">${euLogoSvg()}<span>EU STRANGER</span></a>
        <div class="top-actions"><button class="icon-btn" id="themeBtn" aria-label="Change theme">☼</button></div>
      </header>
      ${content}
      <footer>
        <a href="#" data-info="About">About</a><span>·</span>
        <a href="#" data-info="Help">Help</a><span>·</span>
        <a href="#" data-info="Rules">Rules</a><span>·</span>
        <a href="#" data-info="Privacy">Privacy</a>
      </footer>
    </main>
  `;
  document.documentElement.dataset.theme = localStorage.getItem('eu-theme') || 'light';
  $('#brandHome')?.addEventListener('click', (e) => { e.preventDefault(); currentView === 'chat' ? leaveChat(false) : homeView(); });
  $('#themeBtn')?.addEventListener('click', () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; localStorage.setItem('eu-theme', next); document.documentElement.dataset.theme = next; });
  document.querySelectorAll('[data-info]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); showInfo(a.dataset.info); }));
}

function homeView() {
  chatEnded = false; leavingBusy = false; matchingBusy = false;
  stopTimers(); removeChatChannels(); resetMessageTracking();
  currentView = 'home'; chatId = null; roomOpenedAt = null; replyTarget = null;
  shell(`<section class="hero-card"><div class="hero-art"><span>💬</span><i>✨</i><b>💗</b></div><p class="eyebrow">A LITTLE CHAT, A NEW CONNECTION</p><h1>Someone new is just a hello away.</h1><p class="subhead">Meet a random stranger. Share a smile. Keep it kind.</p><div class="feature-pills"><span>💜 Anonymous</span><span>🌸 Text only</span><span>🫧 Temporary chats</span></div><button class="start-btn" id="startBtn">Start chatting <span>→</span></button><p class="privacy-note">Never share passwords, phone numbers, addresses or personal contact details.</p></section>`);
  $('#startBtn').addEventListener('click', () => rulesView());
}

function rulesView() {
  currentView = 'rules';
  shell(`<section class="rules-wrap"><button class="back-btn" id="backHome">← <span>Before you start</span></button><div class="rules-card"><div class="rule-row"><strong>BE KIND</strong><span>No harassment, threats, bullying or hate.</span></div><div class="rule-row"><strong>STAY PRIVATE</strong><span>No phone numbers, usernames, links or social accounts.</span></div><div class="rule-row"><strong>TEXT ONLY</strong><span>No photos, videos, files or voice messages.</span></div><div class="rule-row"><strong>NO SPAM</strong><span>No ads, scams, selling or automated messages.</span></div><div class="rule-row"><strong>REPORT</strong><span>Report rule breakers to help keep the community safe.</span></div></div><p class="muted rules-note">Chats are temporary. Safety reports may be retained for moderation.</p><label class="agree"><input type="checkbox" id="agreeBox"><span>I agreed to the community rules.</span></label><button class="start-btn full" id="confirmStart" disabled>Agree & find a stranger</button><p class="error-text" id="rulesError"></p></section>`);
  $('#backHome').addEventListener('click', homeView);
  $('#agreeBox').addEventListener('change', (e) => { $('#confirmStart').disabled = !e.target.checked; });
  $('#confirmStart').addEventListener('click', () => { markRulesAccepted(); startMatching(false); });
}

async function connect() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new Error('Supabase URL / anon key is missing.');
  if (!supabase) supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (session?.user) user = session.user;
  else { const { data, error } = await supabase.auth.signInAnonymously(); if (error) throw error; user = data.user; }
  await safeRpc(supabase, 'ensure_eu_profile');
  await safeRpc(supabase, 'eu_heartbeat');

  const { data: profile } = await supabase.from('profiles').select('is_banned,is_blocked,is_permanent_banned,banned_until').eq('user_id', user.id).maybeSingle();
  if (!profile?.is_banned && !profile?.is_permanent_banned && !profile?.is_blocked) localStorage.removeItem(ABUSE_WARN_KEY(user.id));
  if (profile?.is_permanent_banned) throw new Error('This account is permanently banned.');
  if (profile?.is_blocked) throw new Error('This account is blocked by admin.');
  if (profile?.banned_until && new Date(profile.banned_until).getTime() <= Date.now()) {
    try { await supabase.from('profiles').update({ is_banned: false, ban_type: 'none', banned_until: null, warning_count: 0 }).eq('user_id', user.id); } catch (_) {}
    localStorage.removeItem(ABUSE_WARN_KEY(user.id));
  } else if (profile?.is_banned) {
    throw new Error(`This account is temporarily banned.${profile?.banned_until ? ` Remaining: ${formatBanRemaining(profile.banned_until)}.` : ''}`);
  }
  const localBan = getLocalAbuseWarnings();
  if (localBan.banUntil) throw new Error(`This account is temporarily banned. Remaining: ${formatBanRemaining(localBan.banUntil)}.`);
  await joinSitePresence();
}

async function startMatching(fromHomeDirect = false) {
  if (fromHomeDirect) {
    currentView = 'matching';
    shell(`<section class="matching-card"><div class="spinner"></div><h2>Connecting…</h2><p class="muted" id="matchStatus">Starting your session…</p></section>`);
  }
  const btn = $('#confirmStart');
  if (btn) { btn.disabled = true; btn.textContent = 'Connecting…'; }
  try {
    await connect();
    await matchNext();
  } catch (e) {
    if (fromHomeDirect) {
      shell(`<section class="matching-card"><h2>Could not connect</h2><p class="error-text">${esc(e.message || 'Connection failed.')}</p><button class="secondary-btn" id="retryHome">Back to Home</button></section>`);
      $('#retryHome')?.addEventListener('click', homeView);
    } else if ($('#rulesError')) {
      $('#rulesError').textContent = e.message || 'Could not connect.';
      if (btn) { btn.disabled = false; btn.textContent = 'Agree & find a stranger'; }
    }
  }
}

async function verifyRoomMembership(roomId) {
  if (!roomId || !user) return false;
  const { data: room } = await supabase.from('chats').select('id,status').eq('id', roomId).maybeSingle();
  if (!room || room.status !== 'active') return false;
  const { data: members } = await supabase.from('chat_members').select('user_id,active').eq('chat_id', roomId).eq('active', true);
  const uniqueIds = new Set((members || []).map((m) => m.user_id));
  return uniqueIds.has(user.id) && uniqueIds.size >= 2;
}

async function matchNext() {
  stopTimers(); await removeChatChannels(); resetMessageTracking();
  currentView = 'matching'; chatId = null; chatEnded = false; matchingBusy = false; leavingBusy = false;
  shell(`<section class="matching-card"><div class="spinner"></div><h2>Finding your person…</h2><p class="muted" id="matchStatus">Waiting for another person who is online.</p><button class="secondary-btn" id="cancelMatch">Cancel</button></section>`);
  $('#cancelMatch').addEventListener('click', async () => { stopTimers(); await safeRpc(supabase, 'cancel_matching'); homeView(); });

  const check = async () => {
    if (matchingBusy || currentView !== 'matching') return;
    matchingBusy = true;
    try {
      const { data, error } = await safeRpc(supabase, 'find_or_create_chat');
      if (error) throw error;
      if (data?.status === 'banned') throw new Error('This account is temporarily banned.');
      if (data?.status === 'matched' && data.chat_id) {
        const valid = await verifyRoomMembership(data.chat_id);
        if (!valid) {
          if ($('#matchStatus')) $('#matchStatus').textContent = 'Waiting for another person who is online.';
          return;
        }
        stopTimers();
        chatId = data.chat_id;
        await openChat();
      } else if (data?.status === 'waiting') {
        if ($('#matchStatus')) $('#matchStatus').textContent = 'You are in the queue.';
      } else {
        throw new Error(data?.message || 'Unexpected matching response.');
      }
    } catch (e) {
      if ($('#matchStatus')) $('#matchStatus').textContent = e.message || 'Matching failed.';
      stopTimers();
    } finally {
      matchingBusy = false;
    }
  };
  await check();
  if (currentView === 'matching') {
    matchTimer = setInterval(check, 2400);
    heartbeatTimer = setInterval(async () => {
      await safeRpc(supabase, 'eu_heartbeat');
      try { await presenceChannel?.track({ user_id: user.id, view: currentView, at: Date.now() }); } catch (_) {}
    }, 15000);
  }
}

async function openChat() {
  currentView = 'chat';
  chatEnded = false;
  leavingBusy = false;
  matchingBusy = false;
  replyTarget = null;
  resetMessageTracking();

  const activeRoomId = chatId;
  shell(`<section class="chat-shell"><div class="chat-head"><div class="stranger-avatar">👤</div><div class="chat-person"><strong>EU Stranger</strong><div class="status"><i class="live-dot"></i><span id="connectionStatus">${activeMemberCount} active members</span></div></div><button class="more-btn" id="chatMenuBtn" aria-label="Chat options">•••</button></div><div class="chat-intro">You are connected! Say hello 💜</div><div class="messages" id="messages"><div class="empty-chat">Your conversation starts here ✨</div></div><div class="typing-line" id="typingLine"></div><div class="eu-chat-ended" id="chatEndedNotice" hidden>Stranger left the conversation.</div><div class="reply-preview" id="replyPreview" hidden></div><div class="chat-notice" id="chatNotice" role="status"></div><form class="composer" id="composer"><button type="button" class="emoji-open" id="emojiBtn" aria-label="Choose emoji">☺</button><input id="messageInput" maxlength="1000" autocomplete="off" placeholder="Write a message…" aria-label="Message"><button class="send-btn" id="sendBtn" type="submit" aria-label="Send message">➤</button></form><div class="composer-bottom"><button id="nextBtn" type="button" class="next-btn">⟳ Next stranger</button><button id="leaveBtn" type="button" class="leave-btn">Leave chat</button></div><div class="emoji-picker eu-emoji-picker" id="emojiPicker" hidden></div></section>`);

  $('#nextBtn').addEventListener('click', confirmNext);
  $('#leaveBtn').addEventListener('click', confirmLeave);
  $('#chatMenuBtn').addEventListener('click', showChatMenu);
  $('#composer').addEventListener('submit', sendMessage);
  $('#emojiBtn').addEventListener('click', toggleEmojiPicker);
  const picker = $('#emojiPicker');
  if (picker) { picker.dataset.tabIndex = '0'; picker.innerHTML = buildEmojiPickerHtml(0); bindEmojiPickerEvents(); }
  $('#messageInput').addEventListener('input', sendTyping);

  await joinSitePresence();
  await loadMessages(true);
  await subscribeChat();

  messagePollTimer = setInterval(async () => {
    if (currentView !== 'chat' || chatId !== activeRoomId || chatEnded) return;
    await loadMessages(false);
  }, 2500);

  heartbeatTimer = setInterval(async () => {
    if (currentView !== 'chat' || chatId !== activeRoomId) return;
    await safeRpc(supabase, 'eu_heartbeat');
  }, 15000);
}

function attachReplyGestures(el, m) {
  let startX = 0, startY = 0, dx = 0, tracking = false, pressTimer = null, longPressed = false;
  const bubble = el.querySelector('.bubble');
  if (!bubble) return;

  el.addEventListener('touchstart', (e) => {
    if (e.target.closest('[data-react], [data-reaction]')) return;
    const t = e.touches?.[0];
    if (!t) return;
    startX = t.clientX; startY = t.clientY; dx = 0; tracking = true; longPressed = false;
    el.classList.add('swiping');
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      if (tracking && Math.abs(dx) < 8) { longPressed = true; setReplyTarget(m); }
    }, 450);
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    const t = e.touches?.[0];
    if (!t) return;
    const moveX = t.clientX - startX;
    const moveY = t.clientY - startY;
    if (Math.abs(moveY) > 24 && Math.abs(moveX) < 18) return;
    if (moveX > 0) {
      dx = Math.min(moveX, 78);
      el.style.transform = `translateX(${dx}px)`;
      el.classList.toggle('reply-ready', dx >= 46);
    }
  }, { passive: true });

  const finishTouch = () => {
    clearTimeout(pressTimer);
    if (!tracking) return;
    tracking = false;
    el.classList.remove('swiping');
    const shouldReply = dx >= 46;
    dx = 0; el.style.transform = ''; el.classList.remove('reply-ready');
    if (shouldReply && !longPressed) setReplyTarget(m);
  };

  el.addEventListener('touchend', finishTouch);
  el.addEventListener('touchcancel', finishTouch);
  bubble.addEventListener('click', (e) => {
    if (e.target.closest('[data-react], [data-reaction]')) return;
    if (longPressed) { longPressed = false; return; }
    setReplyTarget(m);
  });
}

async function scanStrangerMessageForAbuse(m) {
  if (!m || m.sender_id === user.id || scannedAbuseMessageIds.has(m.id) || !isAbusive(m.body)) return;
  scannedAbuseMessageIds.add(m.id);
  await safeRpc(supabase, 'record_auto_abuse_warning', { p_user_id: m.sender_id });
}

async function loadMessages(initial = false) {
  if (!chatId || currentView !== 'chat') return;
  const activeRoomId = chatId;
  let q = supabase.from('messages').select('id,chat_id,sender_id,body,created_at,delivered_at,seen_at,reply_to').eq('chat_id', activeRoomId).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(200);
  if (roomOpenedAt) q = q.gte('created_at', roomOpenedAt);
  if (!initial && lastMessageAt) q = q.gte('created_at', lastMessageAt);
  const { data, error } = await q;
  if (error || chatId !== activeRoomId) return;
  for (const m of data || []) { if (m.chat_id === activeRoomId && !renderedMessageIds.has(m.id)) { await scanStrangerMessageForAbuse(m); await renderMessage(m); } }
  if (initial) scrollMessages();
  if (document.visibilityState === 'visible') await markIncomingSeen();
}

async function renderMessage(m) {
  if (currentView !== 'chat' || m.chat_id !== chatId) return;
  if (roomOpenedAt && new Date(m.created_at).getTime() < new Date(roomOpenedAt).getTime()) return;
  const box = $('#messages');
  if (!box || renderedMessageIds.has(m.id) || renderingMessageIds.has(m.id)) return;
  renderingMessageIds.add(m.id);
  try {
    messageCache.set(m.id, m);
    await scanStrangerMessageForAbuse(m);
    box.querySelector('.empty-chat')?.remove();
    let reply = '';
    if (m.reply_to) {
      const cached = messageCache.get(m.reply_to);
      if (cached) reply = `<div class="quoted">${cached.sender_id === user.id ? 'You' : 'Stranger'}: ${esc(cached.body)}</div>`;
      else {
        const { data: r } = await supabase.from('messages').select('body,sender_id').eq('id', m.reply_to).eq('chat_id', chatId).maybeSingle();
        if (r) reply = `<div class="quoted">${r.sender_id === user.id ? 'You' : 'Stranger'}: ${esc(r.body)}</div>`;
      }
    }
    const mine = m.sender_id === user.id;
    const { data: reactions } = await supabase.from('message_reactions').select('user_id,emoji').eq('message_id', m.id);
    const el = document.createElement('article');
    el.className = `message-row ${mine ? 'mine' : 'theirs'}`; el.dataset.messageId = m.id;
    el.innerHTML = `<span class="eu-reply-cue" aria-hidden="true">↩</span><div class="bubble ${mine ? 'mine' : 'theirs'}"><button type="button" class="eu-react-corner" data-react="${m.id}" aria-label="React">☺</button>${reply}<div class="bubble-body">${esc(m.body)}</div><div class="bubble-meta"><time>${time(m.created_at)}</time>${mine ? `<span class="receipt" data-receipt="${m.id}">${receipt(m)}</span>` : ''}</div>${renderReactions(reactions || [], m.id)}</div>`;
    box.append(el); renderedMessageIds.add(m.id); lastMessageAt = m.created_at;
    attachReplyGestures(el, m);
    el.querySelector('[data-react]')?.addEventListener('click', (e) => { e.stopPropagation(); showReactions(m.id, e.currentTarget); });
    el.querySelectorAll('[data-reaction]').forEach((b) => b.addEventListener('click', () => toggleReaction(m.id, b.dataset.reaction)));
    if (!mine) await safeRpc(supabase, 'mark_chat_message_delivered', { p_message_id: m.id });
    scrollMessages();
  } finally { renderingMessageIds.delete(m.id); }
}

function receipt(m) { return m.seen_at ? '✓✓ Seen' : (m.delivered_at ? '✓✓ Delivered' : '✓ Sent'); }
function renderReactions(rows, id) {
  const unique = [...new Set(rows.map((r) => r.emoji))];
  if (!unique.length) return '';
  return `<div class="reactions">${unique.map((e) => `<button type="button" class="reaction ${rows.some((r) => r.emoji === e && r.user_id === user.id) ? 'selected' : ''}" data-reaction="${esc(e)}" data-for="${id}">${esc(e)} ${rows.filter((r) => r.emoji === e).length}</button>`).join('')}</div>`;
}
async function subscribeChat() {
  await removeChatChannels();
  const id = chatId;
  messageChannel = supabase.channel(`eu-messages-${id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `chat_id=eq.${id}` }, async (p) => {
      if (chatId === id && p.new.chat_id === id) {
        await renderMessage(p.new);
        if (p.new.sender_id !== user.id && document.visibilityState === 'visible') {
          await safeRpc(supabase, 'mark_chat_message_seen', { p_message_id: p.new.id });
        }
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `chat_id=eq.${id}` }, (p) => {
      if (chatId !== id) return;
      const r = document.querySelector(`[data-receipt="${p.new.id}"]`);
      if (r) r.textContent = receipt(p.new);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, (p) => {
      if (chatId !== id) return;
      const mid = p.new?.message_id || p.old?.message_id;
      if (mid && document.querySelector(`[data-message-id="${mid}"]`)) refreshReactions(mid);
    })
    .subscribe();

  chatChannel = supabase.channel(`eu-chat-${id}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chats', filter: `id=eq.${id}` }, (p) => {
      if (chatId === id && p.new?.id === id && p.new?.status === 'ended') strangerLeft();
    })
    .on('broadcast', { event: 'typing' }, (p) => {
      if (chatId !== id) return;
      const line = $('#typingLine');
      if (line && p.payload?.user_id !== user.id) {
        line.textContent = 'Stranger is typing…';
        clearTimeout(typingTimeout);
        typingTimeout = setTimeout(() => { if ($('#typingLine')) $('#typingLine').textContent = ''; }, 1800);
      }
    })
    .subscribe();
}

async function refreshReactions(id) {
  const { data } = await supabase.from('message_reactions').select('user_id,emoji').eq('message_id', id);
  const bubble = document.querySelector(`[data-message-id="${id}"] .bubble`);
  if (!bubble) return;
  bubble.querySelector('.reactions')?.remove();
  const html = renderReactions(data || [], id);
  if (html) bubble.insertAdjacentHTML('beforeend', html);
  bubble.querySelectorAll('[data-reaction]').forEach((b) => b.addEventListener('click', () => toggleReaction(id, b.dataset.reaction)));
}

function openWhatsAppReactionTray(messageId) {
  closeReactionTray();
  const backdrop = document.createElement('div'); backdrop.className = 'eu-wa-tray-backdrop';
  backdrop.innerHTML = `<div class="eu-wa-tray"><div class="eu-wa-tray-head"><span>Reactions</span><button type="button" class="eu-wa-tray-close">×</button></div><div class="eu-wa-tray-scroll">${WHATSAPP_EMOJI_GROUPS.map((g) => `<div class="eu-wa-group-title">${esc(g.label)}</div><div class="eu-wa-grid">${g.items.map((e) => `<button type="button" data-tray-emoji="${esc(e)}">${esc(e)}</button>`).join('')}</div>`).join('')}</div></div>`;
  document.body.append(backdrop); activeReactionTray = backdrop;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeReactionTray(); });
  backdrop.querySelector('.eu-wa-tray-close')?.addEventListener('click', closeReactionTray);
  backdrop.querySelectorAll('[data-tray-emoji]').forEach((btn) => btn.addEventListener('click', async () => { const emoji = btn.dataset.trayEmoji; closeReactionTray(); await toggleReaction(messageId, emoji); }));
}

function showReactions(id, anchorEl) {
  const same = activeReactionBar?.dataset.messageId === String(id); closeReactionBar(); if (same) return;
  const bar = document.createElement('div'); bar.className = 'eu-quick-reactions'; bar.dataset.messageId = String(id);
  bar.innerHTML = `${QUICK_REACTIONS.map((e) => `<button type="button" data-quick-emoji="${e}">${e}</button>`).join('')}<button type="button" class="eu-more-emoji" data-more-emoji>+</button>`;
  document.body.append(bar); activeReactionBar = bar;
  const rect = anchorEl?.getBoundingClientRect(), barRect = bar.getBoundingClientRect(), pad = 10;
  let left = rect ? rect.left + rect.width / 2 - barRect.width / 2 : window.innerWidth / 2 - barRect.width / 2;
  left = Math.max(pad, Math.min(left, window.innerWidth - barRect.width - pad));
  let top = rect ? rect.top - barRect.height - 10 : 80;
  if (top < pad && rect) top = rect.bottom + 10;
  bar.style.left = `${left}px`; bar.style.top = `${top}px`;
  bar.querySelectorAll('[data-quick-emoji]').forEach((btn) => btn.addEventListener('click', async () => { const emoji = btn.dataset.quickEmoji; closeReactionBar(); await toggleReaction(id, emoji); }));
  bar.querySelector('[data-more-emoji]')?.addEventListener('click', () => { closeReactionBar(); openWhatsAppReactionTray(id); });
}

async function toggleReaction(id, emoji) { const { error } = await safeRpc(supabase, 'toggle_message_reaction', { p_message_id: id, p_emoji: emoji }); if (error) setNotice(error.message); else { setNotice('', 'success'); await refreshReactions(id); } }
function toggleEmojiPicker() { const p = $('#emojiPicker'); if (!p) return; delete p.dataset.reactMessageId; const nextHidden = !p.hidden; p.hidden = nextHidden; if (!nextHidden) { p.innerHTML = buildEmojiPickerHtml(Number(p.dataset.tabIndex || 0)); bindEmojiPickerEvents(); } }
async function insertEmoji(e) { saveRecentEmoji(e); const p = $('#emojiPicker'); const mid = p?.dataset.reactMessageId; if (mid) { delete p.dataset.reactMessageId; p.hidden = true; await toggleReaction(mid, e); return; } const i = $('#messageInput'); i.value += e; i.focus(); }

let typingSentAt = 0;
async function sendTyping() { if (!chatChannel || Date.now() - typingSentAt < 900) return; typingSentAt = Date.now(); try { await chatChannel.send({ type: 'broadcast', event: 'typing', payload: { user_id: user.id } }); } catch (_) {} }

async function sendMessage(e) {
  e.preventDefault();
  const input = $('#messageInput'), body = input.value.trim();
  if (!body || !chatId || sendingBusy || chatEnded) return;
  const localBan = getLocalAbuseWarnings();
  if (localBan.banUntil) { setNotice(`This account is banned (${formatBanRemaining(localBan.banUntil)}).`); chatEnded = true; setTimeout(() => homeView(), 1200); return; }

  sendingBusy = true; input.disabled = true; $('#sendBtn').disabled = true;
  if (containsAnyNumber(body)) { setNotice('Numbers are not allowed in chat.'); sendingBusy = false; input.disabled = chatEnded; $('#sendBtn').disabled = chatEnded; input?.focus(); return; }
  if (containsUsername(body)) { setNotice('Usernames (@username) are not allowed in chat.'); sendingBusy = false; input.disabled = chatEnded; $('#sendBtn').disabled = chatEnded; input?.focus(); return; }
  if (containsPhoneNumber(body)) { setNotice('Phone number share is not allowed.'); sendingBusy = false; input.disabled = chatEnded; $('#sendBtn').disabled = chatEnded; input?.focus(); return; }
  if (isAbusive(body)) {
    const res = await recordAbuseAndMaybeBan();
    setNotice(res.bannedNow ? '5 warnings reached. Auto-banned for 24 hours.' : `Abusive word blocked. Warning ${res.count} of ${MAX_ABUSE_WARNINGS}.`);
    if (res.bannedNow) { chatEnded = true; setTimeout(() => homeView(), 1400); }
    sendingBusy = false; input.disabled = chatEnded; $('#sendBtn').disabled = chatEnded; input?.focus(); return;
  }

  try {
    const { data, error } = await safeRpc(supabase, 'send_chat_message', { p_chat_id: chatId, p_body: body, p_reply_to: replyTarget?.id || null });
    if (error) throw error;
    if (data?.status === 'sent') {
      input.value = ''; clearReply(); setNotice('', 'success'); await loadMessages(false);
    } else {
      const reason = data?.reason || 'Message was not accepted.';
      setNotice(reason);
      if (/ended|inactive|member|not found|closed/i.test(reason)) strangerLeft('This chat session is no longer active.');
    }
  } catch (err) { setNotice(err.message || 'Message could not be sent.'); }
  finally { sendingBusy = false; if ($('#messageInput')) $('#messageInput').disabled = chatEnded; if ($('#sendBtn')) $('#sendBtn').disabled = chatEnded; if (!chatEnded) input?.focus(); }
}

async function markIncomingSeen() {
  if (!chatId || !user || currentView !== 'chat') return;
  const { data } = await supabase.from('messages').select('id').eq('chat_id', chatId).neq('sender_id', user.id).is('seen_at', null).limit(100);
  for (const m of data || []) await safeRpc(supabase, 'mark_chat_message_seen', { p_message_id: m.id });
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && currentView === 'chat') { loadMessages(false); markIncomingSeen(); } });

function confirmNext(e) {
  e?.preventDefault(); e?.stopPropagation();
  if (chatEnded) { resetNextConfirm(); leaveChat(true); return; }
  const btn = $('#nextBtn'); if (!btn) return;
  if (!nextConfirmArmed) { resetLeaveConfirm(); nextConfirmArmed = true; btn.textContent = 'Sure, next?'; btn.classList.add('armed'); clearTimeout(nextConfirmTimer); nextConfirmTimer = setTimeout(resetNextConfirm, 4500); return; }
  resetNextConfirm(); leaveChat(true);
}

function confirmLeave(e) {
  e?.preventDefault(); e?.stopPropagation();
  const btn = $('#leaveBtn'); if (!btn) return;
  if (!leaveConfirmArmed) { resetNextConfirm(); leaveConfirmArmed = true; btn.textContent = 'Sure?'; btn.classList.add('armed'); clearTimeout(leaveConfirmTimer); leaveConfirmTimer = setTimeout(resetLeaveConfirm, 4500); return; }
  resetLeaveConfirm(); leaveChat(false);
}

async function leaveChat(continueMatching = false) {
  if (leavingBusy) return;
  leavingBusy = true;
  const oldId = chatId;
  stopTimers(); matchingBusy = false; chatEnded = false; chatId = null; roomOpenedAt = null; replyTarget = null;
  resetMessageTracking();
  await removeChatChannels();
  if (oldId && supabase) await safeRpc(supabase, 'leave_chat', { p_chat_id: oldId });
  leavingBusy = false;
  if (continueMatching) await matchNext(); else homeView();
}

function showChatMenu() {
  if (!chatId) return;
  $('#reportModal')?.remove();
  const reasons = ['Abusive / vulgar', 'Harassment', 'Spam / links', 'Underage / unsafe'];
  let selectedReason = reasons[0];
  const overlay = document.createElement('div'); overlay.className = 'eu-confirm-backdrop'; overlay.id = 'reportModal';
  overlay.innerHTML = `<div class="eu-confirm-card"><h3>Report stranger</h3><div class="eu-report-reasons">${reasons.map((r, i) => `<button type="button" class="eu-report-chip ${i === 0 ? 'active' : ''}" data-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div><input type="text" class="eu-report-input" id="reportDetails" maxlength="240" placeholder="Optional details…"><div class="eu-confirm-actions"><button type="button" class="eu-confirm-cancel" id="reportCancel">Cancel</button><button type="button" class="eu-confirm-yes" id="reportSubmit">Submit report</button></div></div>`;
  document.body.append(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('#reportCancel').addEventListener('click', close);
  overlay.querySelectorAll('.eu-report-chip').forEach((chip) => chip.addEventListener('click', () => { overlay.querySelectorAll('.eu-report-chip').forEach((c) => c.classList.remove('active')); chip.classList.add('active'); selectedReason = chip.dataset.reason; }));
  overlay.querySelector('#reportSubmit').addEventListener('click', async () => {
    const extra = overlay.querySelector('#reportDetails')?.value.trim();
    const finalReason = extra ? `${selectedReason}: ${extra}` : selectedReason;
    close();
    const { data: members } = await supabase.from('chat_members').select('user_id').eq('chat_id', chatId).neq('user_id', user.id).limit(1);
    const targetUid = members?.[0]?.user_id || null;
    const { error } = await safeRpc(supabase, 'report_chat_user', { p_chat_id: chatId, p_reason: finalReason });
    if (error && targetUid) { try { await supabase.from('reports').insert({ reported_user_id: targetUid, reporter_user_id: user.id, chat_id: chatId, reason: finalReason, source: 'manual_menu', status: 'pending' }); } catch (_) {} }
    await leaveChat(false);
  });
}

function strangerLeft(message = 'Stranger left the conversation.') {
  if (currentView !== 'chat' || chatEnded) return;
  chatEnded = true; leavingBusy = false;
  stopTimers(); removeChatChannels();
  if ($('#connectionStatus')) $('#connectionStatus').textContent = 'Stranger left';
  if ($('#chatEndedNotice')) { $('#chatEndedNotice').textContent = `${message} Tap Find next stranger to meet someone new.`; $('#chatEndedNotice').hidden = false; }
  if ($('#messageInput')) $('#messageInput').disabled = true;
  if ($('#sendBtn')) $('#sendBtn').disabled = true;
  resetNextConfirm();
}

function scrollMessages() { const b = $('#messages'); if (b) b.scrollTop = b.scrollHeight; }
function showInfo(type) { alert(`${type}\n\nEU Stranger anonymous chat.`); }

function renderAdminLogin(errorMsg = '') {
  ensureModernAdminStyles(); currentView = 'admin-login';
  app.innerHTML = `<div class="eu-adm-wrap"><div class="eu-login-card"><h2 class="eu-adm-title">Admin Console</h2><p class="eu-adm-sub">Authorized Gmail & password only.</p><form id="admLoginForm"><input type="email" id="admEmail" required autocomplete="username" placeholder="Admin Gmail"><input type="password" id="admPass" required autocomplete="current-password" placeholder="Password"><button type="submit" class="eu-btn primary" style="padding:12px;">Sign in</button></form><p style="color:#fda4af;font-size:13px;margin-top:10px;">${esc(errorMsg)}</p></div></div>`;
  $('#admLoginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const client = getAdminClient();
    const { data, error } = await client.auth.signInWithPassword({ email: $('#admEmail').value.trim(), password: $('#admPass').value });
    if (error || !data?.user) return renderAdminLogin(error?.message || 'Invalid login.');
    const { data: adminRow } = await client.from('admin_users').select('user_id').eq('user_id', data.user.id).maybeSingle();
    if (!adminRow) { await client.auth.signOut(); return renderAdminLogin('Access denied.'); }
    await renderAdminDashboard('reports');
  });
}

async function renderAdminDashboard(activeTab = 'reports') {
  ensureModernAdminStyles(); currentView = 'admin-panel';
  const client = getAdminClient();
  const dToday = getDhakaDateOffset(0), dYesterday = getDhakaDateOffset(1), dDayBefore = getDhakaDateOffset(2);

  const [statsRes, reportsRes, profilesRes] = await Promise.all([
    client.from('daily_member_stats').select('stat_date,peak_active_members').in('stat_date', [dToday, dYesterday, dDayBefore]),
    safeRpc(client, 'admin_list_reports', { p_limit: 100, p_include_resolved: adminIncludeResolved }),
    safeRpc(client, 'admin_list_profiles', { p_limit: 100, p_include_inactive: adminIncludeInactive })
  ]);

  const statsRows = statsRes.data || [];
  const reports = reportsRes.data || [];
  const profiles = profilesRes.data || [];
  const statMap = Object.fromEntries(statsRows.map((r) => [r.stat_date, Number(r.peak_active_members || 0)]));
  const todayCount = Math.max(peakActiveMembersToday, statMap[dToday] || 0);
  const yesterdayCount = statMap[dYesterday] || 0;
  const dayBeforeCount = statMap[dDayBefore] || 0;
  const pendingReports = reports.filter((r) => (r.status || 'pending') === 'pending').length;

  app.innerHTML = `<div class="eu-adm-wrap"><div class="eu-adm-shell"><header class="eu-adm-top"><div><h1 class="eu-adm-title">EU Stranger · Moderation Studio</h1><p class="eu-adm-sub">Manual reports only · Live active users only · Minute bans & unban</p></div><div class="eu-actions"><button class="eu-btn" id="admRefresh">Refresh</button><button class="eu-btn danger" id="admLogout">Sign out</button></div></header><section class="eu-adm-grid"><div class="eu-kpi"><span>Active Today (${esc(dToday)})</span><strong>${todayCount}</strong></div><div class="eu-kpi"><span>Active Yesterday (${esc(dYesterday)})</span><strong>${yesterdayCount}</strong></div><div class="eu-kpi"><span>Day Before (${esc(dDayBefore)})</span><strong>${dayBeforeCount}</strong></div><div class="eu-kpi"><span>Manual Reports</span><strong>${pendingReports}</strong></div></section><section class="eu-panel"><div class="eu-panel-head"><div class="eu-tabs"><button class="eu-tab ${activeTab === 'reports' ? 'active' : ''}" data-tab="reports">Manual Reports (${reports.length})</button><button class="eu-tab ${activeTab === 'users' ? 'active' : ''}" data-tab="users">Active Users (${profiles.length})</button></div><div class="eu-actions"><button class="eu-btn" id="toggleDebugFilter">${activeTab === 'reports' ? (adminIncludeResolved ? 'Hide Solved' : 'Show Solved') : (adminIncludeInactive ? 'Active Only' : 'Show All')}</button><span id="admStatusMsg" style="font-size:12.5px;color:#6ee7b7;"></span></div></div><div id="admTabBody"></div></section></div></div>`;

  const body = $('#admTabBody');
  const setAdmMsg = (msg, bad = false) => { const el = $('#admStatusMsg'); if (el) { el.style.color = bad ? '#fda4af' : '#6ee7b7'; el.textContent = msg; } };

  if (activeTab === 'reports') {
    body.innerHTML = `<div class="eu-table-wrap"><table class="eu-table"><thead><tr><th>User</th><th>Reason</th><th>Status</th><th>Note</th><th>Review</th></tr></thead><tbody>${reports.map((r) => `<tr><td><code>${esc(String(r.reported_user_id || ''))}</code></td><td>${esc(r.reason || '')}</td><td><span class="eu-badge ${(r.status || 'pending') === 'pending' ? 'b-warn' : 'b-ok'}">${esc(r.status || 'pending')}</span></td><td><input class="eu-input" data-rnote="${esc(r.id)}" value="${esc(r.admin_note || '')}" placeholder="Review note..."></td><td class="eu-actions"><button class="eu-btn ok" data-rev="${esc(r.id)}" data-st="reviewed">Reviewed</button><button class="eu-btn primary" data-rev="${esc(r.id)}" data-st="action_taken">Action Taken</button></td></tr>`).join('') || '<tr><td colspan="5">No manual reports found.</td></tr>'}</tbody></table></div>`;
    body.querySelectorAll('[data-rev]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = btn.dataset.rev, status = btn.dataset.st, note = body.querySelector(`[data-rnote="${id}"]`)?.value.trim() || '';
      const { error } = await safeRpc(client, 'admin_review_report', { p_report_id: id, p_status: status, p_note: note });
      if (error) return setAdmMsg(error.message, true);
      setAdmMsg('Report updated.'); renderAdminDashboard('reports');
    }));
  } else {
    body.innerHTML = `<div class="eu-table-wrap"><table class="eu-table"><thead><tr><th>User ID</th><th>Warns</th><th>State</th><th>Ban (Min) & Actions</th></tr></thead><tbody>${profiles.map((p) => {
      const badgeClass = p.is_permanent_banned ? 'b-bad' : (p.is_banned || p.is_blocked ? 'b-warn' : 'b-ok');
      const stateText = p.is_permanent_banned ? 'PERMANENT BAN' : (p.is_banned ? `TEMP (${formatBanRemaining(p.banned_until)})` : (p.is_blocked ? 'BLOCKED' : 'ACTIVE'));
      return `<tr><td><code>${esc(String(p.user_id || ''))}</code></td><td>${Number(p.warning_count || 0)}/5</td><td><span class="eu-badge ${badgeClass}">${esc(stateText)}</span></td><td class="eu-actions"><input type="number" min="1" max="525600" value="60" class="eu-input" style="width:82px;" data-minutes="${esc(p.user_id)}" title="Minutes"><button class="eu-btn" data-uid="${esc(p.user_id)}" data-act="temp_minutes">Ban (Min)</button><button class="eu-btn danger" data-uid="${esc(p.user_id)}" data-act="permanent">Perm Ban</button><button class="eu-btn" data-uid="${esc(p.user_id)}" data-act="block">Block</button><button class="eu-btn ok" data-uid="${esc(p.user_id)}" data-act="unban">Unban</button></td></tr>`;
    }).join('') || '<tr><td colspan="4">No active users found.</td></tr>'}</tbody></table></div>`;
    body.querySelectorAll('[data-uid][data-act]').forEach((btn) => btn.addEventListener('click', async () => {
      const uid = btn.dataset.uid, act = btn.dataset.act;
      const mins = Math.max(1, Number(body.querySelector(`[data-minutes="${uid}"]`)?.value || 60));
      const { error } = await safeRpc(client, 'admin_set_user_ban', { p_user_id: uid, p_action: act, p_minutes: mins });
      if (error) return setAdmMsg(error.message, true);
      setAdmMsg(act === 'unban' ? 'User unbanned.' : `Action applied (${act}).`); renderAdminDashboard('users');
    }));
  }

  $('#toggleDebugFilter')?.addEventListener('click', () => { if (activeTab === 'reports') adminIncludeResolved = !adminIncludeResolved; else adminIncludeInactive = !adminIncludeInactive; renderAdminDashboard(activeTab); });
  document.querySelectorAll('[data-tab]').forEach((btn) => btn.addEventListener('click', () => renderAdminDashboard(btn.dataset.tab)));
  $('#admRefresh')?.addEventListener('click', () => renderAdminDashboard(activeTab));
  $('#admLogout')?.addEventListener('click', async () => { await client.auth.signOut(); window.location.hash = ''; location.reload(); });
}

async function boot() {
  if (window.location.hash === ADMIN_SECRET_HASH) {
    stopTimers(); await removeChatChannels();
    const client = getAdminClient();
    const { data: { session } } = await client.auth.getSession();
    if (!session?.user) return renderAdminLogin();
    const { data: adminRow } = await client.from('admin_users').select('user_id').eq('user_id', session.user.id).maybeSingle();
    if (!adminRow) { await client.auth.signOut(); return renderAdminLogin('Access denied.'); }
    return renderAdminDashboard('reports');
  }
  homeView();
}

window.addEventListener('hashchange', boot);
boot();
