
import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const app = document.querySelector('#app');

let supabase = null;
let user = null;
let chatId = null;
let messageChannel = null;
let chatChannel = null;
let matchTimer = null;
let heartbeatTimer = null;
let currentView = 'home';
let theme = localStorage.getItem('eu-theme') || 'dark';

const logo = `<div class="mark" aria-label="EU Stranger logo"><i></i><b></b></div>`;

const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));

const setTheme = () => {
  document.documentElement.dataset.theme = theme;
};

function shell(content) {
  app.innerHTML = `
    <main class="page">
      <header class="topbar">
        <div class="brand-mini">
          ${logo}
          <span>EU Stranger</span>
        </div>
        <div class="top-actions">
          <button class="icon-btn" id="onlineBtn" aria-label="Online users">
            <span class="people">♧</span>
          </button>
          <button class="icon-btn" id="themeBtn" aria-label="Toggle theme">☼</button>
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
    </main>`;

  setTheme();

  document.querySelector('#themeBtn')?.addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('eu-theme', theme);
    setTheme();
  });

  document.querySelectorAll('[data-info]').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      showInfo(a.dataset.info);
    });
  });

  document.querySelector('#onlineBtn')?.addEventListener('click', () => {
    alert('Online count is not displayed until a live presence counter is configured.');
  });
}

function homeView() {
  currentView = 'home';

  shell(`
    <section class="hero-card">
      ${logo}
      <p class="eyebrow">EASTERN UNIVERSITY COMMUNITY</p>
      <h1>Talk to one random stranger.</h1>
      <p class="subhead">Text only. No signup. Just two strangers.</p>

      <div class="online">
        <span class="live-dot"></span>
        <strong id="onlineCount">EU Stranger</strong>
        <span>community chat</span>
      </div>

      <button class="start-btn" id="startBtn">
        Start chatting <span>→</span>
      </button>

      <div class="zero-history">♙ &nbsp; Zero history</div>

      <div class="promises">
        <span>✓ No signup, no profile</span>
        <span>✓ Chats are temporary</span>
        <span>✓ Deleted when chat ends</span>
      </div>

      <p class="privacy-note">
        We do not show names or profiles. Text messages only.
        Phone numbers, links, photos and videos are not allowed.
        Chats are temporary; reported chats may be retained for safety review.
        You must be 18 or older to use this site.
      </p>
    </section>
  `);

  document.querySelector('#startBtn').addEventListener('click', rulesView);
}

function rulesView() {
  currentView = 'rules';

  shell(`
    <section class="rules-wrap">
      <button class="back-btn" id="backHome">
        ‹ <span>Before you start</span>
      </button>

      <div class="rules-card">
        ${rule('AGE 18', 'You must be 18 or older. If you are younger, please leave.')}
        ${rule('RESPECT', 'No harassment, threats, bullying or hate.')}
        ${rule('CLEAN', 'No sexual content, abusive language or threats.')}
        ${rule('PRIVATE', 'No phone numbers, links or social media.')}
        ${rule('NO MEDIA', 'Text only. No photos, videos, files or voice messages.')}
        ${rule('NO ADS', 'No promoting, selling, scams or illegal activity.')}
        ${rule('HUMANS ONLY', 'Do not use bots or automated messages.')}
        ${rule('REPORT', 'Report rule breakers. Repeated violations can lead to a ban.')}
      </div>

      <p class="muted rules-note">
        Chats are temporary. Messages are removed from active chat when the chat ends.
        Reports and moderation records may be retained for safety.
      </p>

      <label class="agree">
        <input type="checkbox" id="agreeBox">
        <span>I am 18 or older and agree to the rules, Terms and Privacy Policy.</span>
      </label>

      <p class="muted small">
        By continuing, you agree not to share personal contact details
        or attempt to identify another student.
      </p>

      <button class="start-btn full" id="confirmStart" disabled>
        Start chatting
      </button>

      <p class="error-text" id="rulesError"></p>
    </section>
  `);

  document.querySelector('#backHome').addEventListener('click', homeView);

  const box = document.querySelector('#agreeBox');
  const btn = document.querySelector('#confirmStart');

  box.addEventListener('change', () => {
    btn.disabled = !box.checked;
  });

  btn.addEventListener('click', startMatching);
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
      'Supabase is not configured yet. Add the Supabase URL and anon key to your GitHub repository secrets.'
    );
  }

  if (!supabase) {
    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }

  const {
    data: { session }
  } = await supabase.auth.getSession();

  if (session?.user) {
    user = session.user;
  } else {
    const { data, error } = await supabase.auth.signInAnonymously();

    if (error) throw error;

    user = data.user;
  }

  const { error: profileError } = await supabase.rpc('ensure_eu_profile');

  if (profileError) throw profileError;

  const { data: profile } = await supabase
    .from('profiles')
    .select('is_banned,warning_count')
    .eq('user_id', user.id)
    .maybeSingle();

  if (profile?.is_banned) {
    throw new Error(
      'This anonymous account has been banned for repeated rule violations.'
    );
  }
}

