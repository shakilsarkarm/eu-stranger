import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const app = document.querySelector('#app');

let supabase, user, chatId = null;
let currentView = 'home';
let matchTimer = null, heartbeatTimer = null, messagePollTimer = null;
let messageChannel = null, chatChannel = null, presenceChannel = null;
let activeMemberCount = 1;
let matchingBusy = false, sendingBusy = false, leavingBusy = false;
let chatEnded = false;
let lastMessageAt = null, lastMessageId = null, replyTarget = null, typingTimeout = null;
let activeReactionBar = null;
let activeReactionTray = null;
let leaveConfirmArmed = false;
let leaveConfirmTimer = null;
let nextConfirmArmed = false;
let nextConfirmTimer = null;

// Duplicate message prevention & abuse auto-moderation tracking
const renderedMessageIds = new Set();
const renderingMessageIds = new Set();
const scannedAbuseMessageIds = new Set();
const BAN_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_ABUSE_WARNINGS = 5;
const ABUSE_WARN_KEY = (uid) => `eu-abuse-warns-${uid || 'anon'}`;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeForCheck = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/['’]/g, "")
    .replace(/[_]+/g, " ");

const BN_ABUSE_WORDS = [
  "bal", "baal", "baler", "balchal", "bal fal",
  "banchod", "b*nchod", "ban*chod",
  "madarchod", "m*darchod",
  "khanki", "khankir", "khankir pola", "khankir-pola",
  "choda", "chudi", "chud", "chudir", "chudir bhai", "chudir-bhai",
  "chodna", "chodachudi", "chodmarani", "chud kha", "chud-kha",
  "haramjada", "haramkhor", "haramir", "chup kor harami", "chup-kor-harami",
  "shala", "shalar",
  "kuttar baccha", "kuttar-baccha",
  "shuorer baccha", "shuorer-baccha",
  "bokachoda", "gadhachoda", "fokinni", "luchcha", "bolod", "abal",
  "beshya", "magi", "magir pola", "magi-r-pola",
  "bara", "lund", "hoga", "pacha"
];

const EN_ABUSE_WORDS = [
  "fuck", "f*ck", "f**k", "fck", "fuk", "fukc", "phuck", "fuq", "fk",
  "fking", "fkn", "fucking", "fucked", "fucker", "fuckers",
  "motherfucker", "mf", "mofo", "mfer",
  "shit", "sh*t", "sht", "sh1t", "bullshit", "shithead", "sh*thead", "shitface",
  "dipshit", "dumbfuck", "fuckwit", "fuckface",
  "bitch", "b*tch", "btch", "biatch", "bich", "bitches",
  "asshole", "a**hole", "ashole", "arse", "asswipe", "dumbass", "jackass",
  "bastard", "b*stard", "bastards", "bastardly",
  "dick", "d*ck", "dik", "cock", "c*ck", "cocksucker",
  "pussy", "p*ssy", "pusy",
  "whore", "wh*re", "slut", "sl*t", "cunt", "c*nt",
  "prick", "twat", "wanker", "tosser", "douchebag", "douche",
  "faggot", "f*ggot", "fag", "nigger", "n*gger",
  "idiot", "moron", "retard"
];

const PHRASE_ABUSE_WORDS = [
  "fuck off", "fuck-off", "f*ck off", "f*ck-off",
  "fuck you", "fuck-you", "f*ck you", "f*ck-you",
  "go fuck yourself", "go-fuck-yourself",
  "shut the fuck up", "shut-the-fuck-up",
  "stfu", "gtfo", "wtf", "ffs", "idgaf",
  "pos", "sob",
  "piss off", "piss-off",
  "screw you", "screw-you",
  "eat shit", "eat-shit",
  "kiss my ass", "kiss-my-ass",
  "piece of shit", "piece-of-shit",
  "holy shit", "holy-shit",
  "what the fuck", "what-the-fuck",
  "for fucks sake", "for-fucks-sake",
  "dont give a fuck", "dont-give-a-fuck",
  "dont give a shit", "dont-give-a-shit"
];

const buildWordRegex = (words) => {
  const pattern = words
    .map((w) => {
      const escaped = escapeRegex(w).replace(/\\\*/g, "[a-z0-9*]*");
      return escaped.replace(/[-\s]+/g, "[\\s-]+");
    })
    .join("|");
  return new RegExp(`(?<![a-z0-9])(?:${pattern})(?![a-z0-9])`, "i");
};

const ABUSE_PATTERNS = [
  buildWordRegex(BN_ABUSE_WORDS),
  buildWordRegex(EN_ABUSE_WORDS),
  buildWordRegex(PHRASE_ABUSE_WORDS)
];

function isAbusive(text) {
  const normalized = normalizeForCheck(text);
  return ABUSE_PATTERNS.some((re) => re.test(normalized));
}

const PHONE_NUMBER_PATTERN = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{3,5}/;

const RECENT_EMOJI_KEY = 'eu-recent-emojis';
const QUICK_REACTIONS = ['👍','❤️','😂','😮','😢','🔥','👏'];

const WHATSAPP_EMOJI_GROUPS = [
  {
    label: 'Reactions & Love',
    items: ['❤️','🩷','💜','💙','💚','💛','🧡','🖤','🤍','💔','💕','💖','💗','💘','💝','😍','🥰','😘','🤩','🔥','✨','💯','🎉','🥳','👏','🙌','👍','👎','👌','✌️','🤞','🤝','🙏']
  },
  {
    label: 'Smileys',
    items: ['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','😉','😊','😇','😋','😜','🤪','🤨','🧐','🤓','😎','🤗','🤭','🤫','🤔','😐','😑','😶','🙄','😏','😒','😔','😪','🤤','😴']
  },
  {
    label: 'Moods',
    items: ['😷','🤒','🤕','🤢','🤮','🥵','🥶','🥴','😵','🤯','🤠','🥺','😢','😭','😤','😠','😡','🤬','😈','💀','💩','🤡','👻','👽','🤖']
  },
  {
    label: 'Fun & Extras',
    items: ['🎈','🎁','🎊','🏆','⚽','🏀','🎮','🎵','🎶','🍕','🍔','🍟','☕','🧋','🍺','🌸','🌹','🌺','🌙','⭐','☀️','🌈','⚡','💎']
  }
];

const EMOJIS = WHATSAPP_EMOJI_GROUPS.flatMap(g => g.items);

const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));

const time = v => new Date(v).toLocaleTimeString([], {
  hour:'2-digit',
  minute:'2-digit'
});

const $ = s => document.querySelector(s);

function euLogoSvg() {
  return `
    <svg class="eu-logo-svg" viewBox="0 0 36 36" width="28" height="28" aria-hidden="true">
      <defs>
        <linearGradient id="euLogoGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#9b8cf5"/>
          <stop offset="100%" stop-color="#d99adf"/>
        </linearGradient>
      </defs>
      <circle cx="18" cy="18" r="16.5" fill="url(#euLogoGrad)"/>
      <circle cx="18" cy="18" r="12.2" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1.2" stroke-dasharray="2.2 3.1"/>
      <text x="18" y="21.5" text-anchor="middle" fill="#1d152e" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="800" letter-spacing="0.6">EU</text>
    </svg>
  `;
}

function getRecentEmojis() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 14) : [];
  } catch {
    return [];
  }
}

function saveRecentEmoji(emoji) {
  const next = [emoji, ...getRecentEmojis().filter(x => x !== emoji)].slice(0, 14);
  localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
}

