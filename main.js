import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const app = document.querySelector('#app');

let supabase, user, chatId, messageChannel, chatChannel, matchTimer, heartbeatTimer;
let currentView = 'home';
let replyTarget = null;
let typingChannel = null;
let typingTimer = null;
let theme = localStorage.getItem('eu-theme') || 'light';
const EMOJIS = ['❤️','😂','😍','👍','😮','😢','🔥','👏'];
const logo = '<span class="brand-symbol">✦</span>';
const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time = value => new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const setTheme = () => document.documentElement.dataset.theme = theme;

function shell(content) {
  app.innerHTML = `<main class="page">
    <header class="topbar"><a class="brand-mini" href="#" id="brandHome">${logo}<span>EU STRANGER</span></a>
      <div class="top-actions"><button class="icon-btn" id="themeBtn" aria-label="Toggle theme">☼</button></div>
    </header>${content}
    <footer><a href="#" data-info="About">About</a><span>·</span><a href="#" data-info="Help">Help</a><span>·</span><a href="#" data-info="Rules">Rules</a><span>·</span><a href="#" data-info="Privacy">Privacy</a></footer>
  </main>`;
  setTheme();
  document.querySelector('#brandHome')?.addEventListener('click', e => {e.preventDefault(); if(currentView !== 'chat') homeView();});
  document.querySelector('#themeBtn')?.addEventListener('click', () => {
    theme = theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('eu-theme', theme); setTheme();
  });
  document.querySelectorAll('[data-info]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); showInfo(a.dataset.info);
  }));
}

function homeView() {
  currentView = 'home';
  shell(`<section class="hero-card">
    <div class="hero-art"><span>💬</span><i>✨</i><b>💗</b></div>
    <p class="eyebrow">A LITTLE CHAT, A NEW CONNECTION</p>
    <h1>Someone new is just a hello away.</h1>
    <p class="subhead">Meet a random stranger. Share a smile. Keep it kind.</p>
    <div class="feature-pills"><span>💜 Anonymous</span><span>🌸 Text only</span><span>🫧 Temporary chats</span></div>
    <button class="start-btn" id="startBtn">Start chatting <span>→</span></button>
    <p class="privacy-note">For adults 18+. Never share passwords, phone numbers, addresses or personal contact details.</p>
  </section>`);
  document.querySelector('#startBtn').addEventListener('click', rulesView);
}

function rulesView() {
  currentView = 'rules';
  shell(`<section class="rules-wrap">
    <button class="back-btn" id="backHome">← <span>Before you start</span></button>
    <div class="rules-card">
      ${rule('18+ ONLY','You must be 18 or older.')}
      ${rule('BE KIND','No harassment, threats, bullying or hate.')}
      ${rule('STAY PRIVATE','No phone numbers, links or social accounts.')}
      ${rule('TEXT ONLY','No photos, videos, files or voice messages.')}
      ${rule('NO SPAM','No ads, scams, selling or automated messages.')}
      ${rule('REPORT','Report rule breakers to help keep the community safe.')}
    </div>
    <p class="muted rules-note">Chats are temporary. Reports and moderation records may be retained for safety.</p>
    <label class="agree"><input type="checkbox" id="agreeBox"><span>I am 18 or older and agree to the rules, Terms and Privacy Policy.</span></label>
    <button class="start-btn full" id="confirmStart" disabled>Agree & find a stranger</button>
    <p class="error-text" id="rulesError"></p>
  </section>`);
  document.querySelector('#backHome').addEventListener('click', homeView);
  const box = document.querySelector('#agreeBox'), btn = document.querySelector('#confirmStart');
  box.addEventListener('change', () => btn.disabled = !box.checked);
  btn.addEventListener('click', startMatching);
}
function rule(tag, text) { return `<div class="rule-row"><strong>${tag}</strong><span>${text}</span></div>`; }

async function connect() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new Error('Supabase is not configured. Check your Vite environment variables.');
  if (!supabase) supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const {data:{session}} = await supabase.auth.getSession();
  if (session?.user) user = session.user;
  else {
    const {data,error} = await supabase.auth.signInAnonymously();
    if (error) throw error;
    user = data.user;
  }
  const {error:profileError} = await supabase.rpc('ensure_eu_profile');
  if (profileError) throw profileError;
  const {data:profile} = await supabase.from('profiles').select('is_banned').eq('user_id',user.id).maybeSingle();
  if (profile?.is_banned) throw new Error('This account has been restricted for repeated rule violations.');
}

async function startMatching() {
  const btn = document.querySelector('#confirmStart');
  btn.disabled = true; btn.textContent = 'Connecting…';
  try { await connect(); await matchNext(); }
  catch(e) {
    const error = document.querySelector('#rulesError');
    if(error) error.textContent = e.message || 'Could not connect. Please try again.';
    btn.disabled = false; btn.textContent = 'Agree & find a stranger';
  }
}