async function startMatching() {
  const btn = document.querySelector('#confirmStart');

  btn.disabled = true;
  btn.textContent = 'Connecting…';

  try {
    await connect();
    await matchNext();
  } catch (e) {
    document.querySelector('#rulesError').textContent =
      e.message || 'Could not connect. Please try again.';

    btn.disabled = false;
    btn.textContent = 'Start chatting';
  }
}

async function matchNext() {
  currentView = 'matching';
  chatId = null;

  shell(`
    <section class="matching-card">
      <div class="spinner"></div>
      <h2>Finding a stranger…</h2>
      <p class="muted">Connecting you with another active EU Stranger.</p>
      <button class="secondary-btn" id="cancelMatch">Cancel</button>
    </section>
  `);

  document.querySelector('#cancelMatch').addEventListener('click', async () => {
    clearInterval(matchTimer);

    if (supabase) {
      await supabase.rpc('cancel_matching');
    }

    homeView();
  });

  const check = async () => {
    const { data, error } = await supabase.rpc('find_or_create_chat');

    if (error) {
      clearInterval(matchTimer);

      const p = document.querySelector('.matching-card p');
      if (p) p.textContent = error.message;

      return;
    }

    if (data.status === 'banned') {
      clearInterval(matchTimer);

      document.querySelector('.matching-card h2').textContent =
        'Access restricted';

      document.querySelector('.matching-card p').textContent =
        'This account has been banned for repeated rule violations.';

      return;
    }

    if (data.status === 'matched' && data.chat_id) {
      clearInterval(matchTimer);
      chatId = data.chat_id;
      openChat();
    }
  };

  await check();

  if (currentView === 'matching') {
    matchTimer = setInterval(check, 2500);
  }
}