function buildEmojiPickerHtml(activeGroupIndex = 0) {
  const recents = getRecentEmojis();
  const groups = recents.length
    ? [{ label: 'Recents', items: recents }, ...WHATSAPP_EMOJI_GROUPS]
    : WHATSAPP_EMOJI_GROUPS;

  const safeIdx = Math.max(0, Math.min(activeGroupIndex, groups.length - 1));
  const group = groups[safeIdx];

  return `
    <div class="eu-emoji-tabs" role="tablist" aria-label="Emoji categories">
      ${groups.map((g, i) => `
        <button type="button"
          role="tab"
          aria-selected="${i === safeIdx}"
          class="${i === safeIdx ? 'active' : ''}"
          data-emoji-tab="${i}"
          title="${esc(g.label)}">
          ${esc(g.items[0] || '😀')}
        </button>
      `).join('')}
      <button type="button" id="closeEmojiPicker" aria-label="Close emoji picker">✕</button>
    </div>
    <div class="eu-emoji-scroll">
      <div class="eu-emoji-label">${esc(group.label)}</div>
      <div class="eu-emoji-grid">
        ${group.items.map(x =>
          `<button type="button" data-emoji="${esc(x)}">${esc(x)}</button>`
        ).join('')}
      </div>
    </div>
  `;
}

function bindEmojiPickerEvents() {
  const picker = $('#emojiPicker');
  if (!picker) return;

  picker.querySelectorAll('[data-emoji-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.emojiTab);
      picker.dataset.tabIndex = String(idx);
      picker.innerHTML = buildEmojiPickerHtml(idx);
      bindEmojiPickerEvents();
    });
  });

  picker.querySelectorAll('[data-emoji]').forEach(btn => {
    btn.addEventListener('click', () => insertEmoji(btn.dataset.emoji));
  });

  picker.querySelector('#closeEmojiPicker')?.addEventListener('click', () => {
    picker.hidden = true;
    delete picker.dataset.reactMessageId;
  });
}

function ensureChatEnhancementStyles() {
  if (document.getElementById('eu-chat-enhancements')) return;

  const style = document.createElement('style');
  style.id = 'eu-chat-enhancements';

  style.textContent = `
    .brand-mini {
      display:inline-flex !important;
      align-items:center !important;
      gap:9px !important;
    }

    .eu-logo-svg {
      flex:0 0 auto;
      border-radius:999px;
      box-shadow:0 4px 14px rgba(155,140,245,.32);
    }

    .message-row {
      display:flex !important;
      width:100%;
      position:relative;
      touch-action:pan-y;
    }

    .message-row.mine {
      justify-content:flex-end !important;
    }

    .message-row.theirs {
      justify-content:flex-start !important;
    }

    .message-row .swipe-reply-hint {
      position:absolute;
      left:6px;
      top:50%;
      transform:translateY(-50%) scale(.8);
      opacity:0;
      font-size:15px;
      pointer-events:none;
      transition:opacity .14s ease, transform .14s ease;
    }

    .message-row.swiping .swipe-reply-hint {
      opacity:.85;
      transform:translateY(-50%) scale(1);
    }

    .message-row .bubble {
      position:relative;
      transition:transform .16s ease;
      padding-right:34px;
    }

    .message-row.swiping .bubble {
      transition:none;
    }

    .message-row.mine .bubble {
      margin-left:auto !important;
      margin-right:0 !important;
    }

    .message-row.theirs .bubble {
      margin-left:0 !important;
      margin-right:auto !important;
    }

    .eu-react-corner {
      position:absolute;
      top:6px;
      right:6px;
      width:24px;
      height:24px;
      border:0;
      border-radius:999px;
      background:rgba(255,255,255,.55);
      color:#2b2340;
      font-size:13px;
      line-height:1;
      display:flex;
      align-items:center;
      justify-content:center;
      cursor:pointer;
      opacity:.72;
      transition:opacity .15s ease, transform .15s ease;
    }

    .eu-react-corner:hover,
    .bubble:hover .eu-react-corner {
      opacity:1;
      transform:scale(1.06);
    }

    .eu-quick-reactions {
      position:fixed;
      z-index:9998;
      display:flex;
      align-items:center;
      gap:4px;
      padding:6px 10px;
      border-radius:999px;
      background:rgba(34, 38, 44, .96);
      box-shadow:0 12px 32px rgba(0,0,0,.28);
      border:1px solid rgba(255,255,255,.12);
    }

    .eu-quick-reactions button {
      width:34px;
      height:34px;
      border:0;
      border-radius:999px;
      background:transparent;
      color:#fff;
      font-size:20px;
      line-height:1;
      display:flex;
      align-items:center;
      justify-content:center;
      cursor:pointer;
      transition:transform .12s ease, background .12s ease;
    }

    .eu-quick-reactions button:hover {
      transform:scale(1.18);
      background:rgba(255,255,255,.12);
    }

    .eu-quick-reactions .eu-more-emoji {
      background:rgba(255,255,255,.14);
      font-size:18px;
      font-weight:700;
    }

    .eu-wa-tray-backdrop {
      position:fixed;
      inset:0;
      z-index:9999;
      display:flex;
      align-items:flex-end;
      justify-content:center;
      background:rgba(12,10,24,.45);
    }

    .eu-wa-tray {
      width:min(100%, 520px);
      max-height:62vh;
      display:flex;
      flex-direction:column;
      border-radius:22px 22px 0 0;
      background:var(--card-bg, #22262c);
      color:var(--text, #fff);
      box-shadow:0 -12px 40px rgba(0,0,0,.35);
      overflow:hidden;
    }

    .eu-wa-tray-head {
      display:flex;
      align-items:center;
      justify-content:space-between;
      padding:12px 16px;
      border-bottom:1px solid rgba(255,255,255,.1);
      font-size:14px;
      font-weight:600;
    }

    .eu-wa-tray-close {
      border:0;
      background:rgba(255,255,255,.12);
      color:inherit;
      width:30px;
      height:30px;
      border-radius:999px;
      font-size:18px;
      cursor:pointer;
    }

    .eu-wa-tray-scroll {
      padding:10px 14px 18px;
      overflow-y:auto;
    }

    .eu-wa-group-title {
      font-size:12px;
      opacity:.72;
      margin:10px 4px 6px;
    }

    .eu-wa-grid {
      display:grid;
      grid-template-columns:repeat(7, minmax(0, 1fr));
      gap:4px;
    }

    .eu-wa-grid button {
      height:40px;
      border:0;
      border-radius:10px;
      background:transparent;
      color:inherit;
      font-size:24px;
      cursor:pointer;
      transition:transform .1s ease, background .1s ease;
    }

    .eu-wa-grid button:hover {
      background:rgba(255,255,255,.12);
      transform:scale(1.12);
    }

    .eu-emoji-picker {
      position:fixed !important;
      left:50% !important;
      right:auto !important;
      bottom:12px !important;
      transform:translateX(-50%) !important;
      width:min(calc(100% - 20px), 520px) !important;
      max-height:46vh !important;
      z-index:9997 !important;
      display:flex !important;
      flex-direction:column !important;
      padding:0 !important;
      border-radius:20px !important;
      background:var(--card-bg, #22262c) !important;
      color:var(--text, #fff) !important;
      border:1px solid rgba(150,140,170,.22) !important;
      box-shadow:0 14px 40px rgba(0,0,0,.32) !important;
      overflow:hidden !important;
    }

    .eu-emoji-picker[hidden] {
      display:none !important;
    }

    .eu-emoji-tabs {
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:4px;
      padding:8px 10px;
      border-bottom:1px solid rgba(150,140,170,.18);
      background:rgba(0,0,0,.08);
    }

    .eu-emoji-tabs button {
      flex:1;
      height:34px;
      border:0;
      border-radius:10px;
      background:transparent;
      color:inherit;
      font-size:17px;
      cursor:pointer;
      opacity:.72;
    }

    .eu-emoji-tabs button.active {
      opacity:1;
      background:rgba(155,140,245,.24);
    }

    .eu-emoji-scroll {
      padding:8px 12px 14px;
      overflow-y:auto;
    }

    .eu-emoji-label {
      font-size:12px;
      font-weight:600;
      opacity:.7;
      margin:8px 4px 6px;
    }

    .eu-emoji-grid {
      display:grid;
      grid-template-columns:repeat(7, minmax(0, 1fr));
      gap:4px;
    }

    .eu-emoji-grid button {
      height:40px;
      border:0;
      border-radius:10px;
      background:transparent;
      color:inherit;
      font-size:24px;
      cursor:pointer;
    }

    .eu-emoji-grid button:hover {
      background:rgba(155,140,245,.18);
    }

    .next-btn.armed {
      background:rgba(155, 140, 245, .26) !important;
      color:#e6dcff !important;
    }

    .leave-btn.armed {
      background:rgba(235, 90, 120, .22) !important;
      color:#ff9eb5 !important;
    }

    .message-tools {
      display:none !important;
    }

    .eu-chat-ended {
      margin:10px 14px;
      padding:12px 14px;
      border-radius:14px;
      text-align:center;
      font-size:14px;
      background:rgba(230,190,255,.13);
      color:var(--text,inherit);
      border:1px solid rgba(180,140,220,.25);
    }

    .eu-confirm-backdrop {
      position:fixed;
      inset:0;
      z-index:9999;
      display:flex;
      align-items:center;
      justify-content:center;
      padding:22px;
      background:rgba(12,10,24,.68);
    }

    .eu-confirm-card {
      width:min(100%,390px);
      padding:22px;
      border-radius:22px;
      background:var(--card-bg,#292438);
      color:var(--text,#fff);
      box-shadow:0 18px 60px rgba(0,0,0,.35);
    }

    .eu-confirm-card h3 {
      margin:0 0 8px;
      font-size:19px;
    }

    .eu-confirm-card p {
      margin:0 0 14px;
      line-height:1.5;
      font-size:14px;
      opacity:.84;
    }

    .eu-report-reasons {
      display:flex;
      flex-wrap:wrap;
      gap:8px;
      margin-bottom:12px;
    }

    .eu-report-chip {
      border:1px solid rgba(155,140,245,.35);
      background:rgba(155,140,245,.12);
      color:inherit;
      border-radius:999px;
      padding:6px 12px;
      font-size:12.5px;
      cursor:pointer;
    }

    .eu-report-chip.active {
      background:linear-gradient(110deg,#d99adf,#9b8cf5);
      color:#241b35;
      border-color:transparent;
      font-weight:600;
    }

    .eu-report-input {
      width:100%;
      box-sizing:border-box;
      border-radius:12px;
      border:1px solid rgba(150,140,170,.32);
      background:rgba(0,0,0,.18);
      color:inherit;
      padding:10px 12px;
      font:inherit;
      font-size:14px;
    }

    .eu-confirm-actions {
      display:flex;
      justify-content:flex-end;
      gap:10px;
      margin-top:18px;
    }

    .eu-confirm-actions button {
      min-height:40px;
      padding:0 16px;
      border:0;
      border-radius:12px;
      font:inherit;
      font-weight:600;
      cursor:pointer;
    }

    .eu-confirm-cancel {
      background:rgba(150,140,170,.2);
      color:inherit;
    }

    .eu-confirm-yes {
      background:linear-gradient(110deg,#d99adf,#9b8cf5);
      color:#241b35;
    }
  `;

  document.head.append(style);
}