async function matchNext() {
  currentView = 'matching'; chatId = null;
  shell(`<section class="matching-card"><div class="spinner"></div><h2>Finding your person…</h2>
    <p class="muted">Looking for another active EU Stranger.</p><button class="secondary-btn" id="cancelMatch">Cancel</button></section>`);
  document.querySelector('#cancelMatch').addEventListener('click', async () => {
    clearInterval(matchTimer); await supabase.rpc('cancel_matching'); homeView();
  });
  const check = async () => {
    const {data,error} = await supabase.rpc('find_or_create_chat');
    if(error) { clearInterval(matchTimer); const p=document.querySelector('.matching-card p'); if(p)p.textContent=error.message; return; }
    if(data.status==='banned') { clearInterval(matchTimer); const h=document.querySelector('.matching-card h2'); if(h)h.textContent='Access restricted'; return; }
    if(data.status==='matched' && data.chat_id) { clearInterval(matchTimer); chatId=data.chat_id; openChat(); }
  };
  await check();
  if(currentView==='matching') matchTimer=setInterval(check,2500);
}

async function openChat() {
  currentView='chat'; replyTarget=null;
  shell(`<section class="chat-shell">
    <div class="chat-head">
      <div class="stranger-avatar">👤</div>
      <div class="chat-person"><strong>EU Stranger</strong><div class="status"><i class="live-dot"></i> Connected · Anonymous</div></div>
      <button class="more-btn" id="chatMenuBtn" aria-label="Chat options">•••</button>
    </div>
    <div class="chat-intro">You are connected! Say hello 💜</div>
    <div class="messages" id="messages"><div class="empty-chat">Your conversation starts here ✨</div></div>
    <div class="typing-line" id="typingLine"></div>
    <div class="reply-preview" id="replyPreview" hidden></div>
    <div class="chat-notice" id="chatNotice" role="status"></div>
    <form class="composer" id="composer">
      <button type="button" class="emoji-open" id="emojiBtn" aria-label="Choose emoji">☺</button>
      <input id="messageInput" maxlength="1000" autocomplete="off" placeholder="Write a message…" aria-label="Message">
      <button class="send-btn" type="submit" aria-label="Send message">➤</button>
    </form>
    <div class="composer-bottom"><button id="nextBtn" class="next-btn">⟳ Next stranger</button><button id="leaveBtn" class="leave-btn">Leave chat</button></div>
    <div class="emoji-picker" id="emojiPicker" hidden>${EMOJIS.map(x=>`<button type="button" data-emoji="${x}">${x}</button>`).join('')}</div>
  </section>`);
  document.querySelector('#nextBtn').addEventListener('click', confirmNext);
  document.querySelector('#leaveBtn').addEventListener('click', confirmLeave);
  document.querySelector('#chatMenuBtn').addEventListener('click', showChatMenu);
  document.querySelector('#composer').addEventListener('submit', sendMessage);
  document.querySelector('#emojiBtn').addEventListener('click', toggleEmojiPicker);
  document.querySelectorAll('[data-emoji]').forEach(b=>b.addEventListener('click',()=>insertEmoji(b.dataset.emoji)));
  document.querySelector('#messageInput').addEventListener('input', sendTyping);
  await loadMessages();
  subscribeChat();
  heartbeatTimer=setInterval(async()=>{
    if(!user||!chatId||currentView!=='chat')return;
    const {data:member}=await supabase.from('chat_members').select('active').eq('chat_id',chatId).eq('user_id',user.id).maybeSingle();
    if(!member?.active) strangerLeft();
  },5000);
}

async function loadMessages() {
  const {data,error}=await supabase.from('messages')
    .select('id,sender_id,body,created_at,delivered_at,seen_at,reply_to')
    .eq('chat_id',chatId).order('created_at');
  if(error){notice(error.message);return;}
  const box=document.querySelector('#messages'); if(!box)return;
  box.innerHTML='';
  for(const m of (data||[])) await renderMessage(m);
  scrollMessages();
  if(document.visibilityState==='visible') markIncomingSeen();
}

