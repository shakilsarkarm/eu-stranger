-- EU Stranger database setup
-- Run the whole file in Supabase Dashboard -> SQL Editor.
-- Then enable Anonymous Sign-Ins in Authentication -> Sign In / Providers.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  warning_count integer not null default 0 check (warning_count >= 0),
  is_banned boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create table if not exists public.waiting_queue (
  user_id uuid primary key references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now()
);

create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'active' check (status in ('active','ended')),
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

create table if not exists public.chat_members (
  chat_id uuid not null references public.chats(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  active boolean not null default true,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  primary key (chat_id, user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

create table if not exists public.moderation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  chat_id uuid references public.chats(id) on delete set null,
  reason text not null,
  warning_number integer not null,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reported_user_id uuid not null references auth.users(id) on delete cascade,
  chat_id uuid references public.chats(id) on delete set null,
  reason text not null,
  created_at timestamptz not null default now()
);

create index if not exists messages_chat_created_idx on public.messages(chat_id, created_at);
create index if not exists queue_joined_idx on public.waiting_queue(joined_at);
create index if not exists members_user_active_idx on public.chat_members(user_id, active);

alter table public.profiles enable row level security;
alter table public.waiting_queue enable row level security;
alter table public.chats enable row level security;
alter table public.chat_members enable row level security;
alter table public.messages enable row level security;
alter table public.moderation_events enable row level security;
alter table public.reports enable row level security;

-- Users can only read their own moderation status.
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles for select to authenticated using (auth.uid() = user_id);

-- Chat members can read their chat and its messages.
drop policy if exists "read own memberships" on public.chat_members;
create policy "read own memberships" on public.chat_members for select to authenticated using (auth.uid() = user_id);

drop policy if exists "read chats I belong to" on public.chats;
create policy "read chats I belong to" on public.chats for select to authenticated
using (exists (select 1 from public.chat_members m where m.chat_id = id and m.user_id = auth.uid()));

drop policy if exists "read messages in my chats" on public.messages;
create policy "read messages in my chats" on public.messages for select to authenticated
using (exists (select 1 from public.chat_members m where m.chat_id = chat_id and m.user_id = auth.uid()));

-- No direct client inserts/updates/deletes are granted. All sensitive operations use RPCs.
revoke all on public.profiles, public.waiting_queue, public.chats, public.chat_members,
  public.messages, public.moderation_events, public.reports from anon, authenticated;
grant select on public.profiles, public.chats, public.chat_members, public.messages to authenticated;

create or replace function public.ensure_eu_profile()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  insert into public.profiles(user_id) values (auth.uid()) on conflict (user_id) do nothing;
  update public.profiles set last_seen = now() where user_id = auth.uid();
end;
$$;

create or replace function public.find_or_create_chat()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  partner uuid;
  new_chat uuid;
begin
  if me is null then raise exception 'Authentication required'; end if;
  perform pg_advisory_xact_lock(hashtext('eu-stranger-matchmaking'));
  insert into public.profiles(user_id) values (me) on conflict (user_id) do nothing;
  update public.profiles set last_seen = now() where user_id = me;

  if (select is_banned from public.profiles where user_id = me) then
    return jsonb_build_object('status','banned');
  end if;

  select c.id into new_chat
  from public.chat_members mine
  join public.chats c on c.id = mine.chat_id and c.status = 'active'
  where mine.user_id = me and mine.active = true
  limit 1;
  if new_chat is not null then
    delete from public.waiting_queue where user_id = me;
    return jsonb_build_object('status','matched','chat_id',new_chat);
  end if;

  insert into public.waiting_queue(user_id) values (me)
  on conflict (user_id) do update set joined_at = now();

  select q.user_id into partner
  from public.waiting_queue q
  join public.profiles p on p.user_id = q.user_id and p.is_banned = false
  where q.user_id <> me
    and q.joined_at > now() - interval '3 minutes'
    and not exists (
      select 1 from public.chat_members m
      join public.chats c on c.id = m.chat_id
      where m.user_id = q.user_id and m.active = true and c.status = 'active'
    )
  order by q.joined_at
  limit 1
  for update of q skip locked;

  if partner is null then
    return jsonb_build_object('status','waiting');
  end if;

  delete from public.waiting_queue where user_id in (me, partner);
  insert into public.chats(status) values ('active') returning id into new_chat;
  insert into public.chat_members(chat_id,user_id) values (new_chat,me),(new_chat,partner);
  return jsonb_build_object('status','matched','chat_id',new_chat);
end;
$$;


create or replace function public.cancel_matching()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Authentication required'; end if;
  delete from public.waiting_queue where user_id=me;
  return jsonb_build_object('status','cancelled');
end;
$$;

create or replace function public.send_chat_message(p_chat_id uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  clean_body text := trim(coalesce(p_body,''));
  reason text;
  new_warning integer;
  banned_now boolean;
begin
  if me is null then raise exception 'Authentication required'; end if;
  insert into public.profiles(user_id) values (me) on conflict (user_id) do nothing;
  if (select is_banned from public.profiles where user_id = me) then
    return jsonb_build_object('status','banned','warning_count',5);
  end if;
  if not exists (
    select 1 from public.chat_members m join public.chats c on c.id=m.chat_id
    where m.chat_id=p_chat_id and m.user_id=me and m.active=true and c.status='active'
  ) then raise exception 'You are not an active member of this chat'; end if;

  if clean_body = '' or char_length(clean_body) > 1000 then
    return jsonb_build_object('status','invalid');
  end if;

  if clean_body ~* '(https?://|www\.|t\\.me/|wa\\.me/|instagram\\.com|facebook\\.com|fb\\.com|snapchat\\.com|discord\\.gg)' then
    reason := 'Links and social media addresses are not allowed';
  elsif clean_body ~* '(^|[^0-9])[+]?[0-9][0-9 ()-]{6,}[0-9]([^0-9]|$)' then
    reason := 'Phone numbers are not allowed';
  elsif clean_body ~* '(^|[^[:alnum:]_])(fuck|fucking|motherfucker|bitch|bastard|asshole|slut|whore|মাদারচোদ|চোদা|খানকি|হারামজাদা)([^[:alnum:]_]|$)' then
    reason := 'Abusive or harassing language is not allowed';
  end if;

  if reason is not null then
    update public.profiles set warning_count=warning_count+1 where user_id=me
      returning warning_count into new_warning;
    banned_now := new_warning >= 5;
    if banned_now then update public.profiles set is_banned=true where user_id=me; end if;
    insert into public.moderation_events(user_id,chat_id,reason,warning_number)
      values (me,p_chat_id,reason,new_warning);
    if banned_now then
      update public.chat_members set active=false,left_at=now()
      where chat_id=p_chat_id and user_id=me;
      update public.chats set status='ended',ended_at=now() where id=p_chat_id;
      delete from public.waiting_queue where user_id=me;
    end if;
    return jsonb_build_object('status','warning','reason',reason,
      'warning_count',new_warning,'banned',banned_now);
  end if;

  insert into public.messages(chat_id,sender_id,body) values (p_chat_id,me,clean_body);
  return jsonb_build_object('status','sent');
end;
$$;

create or replace function public.leave_chat(p_chat_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Authentication required'; end if;
  update public.chat_members set active=false,left_at=now()
    where chat_id=p_chat_id and user_id=me;
  -- A chat ends as soon as either participant leaves; no lingering one-sided chat.
  update public.chats set status='ended',ended_at=now() where id=p_chat_id and status='active';
  delete from public.messages where chat_id=p_chat_id;
  delete from public.waiting_queue where user_id=me;
  return jsonb_build_object('status','left');
end;
$$;

create or replace function public.report_chat_user(p_chat_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare me uuid := auth.uid(); target uuid;
begin
  if me is null then raise exception 'Authentication required'; end if;
  select user_id into target from public.chat_members
    where chat_id=p_chat_id and user_id<>me limit 1;
  if target is null then raise exception 'No other chat member found'; end if;
  insert into public.reports(reporter_id,reported_user_id,chat_id,reason)
    values(me,target,p_chat_id,left(coalesce(p_reason,'Inappropriate behaviour'),300));
  return jsonb_build_object('status','reported');
end;
$$;

grant execute on function public.ensure_eu_profile() to authenticated;
grant execute on function public.find_or_create_chat() to authenticated;
grant execute on function public.cancel_matching() to authenticated;
grant execute on function public.send_chat_message(uuid,text) to authenticated;
grant execute on function public.leave_chat(uuid) to authenticated;
grant execute on function public.report_chat_user(uuid,text) to authenticated;

-- Realtime subscriptions used by the chat screen.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='chats') then
    alter publication supabase_realtime add table public.chats;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='chat_members') then
    alter publication supabase_realtime add table public.chat_members;
  end if;
end $$;