function isAbusiveText(text) {
  return isAbusive(text);
}

function containsPhoneNumber(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) return false;
  const digitsOnly = cleaned.replace(/\D/g, '');
  if (digitsOnly.length < 7) return false;
  return PHONE_NUMBER_PATTERN.test(cleaned);
}

function formatBanRemaining(bannedUntilMsOrIso) {
  const targetMs = typeof bannedUntilMsOrIso === 'number'
    ? bannedUntilMsOrIso
    : new Date(bannedUntilMsOrIso).getTime();
  const ms = targetMs - Date.now();
  if (ms <= 0) return '';
  const hours = Math.floor(ms / (1000 * 60 * 60));
  const mins = Math.ceil((ms % (1000 * 60 * 60)) / (1000 * 60));
  return `${hours}h ${mins}m`;
}

function getLocalAbuseWarnings() {
  try {
    const raw = JSON.parse(localStorage.getItem(ABUSE_WARN_KEY(user?.id)) || '{}');
    if (raw.banUntil && Date.now() < raw.banUntil) {
      return { count: MAX_ABUSE_WARNINGS, banUntil: raw.banUntil };
    }
    if (raw.banUntil && Date.now() >= raw.banUntil) {
      localStorage.removeItem(ABUSE_WARN_KEY(user?.id));
      return { count: 0, banUntil: null };
    }
    return { count: Number(raw.count) || 0, banUntil: null };
  } catch {
    return { count: 0, banUntil: null };
  }
}

async function apply24hSelfBanIfNeeded(warningCount) {
  if (Number(warningCount) < MAX_ABUSE_WARNINGS || !user) return false;
  const bannedUntilMs = Date.now() + BAN_DURATION_MS;
  const bannedUntilIso = new Date(bannedUntilMs).toISOString();

  localStorage.setItem(
    ABUSE_WARN_KEY(user.id),
    JSON.stringify({ count: MAX_ABUSE_WARNINGS, banUntil: bannedUntilMs })
  );

  try {
    await supabase
      .from('profiles')
      .update({ is_banned: true, banned_until: bannedUntilIso })
      .eq('user_id', user.id);
  } catch (e) {
    console.warn('Profile ban update failed:', e.message);
  }
  return true;
}

async function recordAbuseAndMaybeBan() {
  const current = getLocalAbuseWarnings();
  const nextCount = current.count + 1;
  const bannedNow = nextCount >= MAX_ABUSE_WARNINGS;
  const banUntil = bannedNow ? Date.now() + BAN_DURATION_MS : null;

  localStorage.setItem(
    ABUSE_WARN_KEY(user?.id),
    JSON.stringify({ count: nextCount, banUntil })
  );

  if (bannedNow) {
    await apply24hSelfBanIfNeeded(nextCount);
  }

  return { count: nextCount, bannedNow };
}

function updateActiveMemberUi(count) {
  activeMemberCount = Math.max(1, Number(count) || 1);
  const el = $('#connectionStatus');
  if (el && currentView === 'chat' && !chatEnded) {
    el.textContent = `${activeMemberCount} active members`;
  }
}

async function joinSitePresence() {
  if (!supabase || !user) return;
  if (presenceChannel) {
    await presenceChannel.track({
      user_id: user.id,
      view: currentView,
      at: Date.now()
    });
    return;
  }

  presenceChannel = supabase.channel('eu-site-presence', {
    config: { presence: { key: user.id } }
  });

  const syncCount = () => {
    const state = presenceChannel.presenceState();
    const count = Object.keys(state || {}).length || 1;
    updateActiveMemberUi(count);
  };

  presenceChannel
    .on('presence', { event: 'sync' }, syncCount)
    .on('presence', { event: 'join' }, syncCount)
    .on('presence', { event: 'leave' }, syncCount)
    .subscribe(async status => {
      if (status === 'SUBSCRIBED') {
        await presenceChannel.track({
          user_id: user.id,
          view: currentView,
          at: Date.now()
        });
        syncCount();
      }
    });
}

function closeReactionBar() {
  if (activeReactionBar) {
    activeReactionBar.remove();
    activeReactionBar = null;
  }
}

function closeReactionTray() {
  if (activeReactionTray) {
    activeReactionTray.remove();
    activeReactionTray = null;
  }
}