async function renderMessage(m) {
  const box=document.querySelector('#messages'); if(!box || box.querySelector(`[data-message-id="${m.id}"]`))return;
  box.querySelector('.empty-chat')?.remove();
  let reply='';
  if(m.reply_to) {
    const {data:r}=await supabase.from('messages').select('body,sender_id').eq('id',m.reply_to).maybeSingle();
    if(r) reply=`<div class="quoted">${r.sender_id===user.id?'You':'Stranger'}: ${esc(r.body)}</div>`;
  }
  const mine=m.sender_id===user.id;
  const {data:reactions}=await supabase.from('message_reactions').select('user_id,emoji').eq('message_id',m.id);
  const reactionHtml=renderReactions(reactions||[]);
  const el=document.createElement('article');
  el.className=`message-row ${mine?'mine':'theirs'}`;
  el.dataset.messageId=m.id;
  el.innerHTML=`<div class="bubble ${mine?'mine':'theirs'}">
    ${reply}<div class="bubble-body">${esc(m.body)}</div>
    <div class="bubble-meta"><time>${time(m.created_at)}</time>${mine?`<span class="receipt" data-receipt="${m.id}">${receipt(m)}</span>`:''}</div>
    ${reactionHtml}
    <div class="message-tools"><button data-reply="${m.id}">↩ Reply</button><button data-react="${m.id}">☺ React</button><button data-copy="${m.id}">Copy</button></div>
  </div>`;
  box.append(el);
  el.querySelector('[data-reply]')?.addEventListener('click',()=>setReply(m));
  el.querySelector('[data-react]')?.addEventListener('click',()=>showReactions(m.id));
  el.querySelector('[data-copy]')?.addEventListener('click',()=>navigator.clipboard?.writeText(m.body).then(()=>notice('Message copied')));
  if(!mine) await supabase.rpc('mark_chat_message_delivered',{p_message_id:m.id});
  scrollMessages();
}

function receipt(m) {
  if(m.seen_at)return '✓✓ Seen';
  if(m.delivered_at)return '✓✓ Delivered';
  return '✓ Sent';
}
function renderReactions(rows) {
  if(!rows.length)return '';
  return `<div class="reactions">${EMOJIS.filter(e=>rows.some(r=>r.emoji===e)).map(e=>{
    const count=rows.filter(r=>r.emoji===e).length;
    const mine=rows.some(r=>r.emoji===e&&r.user_id===user.id);
    return `<button class="reaction ${mine?'selected':''}" data-reaction="${e}">${e} ${count}</button>`;
  }).join('')}</div>`;
}

function subscribeChat() {
  if(messageChannel)supabase.removeChannel(messageChannel);
  if(chatChannel)supabase.removeChannel(chatChannel);
  messageChannel=supabase.channel(`messages-${chatId}`)
    .on('postgres_changes',{event:'INSERT',schema:'public',table:'messages',filter:`chat_id=eq.${chatId}`},async p=>{
      await renderMessage(p.new);
      if(p.new.sender_id!==user.id && document.visibilityState==='visible') {
        await supabase.rpc('mark_chat_message_seen',{p_message_id:p.new.id});
      }
    })
    .on('postgres_changes',{event:'UPDATE',schema:'public',table:'messages',filter:`chat_id=eq.${chatId}`},p=>{
      const r=document.querySelector(`[data-receipt="${p.new.id}"]`);
      if(r)r.textContent=receipt(p.new);
    })
    .on('postgres_changes',{event:'*',schema:'public',table:'message_reactions'},p=>{
      const id=p.new?.message_id||p.old?.message_id;
      if(id)refreshReactions(id);
    }).subscribe();

  chatChannel=supabase.channel(`chat-${chatId}`)
    .on('postgres_changes',{event:'UPDATE',schema:'public',table:'chats',filter:`id=eq.${chatId}`},p=>{
      if(p.new.status==='ended')strangerLeft();
    })
    .on('broadcast',{event:'typing'},p=>{
      const line=document.querySelector('#typingLine');
      if(line && p.payload?.user_id!==user.id) {
        line.textContent='Stranger is typing…';
        clearTimeout(typingTimer); typingTimer=setTimeout(()=>line.textContent='',1800);
      }
    }).subscribe();
}

async function refreshReactions(id) {
  const {data}=await supabase.from('message_reactions').select('user_id,emoji').eq('message_id',id);
  const row=document.querySelector(`[data-message-id="${id}"] .reactions`);
  const html=renderReactions(data||[]);
  if(row)row.outerHTML=html; else if(html)document.querySelector(`[data-message-id="${id}"] .bubble`)?.insertAdjacentHTML('beforeend',html);
  document.querySelectorAll(`[data-message-id="${id}"] [data-reaction]`).forEach(b=>b.addEventListener('click',()=>toggleReaction(id,b.dataset.reaction)));
}
async function showReactions(id) {
  const chosen=prompt('Choose a reaction: '+EMOJIS.join(' '));
  if(chosen && EMOJIS.includes(chosen))await toggleReaction(id,chosen);
}
async function toggleReaction(id,emoji) {
  const {error}=await supabase.rpc('toggle_message_reaction',{p_message_id:id,p_emoji:emoji});
  if(error)notice(error.message); else await refreshReactions(id);
}