async function openChat() {
  currentView = 'chat';

  shell(`
    <section class="chat-shell">
      <div class="chat-head">
        <div class="avatar-mark">${logo}</div>

        <div>
          <strong>Stranger connected</strong>
          <div class="status">
            <i class="live-dot"></i> Private chat
          </div>
        </div>

        <button class="more-btn" id="reportBtn" title="Report">⋮</button>
      </div>

      <div class="chat-intro">
        You are now chatting with a stranger. Say hi!
      </div>

      <div class="messages" id="messages">
        <div class="empty-chat">
          Be kind. Don't share personal information.
        </div>
      </div>

      <div class="chat-notice" id="chatNotice"></div>

      <form class="composer" id="composer">
        <button type="button" class="next-btn" id="nextBtn">Next</button>

        <input
          id="messageInput"
          maxlength="1000"
          autocomplete="off"
          placeholder="Type a message"
          aria-label="Message"
        >

        <button class="send-btn" type="submit" aria-label="Send">
          ➤
        </button>
      </form>
    </section>
  `);

  document.querySelector('#nextBtn').addEventListener('click', nextStranger);

  document.querySelector('#reportBtn').addEventListener('click', reportUser);

  document.querySelector('#composer').addEventListener('submit', sendMessage);

  await loadMessages();

  subscribeChat();

  heartbeatTimer = setInterval(async () => {
    if (!user || !chatId || currentView !== 'chat') return;

    await supabase.rpc('ensure_eu_profile');

    const { data: member } = await supabase
      .from('chat_members')
      .select('active')
      .eq('chat_id', chatId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (!member?.active) strangerLeft();
  }, 5000);
}

async function loadMessages() {
  const { data, error } = await supabase
    .from('messages')
    .select('id,sender_id,body,created_at')
    .eq('chat_id', chatId)
    .order('created_at');

  if (error) {
    notice(error.message);
    return;
  }

  const box = document.querySelector('#messages');

  if (!box) return;

  box.innerHTML = '';

  (data || []).forEach(renderMessage);

  scrollMessages();
}

function renderMessage(m) {
  const box = document.querySelector('#messages');

  if (!box) return;

  const empty = box.querySelector('.empty-chat');

  empty?.remove();

  const el = document.createElement('div');

  el.className = `bubble ${
    m.sender_id === user.id ? 'mine' : 'theirs'
  }`;

  el.innerHTML = `
    <div>${esc(m.body)}</div>
    <time>
      ${new Date(m.created_at).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      })}
    </time>
  `;

  box.append(el);

  scrollMessages();
}

function subscribeChat() {
  if (messageChannel) {
    supabase.removeChannel(messageChannel);
  }

  if (chatChannel) {
    supabase.removeChannel(chatChannel);
  }

  messageChannel = supabase
    .channel(`messages-${chatId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `chat_id=eq.${chatId}`
      },
      payload => renderMessage(payload.new)
    )
    .subscribe();

  chatChannel = supabase
    .channel(`chat-${chatId}`)
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'chats',
        filter: `id=eq.${chatId}`
      },
      payload => {
        if (payload.new.status === 'ended') {
          strangerLeft();
        }
      }
    )
    .subscribe();
}

async function sendMessage(e) {
  e.preventDefault();

  const input = document.querySelector('#messageInput');
  const body = input.value.trim();

  if (!body || !chatId) return;

  input.disabled = true;

  try {
    const { data, error } = await supabase.rpc(
      'send_chat_message',
      {
        p_chat_id: chatId,
        p_body: body
      }
    );

    if (error) throw error;

    if (data.status === 'sent') {
      input.value = '';
      notice('');
    } else if (data.status === 'warning') {
      notice(
        `${data.reason}. Warning ${data.warning_count} of 5.${
          data.banned ? ' Your account is now banned.' : ''
        }`
      );

      if (data.banned) {
        setTimeout(homeView, 1800);
      }
    } else if (data.status === 'banned') {
      notice('You are banned from EU Stranger.');
    } else if (data.status === 'invalid') {
      notice('Please enter a valid message.');
    } else {
      notice('Message could not be sent.');
    }

  } catch (error) {
    console.error('Send message error:', error);
    notice(error.message || 'Message sending failed.');
  } finally {
    input.disabled = false;
    input.focus();
  }
}

function notice(text) {
  const n = document.querySelector('#chatNotice');

  if (n) n.textContent = text;
}

function scrollMessages() {
  const b = document.querySelector('#messages');

  if (b) b.scrollTop = b.scrollHeight;
}

async function nextStranger() {
  if (!confirm('Are you sure you want to leave this stranger and find someone new?')) {
    return;
  }

  clearInterval(heartbeatTimer);
  clearInterval(matchTimer);

  if (chatId) {
    await supabase.rpc('leave_chat', {
      p_chat_id: chatId
    });
  }

  if (messageChannel) {
    supabase.removeChannel(messageChannel);
    messageChannel = null;
  }

  if (chatChannel) {
    supabase.removeChannel(chatChannel);
    chatChannel = null;
  }

  chatId = null;

  matchNext();
}

function strangerLeft() {
  if (currentView !== 'chat') return;

  clearInterval(heartbeatTimer);

  if (messageChannel) {
    supabase.removeChannel(messageChannel);
    messageChannel = null;
  }

  if (chatChannel) {
    supabase.removeChannel(chatChannel);
    chatChannel = null;
  }

  currentView = 'ended';

  shell(`
    <section class="ended-card">
      <div class="chat-head">
        <div class="avatar-mark">${logo}</div>

        <div>
          <strong>Stranger left</strong>
          <div class="status">
            <i class="live-dot"></i> Chat ended
          </div>
        </div>
      </div>

      <h2>Chat over. Talk to someone new?</h2>

      <div class="ended-actions">
        <button class="secondary-btn" id="homeBtn">Home</button>
        <button class="start-btn" id="newChatBtn">New chat</button>
      </div>

      <p class="muted">
        This conversation is over. Start a new random chat whenever you're ready.
      </p>
    </section>
  `);

  document.querySelector('#homeBtn').addEventListener('click', homeView);

  document.querySelector('#newChatBtn').addEventListener('click', matchNext);
}

async function reportUser() {
  const reason = prompt('Why are you reporting this stranger?');

  if (!reason) return;

  const { error } = await supabase.rpc('report_chat_user', {
    p_chat_id: chatId,
    p_reason: reason
  });

  if (error) {
    notice(error.message);
  } else {
    notice('Report submitted. Thank you for helping keep EU Stranger safe.');

    setTimeout(nextStranger, 900);
  }
}

function showInfo(type) {
  const content = {
    About:
      'EU Stranger is an anonymous, text-only chat space for adults in the Eastern University community. It is not an official university service unless the university formally adopts it.',

    Help:
      'If a chat makes you uncomfortable, use Next to leave or Report to alert moderators. Never share your phone number, address, password or other personal details.',

    Rules:
      'Be respectful. No harassment, hate, threats, sexual content, phone numbers, links, spam, photos, videos or files. Five detected violations result in an automatic ban.',

    Privacy:
      'No public profile is shown. Anonymous authentication is used to keep a temporary technical account and enforce safety limits. Active chat messages are removed from the live chat when the session ends; moderation reports and warning records may be retained.'
  };

  alert(`${type}\n\n${content[type] || ''}`);
}

homeView();