function resetLeaveConfirm() {
  leaveConfirmArmed = false;
  clearTimeout(leaveConfirmTimer);
  leaveConfirmTimer = null;

  const btn = $('#leaveBtn');
  if (btn) {
    btn.textContent = 'Leave chat';
    btn.classList.remove('armed');
  }
}

function resetNextConfirm() {
  nextConfirmArmed = false;
  clearTimeout(nextConfirmTimer);
  nextConfirmTimer = null;

  const btn = $('#nextBtn');
  if (btn) {
    btn.textContent = chatEnded ? '⟳ Find next stranger' : '⟳ Next stranger';
    btn.classList.remove('armed');
  }
}

document.addEventListener('click', e => {
  if (activeReactionBar && !e.target.closest('.eu-quick-reactions, .eu-react-corner')) {
    closeReactionBar();
  }
  if (leaveConfirmArmed && !e.target.closest('#leaveBtn')) {
    resetLeaveConfirm();
  }
  if (nextConfirmArmed && !e.target.closest('#nextBtn')) {
    resetNextConfirm();
  }
  const picker = $('#emojiPicker');
  if (picker && !picker.hidden && !e.target.closest('#emojiPicker, #emojiBtn')) {
    picker.hidden = true;
    delete picker.dataset.reactMessageId;
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeReactionBar();
    closeReactionTray();
    resetLeaveConfirm();
    resetNextConfirm();
    $('#reportModal')?.remove();
    const picker = $('#emojiPicker');
    if (picker) {
      picker.hidden = true;
      delete picker.dataset.reactMessageId;
    }
  }
});

function stopTimers() {
  clearInterval(matchTimer);
  clearInterval(heartbeatTimer);
  clearInterval(messagePollTimer);

  matchTimer = null;
  heartbeatTimer = null;
  messagePollTimer = null;
}

async function removeChatChannels() {
  const mc = messageChannel;
  const cc = chatChannel;

  messageChannel = null;
  chatChannel = null;

  if (mc) await supabase.removeChannel(mc);
  if (cc) await supabase.removeChannel(cc);
}

function resetMessageTracking() {
  closeReactionBar();
  closeReactionTray();
  resetLeaveConfirm();
  resetNextConfirm();
  lastMessageAt = null;
  lastMessageId = null;
  renderedMessageIds.clear();
  renderingMessageIds.clear();
  scannedAbuseMessageIds.clear();
}

function setNotice(message, kind='error') {
  const el = $('#chatNotice') || $('#pageNotice');

  if (el) {
    el.textContent = message || '';
    el.dataset.kind = kind;
  }
}

function shell(content) {
  ensureChatEnhancementStyles();

  app.innerHTML = `
    <main class="page">
      <header class="topbar">
        <a class="brand-mini" href="#home" id="brandHome" title="Go to Home">
          ${euLogoSvg()}
          <span>EU STRANGER</span>
        </a>

        <div class="top-actions">
          <button class="icon-btn" id="themeBtn"
            aria-label="Change theme">☼</button>
        </div>
      </header>

      ${content}

      <footer>
        <a href="#" data-info="About">About</a>
        <span>·</span>
        <a href="#" data-info="Help">Help</a>
        <span>·</span>
        <a href="#" data-info="Rules">Rules</a>
        <span>·</span>
        <a href="#" data-info="Privacy">Privacy</a>
      </footer>
    </main>
  `;

  document.documentElement.dataset.theme =
    localStorage.getItem('eu-theme') || 'light';

  $('#brandHome')?.addEventListener('click', e => {
    e.preventDefault();
    if (currentView === 'chat') {
      leaveChat(false);
    } else {
      homeView();
    }
  });

  $('#themeBtn')?.addEventListener('click', () => {
    const next =
      document.documentElement.dataset.theme === 'dark'
        ? 'light'
        : 'dark';

    localStorage.setItem('eu-theme', next);
    document.documentElement.dataset.theme = next;
  });

  document.querySelectorAll('[data-info]').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      showInfo(a.dataset.info);
    });
  });
}

function homeView() {
  chatEnded = false;
  stopTimers();
  removeChatChannels().catch(()=>{});
  resetMessageTracking();

  currentView = 'home';
  chatId = null;
  replyTarget = null;

  shell(`
    <section class="hero-card">
      <div class="hero-art">
        <span>💬</span>
        <i>✨</i>
        <b>💗</b>
      </div>

      <p class="eyebrow">A LITTLE CHAT, A NEW CONNECTION</p>

      <h1>Someone new is just a hello away.</h1>

      <p class="subhead">
        Meet a random stranger. Share a smile. Keep it kind.
      </p>

      <div class="feature-pills">
        <span>💜 Anonymous</span>
        <span>🌸 Text only</span>
        <span>🫧 Temporary chats</span>
      </div>

      <button class="start-btn" id="startBtn">
        Start chatting <span>→</span>
      </button>

      <p class="privacy-note">
        Never share passwords, phone numbers,
        addresses or personal contact details.
      </p>
    </section>
  `);

  $('#startBtn').addEventListener('click', rulesView);
}

function rulesView() {
  currentView = 'rules';

  shell(`
    <section class="rules-wrap">
      <button class="back-btn" id="backHome">
        ← <span>Before you start</span>
      </button>

      <div class="rules-card">
        ${rule('BE KIND','No harassment, threats, bullying or hate.')}
        ${rule('STAY PRIVATE','No phone numbers, links or social accounts.')}
        ${rule('TEXT ONLY','No photos, videos, files or voice messages.')}
        ${rule('NO SPAM','No ads, scams, selling or automated messages.')}
        ${rule('REPORT','Report rule breakers to help keep the community safe.')}
      </div>

      <p class="muted rules-note">
        Chats are temporary. Safety reports may be retained for moderation.
      </p>

      <label class="agree">
        <input type="checkbox" id="agreeBox">
        <span>I agreed to the community rules.</span>
      </label>

      <button class="start-btn full" id="confirmStart" disabled>
        Agree & find a stranger
      </button>

      <p class="error-text" id="rulesError"></p>
    </section>
  `);

  $('#backHome').addEventListener('click', homeView);

  $('#agreeBox').addEventListener('change', e => {
    $('#confirmStart').disabled = !e.target.checked;
  });

  $('#confirmStart').addEventListener('click', startMatching);
}

function rule(tag, text) {
  return `
    <div class="rule-row">
      <strong>${tag}</strong>
      <span>${text}</span>
    </div>
  `;
}

async function connect() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error(
      'Supabase URL / anon key is missing. Check GitHub Actions secrets.'
    );
  }

  if (!supabase) {
    supabase = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      {
        auth: {
          persistSession:true,
          autoRefreshToken:true,
          detectSessionInUrl:true
        }
      }
    );
  }

  const {
    data:{session},
    error:sessionError
  } = await supabase.auth.getSession();

  if (sessionError) throw sessionError;

  if (session?.user) {
    user = session.user;
  } else {
    const {data,error} = await supabase.auth.signInAnonymously();

    if (error) throw error;
    user = data.user;
  }

  const {error} = await supabase.rpc('ensure_eu_profile');

  if (error) throw error;

  const localBan = getLocalAbuseWarnings();
  if (localBan.banUntil) {
    throw new Error(`This account is temporarily banned for 24 hours. Remaining: ${formatBanRemaining(localBan.banUntil)}.`);
  }

  const {
    data:profile,
    error:profileError
  } = await supabase
    .from('profiles')
    .select('is_banned,banned_until')
    .eq('user_id',user.id)
    .maybeSingle();

  if (profileError) throw profileError;

  if (profile?.banned_until && new Date(profile.banned_until).getTime() <= Date.now()) {
    await supabase
      .from('profiles')
      .update({ is_banned: false, banned_until: null, warning_count: 0 })
      .eq('user_id', user.id);
    localStorage.removeItem(ABUSE_WARN_KEY(user.id));
  } else if (profile?.is_banned) {
    const rem = profile?.banned_until ? ` Remaining: ${formatBanRemaining(profile.banned_until)}.` : ' (24 hours).';
    throw new Error(`This account is temporarily banned for 24 hours.${rem}`);
  }

  await joinSitePresence();
}