function setReply(m) {
  replyTarget=m;
  const p=document.querySelector('#replyPreview');
  p.hidden=false;
  p.innerHTML=`<span>Replying to ${m.sender_id===user.id?'yourself':'Stranger'}: ${esc(m.body.slice(0,90))}</span><button id="cancelReply" type="button">×</button>`;
  document.querySelector('#cancelReply').addEventListener('click',clearReply);
  document.querySelector('#messageInput').focus();
}
function clearReply(){replyTarget=null;const p=document.querySelector('#replyPreview');if(p)p.hidden=true;}
function toggleEmojiPicker(){const p=document.querySelector('#emojiPicker');p.hidden=!p.hidden;}
function insertEmoji(emoji){const i=document.querySelector('#messageInput');i.value+=emoji;i.focus();document.querySelector('#emojiPicker').hidden=true;}
async function sendTyping() {
  if(!chatChannel)return;
  await chatChannel.send({type:'broadcast',event:'typing',payload:{user_id:user.id}});
}
async function sendMessage(e) {
  e.preventDefault();
  const input=document.querySelector('#messageInput'),body=input.value.trim();
  if(!body||!chatId)return;
  input.disabled=true;
  const {data,error}=await supabase.rpc('send_chat_message',{p_chat_id:chatId,p_body:body,p_reply_to:replyTarget?.id||null});
  input.disabled=false;
  if(error){notice(error.message);return;}
  if(data.status==='sent'){input.value='';clearReply();notice('');}
  else if(data.status==='warning'){notice(`${data.reason}. Warning ${data.warning_count} of 5.`);if(data.banned)setTimeout(homeView,1500);}
  else if(data.status==='banned')notice('This account is restricted.');
  else notice('Message could not be sent.');
  input.focus();
}
async function markIncomingSeen() {
  if(!chatId||!user)return;
  const {data}=await supabase.from('messages').select('id')
    .eq('chat_id',chatId).neq('sender_id',user.id).is('seen_at',null);
  for(const m of data||[])await supabase.rpc('mark_chat_message_seen',{p_message_id:m.id});
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&currentView==='chat')markIncomingSeen();});

function confirmNext() {
  if(confirm('Find a new stranger? Your current chat will end.')) nextStranger();
}
function confirmLeave() {
  if(confirm('Leave this conversation? The chat will end for both people.')) leaveChat();
}
async function nextStranger(){await leaveChat(true);}
async function leaveChat(continueMatching=false) {
  clearInterval(heartbeatTimer);
  if(chatId)await supabase.rpc('leave_chat',{p_chat_id:chatId});
  if(messageChannel)supabase.removeChannel(messageChannel);
  if(chatChannel)supabase.removeChannel(chatChannel);
  chatId=null;
  if(continueMatching)await matchNext(); else homeView();
}
function showChatMenu() {
  const action=prompt('Type "report" to report this stranger, or "cancel".');
  if(action?.toLowerCase()==='report')reportUser();
}
async function reportUser() {
  const reason=prompt('Why are you reporting this stranger?');
  if(!reason?.trim())return;
  const {error}=await supabase.rpc('report_chat_user',{p_chat_id:chatId,p_reason:reason.trim()});
  if(error)notice(error.message);
  else {notice('Report submitted. Thank you.');setTimeout(()=>leaveChat(false),700);}
}
function strangerLeft() {
  if(currentView!=='chat')return;
  clearInterval(heartbeatTimer);
  if(messageChannel)supabase.removeChannel(messageChannel);
  if(chatChannel)supabase.removeChannel(chatChannel);
  currentView='ended';
  shell(`<section class="ended-card"><div class="ended-emoji">🌷</div><h2>Chat ended</h2><p class="muted">Your stranger has left the conversation.</p>
    <div class="ended-actions"><button class="secondary-btn" id="homeBtn">Home</button><button class="start-btn" id="newChatBtn">Find someone new</button></div></section>`);
  document.querySelector('#homeBtn').addEventListener('click',homeView);
  document.querySelector('#newChatBtn').addEventListener('click',matchNext);
}
function notice(text){const n=document.querySelector('#chatNotice');if(n)n.textContent=text;}
function scrollMessages(){const b=document.querySelector('#messages');if(b)b.scrollTop=b.scrollHeight;}
function showInfo(type) {
  const content={
    About:'EU Stranger is an anonymous, text-only chat space for adults in the Eastern University community. It is not an official university service unless formally adopted.',
    Help:'Use Next or Leave to end a chat. Report unsafe behaviour. Never share personal information.',
    Rules:'Be respectful. No harassment, hate, threats, sexual content, phone numbers, links, spam, photos, videos or files.',
    Privacy:'Anonymous authentication is used for temporary chat and safety controls. Reports and moderation records may be retained.'
  };
  alert(`${type}\n\n${content[type]||''}`);
}
homeView();
