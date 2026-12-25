import { createClient } from '@supabase/supabase-js';
import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const app = document.querySelector('#app');

let supabase, user, chatId = null;
let currentView = 'home';
let matchTimer = null, heartbeatTimer = null, messagePollTimer = null;
let messageChannel = null, chatChannel = null;
let matchingBusy = false, sendingBusy = false, leavingBusy = false;
let lastMessageAt = null, replyTarget = null, typingTimeout = null;
const EMOJIS = ['❤️','😂','😍','👍','😮','😢','🔥','👏','🥰','✨'];

const esc = (s='') => String(s).replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));
const time = v => new Date(v).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const $ = s => document.querySelector(s);

function stopTimers() {
  clearInterval(matchTimer); clearInterval(heartbeatTimer); clearInterval(messagePollTimer);
  matchTimer = heartbeatTimer = messagePollTimer = null;
}
async function removeChannels() {
  if (messageChannel) await supabase.removeChannel(messageChannel);
  if (chatChannel) await supabase.removeChannel(chatChannel);
  messageChannel = chatChannel = null;
}
function setNotice(message, kind='error') {
  const el = $('#chatNotice') || $('#pageNotice');
  if (el) { el.textContent = message || ''; el.dataset.kind = kind; }
}
function shell(content) {
  app.innerHTML = `<main class="page">
    <header class="topbar">
      <a class="brand-mini" href="#" id="brandHome"><span class="brand-symbol">✦</span><span>EU STRANGER</span></a>
      <div class="top-actions"><button class="icon-btn" id="themeBtn" aria-label="Change theme">☼</button></div>
    </header>
    ${content}
    <footer><a href="#" data-info="About">About</a><span>·</span><a href="#" data-info="Help">Help</a><span>·</span><a href="#" data-info="Rules">Rules</a><span>·</span><a href="#" data-info="Privacy">Privacy</a></footer>
  </main>`;
  document.documentElement.dataset.theme = localStorage.getItem('eu-theme') || 'light';
  $('#brandHome')?.addEventListener('click', e => { e.preventDefault(); if (currentView !== 'chat') homeView(); });
  $('#themeBtn')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('eu-theme', next); document.documentElement.dataset.theme = next;
  });
  document.querySelectorAll('[data-info]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); showInfo(a.dataset.info);
  }));
}
function homeView() {
  stopTimers(); removeChannels().catch(()=>{});
  currentView = 'home'; chatId = null; replyTarget = null;
  shell(`<section class="hero-card">
    <div class="hero-art"><span>💬</span><i>✨</i><b>💗</b></div>
    <p class="eyebrow">A LITTLE CHAT, A NEW CONNECTION</p>
    <h1>Someone new is just a hello away.</h1>
    <p class="subhead">Meet a random stranger. Share a smile. Keep it kind.</p>
    <div class="feature-pills"><span>💜 Anonymous</span><span>🌸 Text only</span><span>🫧 Temporary chats</span></div>
    <button class="start-btn" id="startBtn">Start chatting <span>→</span></button>
    <p class="privacy-note">For adults 18+. Never share passwords, phone numbers, addresses or personal contact details.</p>
  </section>`);
  $('#startBtn').addEventListener('click', rulesView);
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
    <p class="muted rules-note">Chats are temporary. Safety reports may be retained for moderation.</p>
    <label class="agree"><input type="checkbox" id="agreeBox"><span>I am 18 or older and agree to the community rules.</span></label>
    <button class="start-btn full" id="confirmStart" disabled>Agree & find a stranger</button>
    <p class="error-text" id="rulesError"></p>
  </section>`);
  $('#backHome').addEventListener('click', homeView);
  $('#agreeBox').addEventListener('change', e => $('#confirmStart').disabled = !e.target.checked);
  $('#confirmStart').addEventListener('click', startMatching);
}
function rule(tag, text) { return `<div class="rule-row"><strong>${tag}</strong><span>${text}</span></div>`; }

async function connect() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new Error('Supabase URL / anon key is missing. Check GitHub Actions secrets.');
  if (!supabase) supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession:true, autoRefreshToken:true, detectSessionInUrl:true }
  });
  const {data:{session}, error:sessionError} = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (session?.user) user = session.user;
  else {
    const {data,error} = await supabase.auth.signInAnonymously();
    if (error) throw error;
    user = data.user;
  }
  const {error} = await supabase.rpc('ensure_eu_profile');
  if (error) throw error;
  const {data:profile, error:profileError} = await supabase.from('profiles').select('is_banned').eq('user_id',user.id).maybeSingle();
  if (profileError) throw profileError;
  if (profile?.is_banned) throw new Error('This account has been restricted for repeated rule violations.');
}
async function startMatching() {
  const btn = $('#confirmStart');
  btn.disabled = true; btn.textContent = 'Connecting…';
  try { await connect(); await matchNext(); }
  catch(e) {
    const error = $('#rulesError');
    if (error) error.textContent = e.message || 'Could not connect. Please try again.';
    btn.disabled = false; btn.textContent = 'Agree & find a stranger';
  }
}
async function matchNext() {
  stopTimers(); await removeChannels();
  currentView = 'matching'; chatId = null; matchingBusy = false;
  shell(`<section class="matching-card">
    <div class="spinner"></div><h2>Finding your person…</h2>
    <p class="muted" id="matchStatus">Waiting for another person who is online.</p>
    <button class="secondary-btn" id="cancelMatch">Cancel</button>
  </section>`);
  $('#cancelMatch').addEventListener('click', cancelMatching);
  const check = async () => {
    if (matchingBusy || currentView !== 'matching') return;
    matchingBusy = true;
    try {
      const {data,error} = await supabase.rpc('find_or_create_chat');
      if (error) throw error;
      if (currentView !== 'matching') return;
      if (data?.status === 'banned') throw new Error('This account is restricted.');
      if (data?.status === 'matched' && data.chat_id) {
        stopTimers(); chatId = data.chat_id;
        await openChat();
      } else if (data?.status === 'waiting') {
        const s = $('#matchStatus'); if (s) s.textContent = 'You are in the queue. We will connect you when another person is online.';
      } else throw new Error(data?.message || 'Unexpected matching response.');
    } catch(e) {
      const s = $('#matchStatus'); if (s) s.textContent = e.message || 'Matching failed. Please try again.';
      stopTimers();
    } finally { matchingBusy = false; }
  };
  await check();
  if (currentView === 'matching') {
    matchTimer = setInterval(check, 2500);
    heartbeatTimer = setInterval(async () => {
      if (currentView !== 'matching') return;
      const {error} = await supabase.rpc('eu_heartbeat');
      if (error) console.warn('Heartbeat:', error.message);
    }, 15000);
  }
}
async function cancelMatching() {
  stopTimers();
  if (supabase && user) await supabase.rpc('cancel_matching');
  homeView();
}
async function openChat() {
  currentView = 'chat'; replyTarget = null; lastMessageAt = null;
  shell(`<section class="chat-shell">
    <div class="chat-head">
      <div class="stranger-avatar">👤</div>
      <div class="chat-person"><strong>EU Stranger</strong><div class="status"><i class="live-dot"></i><span id="connectionStatus">Verifying connection…</span></div></div>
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
      <button class="send-btn" id="sendBtn" type="submit" aria-label="Send message">➤</button>
    </form>
    <div class="composer-bottom"><button id="nextBtn" class="next-btn">⟳ Next stranger</button><button id="leaveBtn" class="leave-btn">Leave chat</button></div>
    <div class="emoji-picker" id="emojiPicker" hidden>${EMOJIS.map(x=>`<button type="button" data-emoji="${x}">${x}</button>`).join('')}</div>
  </section>`);
  $('#nextBtn').addEventListener('click', confirmNext);
  $('#leaveBtn').addEventListener('click', confirmLeave);
  $('#chatMenuBtn').addEventListener('click', showChatMenu);
  $('#composer').addEventListener('submit', sendMessage);
  $('#emojiBtn').addEventListener('click', toggleEmojiPicker);
  document.querySelectorAll('[data-emoji]').forEach(b=>b.addEventListener('click',()=>insertEmoji(b.dataset.emoji)));
  $('#messageInput').addEventListener('input', sendTyping);

  const {data:member,error:memberError} = await supabase.from('chat_members')
    .select('active,chat_id').eq('chat_id',chatId).eq('user_id',user.id).maybeSingle();
  if (memberError || !member?.active) { strangerLeft('This chat is no longer active.'); return; }
  $('#connectionStatus').textContent = 'Connected · Anonymous';
  await loadMessages(true);
  await subscribeChat();
  // Polling is a recovery path if a Realtime event is missed or the phone reconnects.
  messagePollTimer = setInterval(() => loadMessages(false), 3500);
  heartbeatTimer = setInterval(async () => {
    if (currentView !== 'chat' || !chatId) return;
    const {data,error} = await supabase.rpc('eu_heartbeat');
    if (error) console.warn('Heartbeat:', error.message);
    const {data:mine} = await supabase.from('chat_members').select('active').eq('chat_id',chatId).eq('user_id',user.id).maybeSingle();
    if (!mine?.active) strangerLeft();
  }, 15000);
}
async function loadMessages(initial=false) {
  if (!chatId || currentView !== 'chat') return;
  let q = supabase.from('messages')
    .select('id,chat_id,sender_id,body,created_at,delivered_at,seen_at,reply_to')
    .eq('chat_id',chatId).order('created_at',{ascending:true}).limit(200);
  if (!initial && lastMessageAt) q = q.gte('created_at',lastMessageAt);
  const {data,error} = await q;
  if (error) { console.warn('Message sync:',error.message); return; }
  for (const m of data || []) await renderMessage(m);
  if (data?.length) {
    const newest = data[data.length-1].created_at;
    if (!lastMessageAt || newest > lastMessageAt) lastMessageAt = newest;
  }
  if (initial) scrollMessages();
  if (document.visibilityState === 'visible') await markIncomingSeen();
}
async function renderMessage(m) {
  if (currentView !== 'chat' || m.chat_id !== chatId) return;
  const box = $('#messages');
  if (!box || box.querySelector(`[data-message-id="${m.id}"]`)) return;
  box.querySelector('.empty-chat')?.remove();
  let reply = '';
  if (m.reply_to) {
    const {data:r} = await supabase.from('messages').select('body,sender_id')
      .eq('id',m.reply_to).eq('chat_id',chatId).maybeSingle();
    if (r) reply = `<div class="quoted">${r.sender_id===user.id?'You':'Stranger'}: ${esc(r.body)}</div>`;
  }
  const mine = m.sender_id === user.id;
  const {data:reactions} = await supabase.from('message_reactions').select('user_id,emoji').eq('message_id',m.id);
  const el = document.createElement('article');
  el.className = `message-row ${mine?'mine':'theirs'}`;
  el.dataset.messageId = m.id;
  el.innerHTML = `<div class="bubble ${mine?'mine':'theirs'}">
    ${reply}<div class="bubble-body">${esc(m.body)}</div>
    <div class="bubble-meta"><time>${time(m.created_at)}</time>${mine?`<span class="receipt" data-receipt="${m.id}">${receipt(m)}</span>`:''}</div>
    ${renderReactions(reactions||[],m.id)}
    <div class="message-tools"><button type="button" data-reply="${m.id}">↩ Reply</button><button type="button" data-react="${m.id}">☺ React</button><button type="button" data-copy="${m.id}">Copy</button></div>
  </div>`;
  box.append(el);
  el.querySelector('[data-reply]')?.addEventListener('click',()=>setReply(m));
  el.querySelector('[data-react]')?.addEventListener('click',()=>showReactions(m.id));
  el.querySelector('[data-copy]')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(m.body);setNotice('Message copied','success');}catch{setNotice('Copy is not available in this browser.');}});
  el.querySelectorAll('[data-reaction]').forEach(b=>b.addEventListener('click',()=>toggleReaction(m.id,b.dataset.reaction)));
  if (!mine) await supabase.rpc('mark_chat_message_delivered',{p_message_id:m.id});
  scrollMessages();
}
function receipt(m) {
  if (m.seen_at) return '✓✓ Seen';
  if (m.delivered_at) return '✓✓ Delivered';
  return '✓ Sent';
}
function renderReactions(rows,id) {
  const unique = [...new Set(rows.map(r=>r.emoji))];
  if (!unique.length) return '';
  return `<div class="reactions">${unique.map(e=>{
    const count=rows.filter(r=>r.emoji===e).length;
    const mine=rows.some(r=>r.emoji===e&&r.user_id===user.id);
    return `<button type="button" class="reaction ${mine?'selected':''}" data-reaction="${esc(e)}" data-for="${id}">${esc(e)} ${count}</button>`;
  }).join('')}</div>`;
}
async function subscribeChat() {
  await removeChannels();
  const id = chatId;
  messageChannel = supabase.channel(`eu-messages-${id}`)
    .on('postgres_changes',{event:'INSERT',schema:'public',table:'messages',filter:`chat_id=eq.${id}`},async p=>{
      if (chatId !== id) return;
      await renderMessage(p.new);
      if (p.new.sender_id !== user.id && document.visibilityState === 'visible')
        await supabase.rpc('mark_chat_message_seen',{p_message_id:p.new.id});
    })
    .on('postgres_changes',{event:'UPDATE',schema:'public',table:'messages',filter:`chat_id=eq.${id}`},p=>{
      if (chatId !== id) return;
      const r=document.querySelector(`[data-receipt="${p.new.id}"]`);
      if(r) r.textContent=receipt(p.new);
    })
    .on('postgres_changes',{event:'*',schema:'public',table:'message_reactions'},p=>{
      if (chatId !== id) return;
      const mid=p.new?.message_id||p.old?.message_id;
      if(mid && document.querySelector(`[data-message-id="${mid}"]`)) refreshReactions(mid);
    })
    .subscribe(status=>{ if(status==='CHANNEL_ERROR'||status==='TIMED_OUT') console.warn('Message realtime:',status); });
  chatChannel = supabase.channel(`eu-chat-${id}`)
    .on('postgres_changes',{event:'UPDATE',schema:'public',table:'chats',filter:`id=eq.${id}`},p=>{
      if (chatId===id && p.new.status==='ended') strangerLeft();
    })
    .on('broadcast',{event:'typing'},p=>{
      const line=$('#typingLine');
      if(line && p.payload?.user_id!==user.id) {
        line.textContent='Stranger is typing…';
        clearTimeout(typingTimeout); typingTimeout=setTimeout(()=>{if($('#typingLine'))$('#typingLine').textContent='';},1800);
      }
    })
    .subscribe(status=>{ if(status==='CHANNEL_ERROR'||status==='TIMED_OUT') console.warn('Chat realtime:',status); });
}
async function refreshReactions(id) {
  const {data,error}=await supabase.from('message_reactions').select('user_id,emoji').eq('message_id',id);
  if(error)return;
  const bubble=document.querySelector(`[data-message-id="${id}"] .bubble`);
  if(!bubble)return;
  bubble.querySelector('.reactions')?.remove();
  const html=renderReactions(data||[],id);
  if(html) bubble.insertAdjacentHTML('beforeend',html);
  bubble.querySelectorAll('[data-reaction]').forEach(b=>b.addEventListener('click',()=>toggleReaction(id,b.dataset.reaction)));
}
async function showReactions(id) {
  const chosen=prompt(`React with one emoji:\n${EMOJIS.join(' ')}`);
  if(chosen && EMOJIS.includes(chosen)) await toggleReaction(id,chosen);
}
async function toggleReaction(id,emoji) {
  const {error}=await supabase.rpc('toggle_message_reaction',{p_message_id:id,p_emoji:emoji});
  if(error)setNotice(error.message); else await refreshReactions(id);
}
function setReply(m) {
  replyTarget=m;
  const p=$('#replyPreview'); p.hidden=false;
  p.innerHTML=`<span>Replying to ${m.sender_id===user.id?'yourself':'Stranger'}: ${esc(m.body.slice(0,90))}</span><button id="cancelReply" type="button">×</button>`;
  $('#cancelReply').addEventListener('click',clearReply); $('#messageInput').focus();
}
function clearReply(){replyTarget=null;const p=$('#replyPreview');if(p)p.hidden=true;}
function toggleEmojiPicker(){const p=$('#emojiPicker');p.hidden=!p.hidden;}
function insertEmoji(e){const i=$('#messageInput');i.value+=e;i.focus();$('#emojiPicker').hidden=true;}
let typingSentAt = 0;
async function sendTyping() {
  if (!chatChannel || Date.now()-typingSentAt < 900) return;
  typingSentAt=Date.now();
  await chatChannel.send({type:'broadcast',event:'typing',payload:{user_id:user.id}});
}
async function sendMessage(e) {
  e.preventDefault();
  const input=$('#messageInput'), body=input.value.trim();
  if(!body||!chatId||sendingBusy)return;
  sendingBusy=true; input.disabled=true; $('#sendBtn').disabled=true;
  try {
    const {data,error}=await supabase.rpc('send_chat_message',{
      p_chat_id:chatId,p_body:body,p_reply_to:replyTarget?.id||null
    });
    if(error)throw error;
    if(data?.status==='sent') {
      input.value=''; clearReply(); setNotice('','success');
      // RPC insert confirmation is authoritative; fetch row immediately to avoid relying on Realtime.
      await loadMessages(false);
    } else if(data?.status==='warning') {
      setNotice(`${data.reason}. Warning ${data.warning_count} of 5.`);
      if(data.banned)setTimeout(()=>homeView(),1200);
    } else if(data?.status==='banned') setNotice('This account is restricted.');
    else if(data?.status==='invalid') setNotice('Enter a message of 1–1000 characters.');
    else setNotice('Message was not accepted. Please try again.');
  } catch(err) { setNotice(err.message || 'Message could not be sent.'); }
  finally { sendingBusy=false; if($('#messageInput'))$('#messageInput').disabled=false; if($('#sendBtn'))$('#sendBtn').disabled=false; input?.focus(); }
}
async function markIncomingSeen() {
  if(!chatId||!user||currentView!=='chat')return;
  const {data,error}=await supabase.from('messages').select('id')
    .eq('chat_id',chatId).neq('sender_id',user.id).is('seen_at',null).limit(100);
  if(error)return;
  for(const m of data||[]) await supabase.rpc('mark_chat_message_seen',{p_message_id:m.id});
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'&&currentView==='chat') { loadMessages(false); markIncomingSeen(); }
});
function confirmNext() {
  if(confirm('Find a new stranger? Your current chat will end for both people.')) nextStranger();
}
function confirmLeave() {
  if(confirm('Leave this conversation? The chat will end for both people.')) leaveChat(false);
}
async function nextStranger(){await leaveChat(true);}
async function leaveChat(continueMatching=false) {
  if(leavingBusy)re