async function startMatching() {
  const btn = $('#confirmStart');

  btn.disabled = true;
  btn.textContent = 'Connecting…';

  try {
    await connect();
    await matchNext();
  } catch(e) {
    const error = $('#rulesError');

    if (error) {
      error.textContent =
        e.message || 'Could not connect. Please try again.';
    }

    btn.disabled = false;
    btn.textContent = 'Agree & find a stranger';
  }
}

async function matchNext() {
  stopTimers();
  await removeChatChannels();
  resetMessageTracking();

  currentView = 'matching';
  chatId = null;
  chatEnded = false;
  matchingBusy = false;

  shell(`
    <section class="matching-card">
      <div class="spinner"></div>
      <h2>Finding your person…</h2>

      <p class="muted" id="matchStatus">
        Waiting for another person who is online.
      </p>

      <button class="secondary-btn" id="cancelMatch">
        Cancel
      </button>
    </section>
  `);

  $('#cancelMatch').addEventListener('click', cancelMatching);

  const check = async () => {
    if (matchingBusy || currentView !== 'matching') return;

    matchingBusy = true;

    try {
      const {
        data,
        error
      } = await supabase.rpc('find_or_create_chat');

      if (error) throw error;
      if (currentView !== 'matching') return;

      if (data?.status === 'banned') {
        throw new Error('This account is temporarily banned for 24 hours.');
      }

      if (data?.status === 'matched' && data.chat_id) {
        stopTimers();
        chatId = data.chat_id;
        await openChat();

      } else if (data?.status === 'waiting') {
        const s = $('#matchStatus');

        if (s) {
          s.textContent =
            'You are in the queue. We will connect you when another person is online.';
        }

      } else {
        throw new Error(
          data?.message || 'Unexpected matching response.'
        );
      }

    } catch(e) {
      const s = $('#matchStatus');

      if (s) {
        s.textContent =
          e.message || 'Matching failed. Please try again.';
      }

      stopTimers();

    } finally {
      matchingBusy = false;
    }
  };

  await check();

  if (currentView === 'matching') {
    matchTimer = setInterval(check, 2500);

    heartbeatTimer = setInterval(async () => {
      if (currentView !== 'matching') return;

      const {error} = await supabase.rpc('eu_heartbeat');

      if (error) {
        console.warn('Heartbeat:', error.message);
      }

      if (presenceChannel) {
        await presenceChannel.track({
          user_id: user.id,
          view: currentView,
          at: Date.now()
        });
      }
    }, 15000);
  }
}

async function cancelMatching() {
  stopTimers();

  if (supabase && user) {
    await supabase.rpc('cancel_matching');
  }

  homeView();
}

async function openChat() {
  currentView = 'chat';
  chatEnded = false;
  replyTarget = null;
  resetMessageTracking();

  ensureChatEnhancementStyles();

  shell(`
    <section class="chat-shell">

      <div class="chat-head">
        <div class="stranger-avatar">👤</div>

        <div class="chat-person">
          <strong>EU Stranger</strong>

          <div class="status">
            <i class="live-dot"></i>
            <span id="connectionStatus">${activeMemberCount} active members</span>
          </div>
        </div>

        <button class="more-btn" id="chatMenuBtn"
          aria-label="Chat options">•••</button>
      </div>

      <div class="chat-intro">
        You are connected! Say hello 💜
      </div>

      <div class="messages" id="messages">
        <div class="empty-chat">
          Your conversation starts here ✨
        </div>
      </div>

      <div class="typing-line" id="typingLine"></div>

      <div class="eu-chat-ended" id="chatEndedNotice" hidden>
        Stranger left the conversation. Tap Next to meet someone new.
      </div>

      <div class="reply-preview" id="replyPreview" hidden></div>

      <div class="chat-notice" id="chatNotice" role="status"></div>

      <form class="composer" id="composer">
        <button type="button" class="emoji-open"
          id="emojiBtn" aria-label="Choose emoji">☺</button>

        <input id="messageInput"
          maxlength="1000"
          autocomplete="off"
          placeholder="Write a message…"
          aria-label="Message">

        <button class="send-btn" id="sendBtn"
          type="submit" aria-label="Send message">➤</button>
      </form>

      <div class="composer-bottom">
        <button id="nextBtn" class="next-btn">
          ⟳ Next stranger
        </button>

        <button id="leaveBtn" class="leave-btn">
          Leave chat
        </button>
      </div>

      <div class="emoji-picker eu-emoji-picker" id="emojiPicker" hidden></div>

    </section>
  `);

  $('#nextBtn').addEventListener('click', confirmNext);
  $('#leaveBtn').addEventListener('click', confirmLeave);
  $('#chatMenuBtn').addEventListener('click', showChatMenu);
  $('#composer').addEventListener('submit', sendMessage);
  $('#emojiBtn').addEventListener('click', toggleEmojiPicker);

  const picker = $('#emojiPicker');
  if (picker) {
    picker.dataset.tabIndex = '0';
    picker.innerHTML = buildEmojiPickerHtml(0);
    bindEmojiPickerEvents();
  }

  $('#messageInput').addEventListener('input', sendTyping);

  const {
    data:member,
    error:memberError
  } = await supabase
    .from('chat_members')
    .select('active,chat_id')
    .eq('chat_id',chatId)
    .eq('user_id',user.id)
    .maybeSingle();

  if (memberError || !member?.active) {
    strangerLeft('This chat is no longer active.');
    return;
  }

  $('#connectionStatus').textContent = `${activeMemberCount} active members`;
  await joinSitePresence();

  await loadMessages(true);
  await subscribeChat();

  messagePollTimer = setInterval(() => {
    loadMessages(false);
  }, 3500);

  heartbeatTimer = setInterval(async () => {
    if (currentView !== 'chat' || !chatId) return;

    const {error} = await supabase.rpc('eu_heartbeat');

    if (error) console.warn('Heartbeat:', error.message);

    if (presenceChannel) {
      await presenceChannel.track({
        user_id: user.id,
        view: currentView,
        at: Date.now()
      });
    }

    const {data:mine} = await supabase
      .from('chat_members')
      .select('active')
      .eq('chat_id',chatId)
      .eq('user_id',user.id)
      .maybeSingle();

    if (!mine?.active) strangerLeft();
  }, 15000);
}

async function scanStrangerMessageForAbuse(m) {
  if (!m || m.sender_id === user.id) return;
  if (scannedAbuseMessageIds.has(m.id)) return;
  if (!isAbusiveText(m.body)) return;

  scannedAbuseMessageIds.add(m.id);

  try {
    await supabase.rpc('report_chat_user', {
      p_chat_id: chatId,
      p_reason: `Auto-detected abusive/vulgar message (${m.id})`
    });

    const bannedUntil = new Date(Date.now() + BAN_DURATION_MS).toISOString();
    await supabase
      .from('profiles')
      .update({ is_banned: true, banned_until: bannedUntil })
      .eq('user_id', m.sender_id);
  } catch (e) {
    console.warn('Auto abuse flag:', e.message);
  }
}

async function loadMessages(initial=false) {
  if (!chatId || currentView !== 'chat') return;

  let q = supabase
    .from('messages')
    .select('id,chat_id,sender_id,body,created_at,delivered_at,seen_at,reply_to')
    .eq('chat_id',chatId)
    .order('created_at',{ascending:true})
    .order('id',{ascending:true})
    .limit(200);

  if (!initial && lastMessageAt) {
    q = q.gte('created_at',lastMessageAt);
  }

  const {data,error} = await q;

  if (error) {
    console.warn('Message sync:',error.message);
    return;
  }

  for (const m of data || []) {
    await scanStrangerMessageForAbuse(m);
    if (renderedMessageIds.has(m.id)) continue;
    await renderMessage(m);
  }

  if (data?.length) {
    const newest = data[data.length-1];

    if (!lastMessageAt || newest.created_at > lastMessageAt) {
      lastMessageAt = newest.created_at;
      lastMessageId = newest.id;
    }
  }

  if (initial) scrollMessages();

  if (document.visibilityState === 'visible') {
    await markIncomingSeen();
  }
}

function attachSwipeToReply(row, bubble, message) {
  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let tracking = false;
  const threshold = 58;

  const reset = () => {
    tracking = false;
    currentDx = 0;
    row.classList.remove('swiping');
    bubble.style.transform = '';
  };

  row.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return;
    if (e.target.closest('.eu-react-corner, .reaction')) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    currentDx = 0;
    tracking = true;
  }, { passive:true });

  row.addEventListener('touchmove', e => {
    if (!tracking || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (Math.abs(dy) > Math.abs(dx) && currentDx === 0) {
      tracking = false;
      return;
    }

    if (dx > 0) {
      currentDx = Math.min(dx, 86);
      row.classList.add('swiping');
      bubble.style.transform = `translateX(${currentDx}px)`;
    }
  }, { passive:true });

  row.addEventListener('touchend', () => {
    if (!tracking) return;
    const triggered = currentDx >= threshold;
    reset();
    if (triggered) setReply(message);
  });

  row.addEventListener('touchcancel', reset);
}

async function renderMessage(m) {
  if (currentView !== 'chat' || m.chat_id !== chatId) return;

  const box = $('#messages');
  if (!box) return;

  if (
    renderedMessageIds.has(m.id) ||
    renderingMessageIds.has(m.id) ||
    box.querySelector(`[data-message-id="${m.id}"]`)
  ) {
    return;
  }

  renderingMessageIds.add(m.id);

  try {
    await scanStrangerMessageForAbuse(m);
    box.querySelector('.empty-chat')?.remove();

    let reply = '';

    if (m.reply_to) {
      const {data:r} = await supabase
        .from('messages')
        .select('body,sender_id')
        .eq('id',m.reply_to)
        .eq('chat_id',chatId)
        .maybeSingle();

      if (r) {
        reply = `
          <div class="quoted">
            ${r.sender_id===user.id?'You':'Stranger'}:
            ${esc(r.body)}
          </div>
        `;
      }
    }

    const mine = m.sender_id === user.id;

    const {data:reactions} = await supabase
      .from('message_reactions')
      .select('user_id,emoji')
      .eq('message_id',m.id);

    if (
      currentView !== 'chat' ||
      m.chat_id !== chatId ||
      renderedMessageIds.has(m.id) ||
      box.querySelector(`[data-message-id="${m.id}"]`)
    ) {
      return;
    }

    const el = document.createElement('article');

    el.className = `message-row ${mine?'mine':'theirs'}`;
    el.dataset.messageId = m.id;

    el.innerHTML = `
      <span class="swipe-reply-hint" aria-hidden="true">↩</span>
      <div class="bubble ${mine?'mine':'theirs'}">
        <button type="button" class="eu-react-corner" data-react="${m.id}" aria-label="React">☺</button>

        ${reply}

        <div class="bubble-body">${esc(m.body)}</div>

        <div class="bubble-meta">
          <time>${time(m.created_at)}</time>

          ${mine
            ? `<span class="receipt" data-receipt="${m.id}">
                 ${receipt(m)}
               </span>`
            : ''
          }
        </div>

        ${renderReactions(reactions||[],m.id)}
      </div>
    `;

    box.append(el);
    renderedMessageIds.add(m.id);

    if (!lastMessageAt || m.created_at > lastMessageAt) {
      lastMessageAt = m.created_at;
      lastMessageId = m.id;
    }

    const bubble = el.querySelector('.bubble');
    attachSwipeToReply(el, bubble, m);

    const reactBtn = el.querySelector('[data-react]');
    reactBtn?.addEventListener('click', e => {
      e.stopPropagation();
      showReactions(m.id, reactBtn);
    });

    bubble?.addEventListener('dblclick',async()=>{
      try {
        await navigator.clipboard.writeText(m.body);
        setNotice('Message copied','success');
      } catch {
        setNotice('Copy is not available in this browser.');
      }
    });

    el.querySelectorAll('[data-reaction]').forEach(b=>{
      b.addEventListener('click',()=>toggleReaction(m.id,b.dataset.reaction));
    });

    if (!mine) {
      await supabase.rpc('mark_chat_message_delivered',{
        p_message_id:m.id
      });
    }

    scrollMessages();
  } finally {
    renderingMessageIds.delete(m.id);
  }
}

function receipt(m) {
  if (m.seen_at) return '✓✓ Seen';
  if (m.delivered_at) return '✓✓ Delivered';
  return '✓ Sent';
}

function renderReactions(rows,id) {
  const unique = [...new Set(rows.map(r=>r.emoji))];

  if (!unique.length) return '';

  return `
    <div class="reactions">
      ${unique.map(e=>{
        const count=rows.filter(r=>r.emoji===e).length;
        const mine=rows.some(r=>r.emoji===e&&r.user_id===user.id);

        return `
          <button type="button"
            class="reaction ${mine?'selected':''}"
            data-reaction="${esc(e)}"
            data-for="${id}">
            ${esc(e)} ${count}
          </button>
        `;
      }).join('')}
    </div>
  `;
}

async function subscribeChat() {
  await removeChatChannels();

  const id = chatId;

  messageChannel = supabase.channel(`eu-messages-${id}`)

    .on('postgres_changes',{
      event:'INSERT',
      schema:'public',
      table:'messages',
      filter:`chat_id=eq.${id}`
    },async p=>{
      if (chatId !== id) return;

      await renderMessage(p.new);

      if (
        p.new.sender_id !== user.id &&
        document.visibilityState === 'visible'
      ) {
        await supabase.rpc('mark_chat_message_seen',{
          p_message_id:p.new.id
        });
      }
    })

    .on('postgres_changes',{
      event:'UPDATE',
      schema:'public',
      table:'messages',
      filter:`chat_id=eq.${id}`
    },p=>{
      if (chatId !== id) return;

      const r=document.querySelector(
        `[data-receipt="${p.new.id}"]`
      );

      if(r) r.textContent=receipt(p.new);
    })

    .on('postgres_changes',{
      event:'*',
      schema:'public',
      table:'message_reactions'
    },p=>{
      if (chatId !== id) return;

      const mid=p.new?.message_id||p.old?.message_id;

      if (
        mid &&
        document.querySelector(`[data-message-id="${mid}"]`)
      ) {
        refreshReactions(mid);
      }
    })

    .subscribe(status=>{
      if(status==='CHANNEL_ERROR'||status==='TIMED_OUT') {
        console.warn('Message realtime:',status);
      }
    });

  chatChannel = supabase.channel(`eu-chat-${id}`)

    .on('postgres_changes',{
      event:'UPDATE',
      schema:'public',
      table:'chats',
      filter:`id=eq.${id}`
    },p=>{
      if (chatId===id && p.new.status==='ended') {
        strangerLeft();
      }
    })

    .on('broadcast',{
      event:'typing'
    },p=>{
      const line=$('#typingLine');

      if(line && p.payload?.user_id!==user.id) {
        line.textContent='Stranger is typing…';

        clearTimeout(typingTimeout);

        typingTimeout=setTimeout(()=>{
          if($('#typingLine')) {
            $('#typingLine').textContent='';
          }
        },1800);
      }
    })

    .subscribe(status=>{
      if(status==='CHANNEL_ERROR'||status==='TIMED_OUT') {
        console.warn('Chat realtime:',status);
      }
    });
}

async function refreshReactions(id) {
  const {data,error}=await supabase
    .from('message_reactions')
    .select('user_id,emoji')
    .eq('message_id',id);

  if(error)return;

  const bubble=document.querySelector(
    `[data-message-id="${id}"] .bubble`
  );

  if(!bubble)return;

  bubble.querySelector('.reactions')?.remove();

  const html=renderReactions(data||[],id);

  if(html) bubble.insertAdjacentHTML('beforeend',html);

  bubble.querySelectorAll('[data-reaction]').forEach(b=>{
    b.addEventListener('click',()=>toggleReaction(id,b.dataset.reaction));
  });
}

function openWhatsAppReactionTray(messageId) {
  closeReactionTray();
  ensureChatEnhancementStyles();

  const backdrop = document.createElement('div');
  backdrop.className = 'eu-wa-tray-backdrop';
  backdrop.innerHTML = `
    <div class="eu-wa-tray" role="dialog" aria-label="Choose reaction">
      <div class="eu-wa-tray-head">
        <span>Reactions</span>
        <button type="button" class="eu-wa-tray-close" aria-label="Close">×</button>
      </div>
      <div class="eu-wa-tray-scroll">
        ${WHATSAPP_EMOJI_GROUPS.map(group => `
          <div class="eu-wa-group-title">${esc(group.label)}</div>
          <div class="eu-wa-grid">
            ${group.items.map(emoji =>
              `<button type="button" data-tray-emoji="${esc(emoji)}">${esc(emoji)}</button>`
            ).join('')}
          </div>
        `).join('')}
      </div>
    </div>
  `;

  document.body.append(backdrop);
  activeReactionTray = backdrop;

  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) closeReactionTray();
  });

  backdrop.querySelector('.eu-wa-tray-close')?.addEventListener('click', closeReactionTray);

  backdrop.querySelectorAll('[data-tray-emoji]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const emoji = btn.dataset.trayEmoji;
      closeReactionTray();
      await toggleReaction(messageId, emoji);
    });
  });
}

function showReactions(id, anchorEl) {
  const existingForSame = activeReactionBar?.dataset.messageId === String(id);
  closeReactionBar();
  if (existingForSame) return;

  ensureChatEnhancementStyles();

  const bar = document.createElement('div');
  bar.className = 'eu-quick-reactions';
  bar.dataset.messageId = String(id);
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Quick reactions');

  bar.innerHTML = `
    ${QUICK_REACTIONS.map(emoji =>
      `<button type="button" data-quick-emoji="${emoji}" aria-label="React ${emoji}">${emoji}</button>`
    ).join('')}
    <button type="button" class="eu-more-emoji" data-more-emoji aria-label="More reactions">+</button>
  `;

  document.body.append(bar);
  activeReactionBar = bar;

  const rect = anchorEl?.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  const pad = 10;

  let left = rect ? rect.left + rect.width / 2 - barRect.width / 2 : window.innerWidth / 2 - barRect.width / 2;
  left = Math.max(pad, Math.min(left, window.innerWidth - barRect.width - pad));

  let top = rect ? rect.top - barRect.height - 10 : 80;
  if (top < pad && rect) top = rect.bottom + 10;

  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;

  bar.querySelectorAll('[data-quick-emoji]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const emoji = btn.dataset.quickEmoji;
      closeReactionBar();
      await toggleReaction(id, emoji);
    });
  });

  bar.querySelector('[data-more-emoji]')?.addEventListener('click', () => {
    closeReactionBar();
    openWhatsAppReactionTray(id);
  });
}

async function toggleReaction(id,emoji) {
  const {error}=await supabase.rpc('toggle_message_reaction',{
    p_message_id:id,
    p_emoji:emoji
  });

  if(error) {
    if (String(error.message || '').toLowerCase().includes('unsupported')) {
      setNotice('Ei emoji-ta backend-e allow kora nei (SQL-e allowlist update koro).');
    } else {
      setNotice(error.message);
    }
  } else {
    setNotice('','success');
    await refreshReactions(id);
  }
}

function setReply(m) {
  replyTarget=m;

  const p=$('#replyPreview');
  p.hidden=false;

  p.innerHTML=`
    <span>
      Replying to ${m.sender_id===user.id?'yourself':'Stranger'}:
      ${esc(m.body.slice(0,90))}
    </span>

    <button id="cancelReply" type="button">×</button>
  `;

  $('#cancelReply').addEventListener('click',clearReply);
  $('#messageInput').focus();
}

function clearReply() {
  replyTarget=null;

  const p=$('#replyPreview');

  if(p) p.hidden=true;
}

function toggleEmojiPicker() {
  const p=$('#emojiPicker');
  if(!p)return;
  delete p.dataset.reactMessageId;
  const nextHidden=!p.hidden;
  p.hidden=nextHidden;
  if(!nextHidden) {
    const idx=Number(p.dataset.tabIndex||0);
    p.innerHTML=buildEmojiPickerHtml(idx);
    bindEmojiPickerEvents();
  }
}

async function insertEmoji(e) {
  saveRecentEmoji(e);

  const p=$('#emojiPicker');
  const reactMsgId = p?.dataset.reactMessageId;

  if (reactMsgId) {
    delete p.dataset.reactMessageId;
    p.hidden = true;
    await toggleReaction(reactMsgId, e);
    return;
  }

  const i=$('#messageInput');

  i.value+=e;
  i.focus();

  const idx=Number(p?.dataset.tabIndex||0);
  if (p && !p.hidden) {
    p.innerHTML=buildEmojiPickerHtml(idx);
    bindEmojiPickerEvents();
  }
}

let typingSentAt = 0;

async function sendTyping() {
  if (!chatChannel || Date.now()-typingSentAt < 900) return;

  typingSentAt=Date.now();

  await chatChannel.send({
    type:'broadcast',
    event:'typing',
    payload:{user_id:user.id}
  });
}

async function sendMessage(e) {
  e.preventDefault();

  const input=$('#messageInput');
  const body=input.value.trim();

  if(!body||!chatId||sendingBusy||chatEnded)return;

  const localBan = getLocalAbuseWarnings();
  if (localBan.banUntil) {
    setNotice(`This account is banned for 24 hours (${formatBanRemaining(localBan.banUntil)}).`);
    chatEnded = true;
    setTimeout(() => homeView(), 1200);
    return;
  }

  sendingBusy=true;
  input.disabled=true;
  $('#sendBtn').disabled=true;

  if (containsPhoneNumber(body)) {
    setNotice('Phone number share is not allowed (does not count toward ban).');
    sendingBusy=false;
    input.disabled=chatEnded;
    $('#sendBtn').disabled=chatEnded;
    if(!chatEnded) input.focus();
    return;
  }

  if (isAbusive(body)) {
    const res = await recordAbuseAndMaybeBan();
    if (res.bannedNow) {
      setNotice('5 warnings reached. Your account is banned for 24 hours.');
      chatEnded = true;
      setTimeout(() => homeView(), 1400);
    } else {
      setNotice(`Abusive word blocked. Warning ${res.count} of ${MAX_ABUSE_WARNINGS}.`);
    }
    sendingBusy=false;
    input.disabled=chatEnded;
    $('#sendBtn').disabled=chatEnded;
    if(!chatEnded) input.focus();
    return;
  }

  try {
    const {data,error}=await supabase.rpc('send_chat_message',{
      p_chat_id:chatId,
      p_body:body,
      p_reply_to:replyTarget?.id||null
    });

    if(error)throw error;

    if(data?.status==='sent') {
      input.value='';
      clearReply();
      setNotice('','success');
      await loadMessages(false);

    } else if(data?.status==='warning') {
      const warnCount = Number(data.warning_count || 0);
      const bannedNow = data.banned || await apply24hSelfBanIfNeeded(warnCount);

      setNotice(
        bannedNow
          ? '5 warnings reached. Your account is banned for 24 hours.'
          : `${data.reason || 'Warning'}. Warning ${warnCount} of ${MAX_ABUSE_WARNINGS}.`
      );

      if(bannedNow) {
        chatEnded = true;
        setTimeout(()=>homeView(),1400);
      }

    } else if(data?.status==='banned') {
      await apply24hSelfBanIfNeeded(MAX_ABUSE_WARNINGS);
      setNotice('This account is banned for 24 hours.');
      chatEnded = true;
      setTimeout(()=>homeView(),1400);

    } else if(data?.status==='invalid') {
      setNotice('Enter a message of 1–1000 characters.');

    } else {
      setNotice('Message was not accepted. Please try again.');
    }

  } catch(err) {
    setNotice(err.message || 'Message could not be sent.');

  } finally {
    sendingBusy=false;

    if($('#messageInput')) {
      $('#messageInput').disabled=chatEnded;
    }

    if($('#sendBtn')) {
      $('#sendBtn').disabled=chatEnded;
    }

    if(!chatEnded) input?.focus();
  }
}

async function markIncomingSeen() {
  if(!chatId||!user||currentView!=='chat')return;

  const {data,error}=await supabase
    .from('messages')
    .select('id')
    .eq('chat_id',chatId)
    .neq('sender_id',user.id)
    .is('seen_at',null)
    .limit(100);

  if(error)return;

  for(const m of data||[]) {
    await supabase.rpc('mark_chat_message_seen',{
      p_message_id:m.id
    });
  }
}

document.addEventListener('visibilitychange',()=>{
  if(
    document.visibilityState==='visible' &&
    currentView==='chat'
  ) {
    loadMessages(false);
    markIncomingSeen();
  }
});

/* INLINE NEXT CONFIRMATION */

function confirmNext() {
  if (chatEnded) {
    resetNextConfirm();
    nextStranger();
    return;
  }

  const btn = $('#nextBtn');
  if (!btn) return;

  if (!nextConfirmArmed) {
    nextConfirmArmed = true;
    btn.textContent = 'Sure, next?';
    btn.classList.add('armed');

    clearTimeout(nextConfirmTimer);
    nextConfirmTimer = setTimeout(() => {
      resetNextConfirm();
    }, 3000);
    return;
  }

  resetNextConfirm();
  nextStranger();
}

function confirmLeave() {
  const btn = $('#leaveBtn');
  if (!btn) return;

  if (!leaveConfirmArmed) {
    leaveConfirmArmed = true;
    btn.textContent = 'Sure?';
    btn.classList.add('armed');

    clearTimeout(leaveConfirmTimer);
    leaveConfirmTimer = setTimeout(() => {
      resetLeaveConfirm();
    }, 3000);
    return;
  }

  resetLeaveConfirm();
  leaveChat(false);
}

async function nextStranger() {
  await leaveChat(true);
}

async function leaveChat(continueMatching=false) {
  if(leavingBusy)return;

  leavingBusy=true;

  const oldId=chatId;

  stopTimers();

  try {
    if(oldId) {
      await supabase.rpc('leave_chat',{
        p_chat_id:oldId
      });
    }
  } catch(e) {
    console.warn('Leave chat:',e.message);
  }

  await removeChatChannels();
  resetMessageTracking();

  chatId=null;
  chatEnded=false;
  replyTarget=null;
  leavingBusy=false;

  if(continueMatching) {
    await matchNext();
  } else {
    homeView();
  }
}

function showChatMenu() {
  if (!chatId) return;
  ensureChatEnhancementStyles();
  $('#reportModal')?.remove();

  const reasons = ['Abusive / vulgar', 'Harassment', 'Spam / links', 'Underage / unsafe'];
  let selectedReason = reasons[0];

  const overlay = document.createElement('div');
  overlay.className = 'eu-confirm-backdrop';
  overlay.id = 'reportModal';

  overlay.innerHTML = `
    <div class="eu-confirm-card" role="dialog" aria-modal="true" aria-labelledby="reportTitle">
      <h3 id="reportTitle">Report stranger</h3>
      <p>Select a reason or write details. Reports help keep EU Stranger safe.</p>
      <div class="eu-report-reasons" id="reportChips">
        ${reasons.map((r, i) =>
          `<button type="button" class="eu-report-chip ${i === 0 ? 'active' : ''}" data-reason="${esc(r)}">${esc(r)}</button>`
        ).join('')}
      </div>
      <input type="text" class="eu-report-input" id="reportDetails" maxlength="240" placeholder="Optional details…">
      <div class="eu-confirm-actions">
        <button type="button" class="eu-confirm-cancel" id="reportCancel">Cancel</button>
        <button type="button" class="eu-confirm-yes" id="reportSubmit">Submit report</button>
      </div>
    </div>
  `;

  document.body.append(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener('click', e => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('#reportCancel')?.addEventListener('click', close);

  overlay.querySelectorAll('.eu-report-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      overlay.querySelectorAll('.eu-report-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      selectedReason = chip.dataset.reason;
    });
  });

  overlay.querySelector('#reportSubmit')?.addEventListener('click', async () => {
    const extra = overlay.querySelector('#reportDetails')?.value.trim();
    const finalReason = extra ? `${selectedReason}: ${extra}` : selectedReason;
    close();
    await reportUser(finalReason);
  });
}

async function reportUser(reason) {
  if(!reason?.trim()||!chatId)return;

  const {error}=await supabase.rpc('report_chat_user',{
    p_chat_id:chatId,
    p_reason:reason.trim()
  });

  if(error) {
    setNotice(error.message);
  } else {
    setNotice('Report submitted. Thank you.', 'success');
    await leaveChat(false);
  }
}

/* STRANGER LEFT */

function strangerLeft(message='Stranger left the conversation.') {

  if (currentView !== 'chat' || chatEnded) return;

  chatEnded=true;

  stopTimers();

  removeChatChannels().catch(()=>{});

  const status=$('#connectionStatus');

  if(status) {
    status.textContent='Stranger left';
  }

  const banner=$('#chatEndedNotice');

  if(banner) {
    banner.textContent=
      `${message} Tap Next to meet someone new.`;

    banner.hidden=false;
  }

  const input=$('#messageInput');
  const send=$('#sendBtn');
  const emoji=$('#emojiBtn');

  if(input) {
    input.disabled=true;
    input.placeholder='Stranger has left';
  }

  if(send) send.disabled=true;
  if(emoji) emoji.disabled=true;

  resetNextConfirm();

  const next=$('#nextBtn');

  if(next) {
    next.textContent='⟳ Find next stranger';
  }

  const typing=$('#typingLine');

  if(typing) typing.textContent='';

  const reply=$('#replyPreview');

  if(reply) reply.hidden=true;

  replyTarget=null;
}

function scrollMessages() {
  const b=$('#messages');

  if(b) {
    b.scrollTop=b.scrollHeight;
  }
}

function showInfo(type) {
  const content={
    About:
      'EU Stranger is an independent anonymous text-chat project. It is not an official university service unless formally approved.',

    Help:
      'Use Next to end this chat and find another person. Use Leave to return home. Report unsafe behaviour.',

    Rules:
      'Be respectful. No harassment, hate, threats, sexual exploitation, phone numbers, links, spam or personal information.',

    Privacy:
      'Anonymous authentication is used for matching and safety controls. Do not share identifying information. Reports may be retained for moderation.'
  };

  alert(`${type}\n\n${content[type]||''}`);
}

homeView();
