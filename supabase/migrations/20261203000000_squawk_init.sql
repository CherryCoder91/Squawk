-- Squawk schema. Supabase only stores identity, room metadata and access grants.
-- Messages and files never touch the database; they travel peer-to-peer over WebRTC.

create extension if not exists pgcrypto with schema extensions;

-- Rooms -----------------------------------------------------------------------------------------

create table public.rooms (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(btrim(name)) between 1 and 60),
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  is_private    boolean not null default false,
  password_hash text,          -- bcrypt; never readable by clients (see column grants below)
  kdf_salt      text,          -- public salt for deriving the end-to-end key from the password
  max_peers     int not null default 8 check (max_peers between 2 and 8),
  created_at    timestamptz not null default now(),
  check (is_private = (password_hash is not null))
);

alter table public.rooms enable row level security;

-- Everyone signed in can discover rooms (but not what happens inside them).
create policy "rooms are discoverable" on public.rooms
  for select to authenticated using (true);

create policy "owners delete their rooms" on public.rooms
  for delete to authenticated using (owner_id = (select auth.uid()));

-- Column-level privileges keep password_hash private. Inserts go through create_room().
revoke all on public.rooms from anon, authenticated;
grant select (id, name, owner_id, is_private, kdf_salt, max_peers, created_at) on public.rooms to authenticated;
grant delete on public.rooms to authenticated;

-- Membership: who may use a room's realtime channel ---------------------------------------------

create table public.room_members (
  room_id    uuid not null references public.rooms (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (room_id, user_id)
);

alter table public.room_members enable row level security;

create policy "see own memberships" on public.room_members
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.room_members from anon, authenticated;
grant select on public.room_members to authenticated;

-- RPCs ------------------------------------------------------------------------------------------

create or replace function public.create_room(p_name text, p_password text, p_max_peers int default 8)
returns setof public.rooms
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room public.rooms;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if p_password is not null and char_length(p_password) < 4 then
    raise exception 'password too short';
  end if;

  insert into public.rooms (name, owner_id, is_private, password_hash, kdf_salt, max_peers)
  values (
    btrim(p_name),
    auth.uid(),
    p_password is not null,
    case when p_password is not null then crypt(p_password, gen_salt('bf')) end,
    case when p_password is not null then encode(gen_random_bytes(16), 'base64') end,
    least(greatest(coalesce(p_max_peers, 8), 2), 8)
  )
  returning * into v_room;

  insert into public.room_members (room_id, user_id) values (v_room.id, auth.uid());

  -- Never hand the hash back to the client.
  v_room.password_hash := null;
  return next v_room;
end;
$$;

create or replace function public.join_room(p_room_id uuid, p_password text default null)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select password_hash into v_hash from public.rooms where id = p_room_id;
  if not found then
    raise exception 'room not found';
  end if;

  if v_hash is not null and not exists (
    select 1 from public.room_members where room_id = p_room_id and user_id = auth.uid()
  ) then
    if p_password is null or crypt(p_password, v_hash) <> v_hash then
      raise exception 'invalid password';
    end if;
  end if;

  insert into public.room_members (room_id, user_id)
  values (p_room_id, auth.uid())
  on conflict do nothing;
  return true;
end;
$$;

revoke execute on function public.create_room(text, text, int) from public, anon;
revoke execute on function public.join_room(uuid, text) from public, anon;
grant execute on function public.create_room(text, text, int) to authenticated;
grant execute on function public.join_room(uuid, text) to authenticated;

-- Realtime authorisation (private channels) ------------------------------------------------------
-- Topics: 'lobby' (presence + room-list change pings) and 'room:<uuid>' (presence + WebRTC signaling).

create or replace function public.is_room_member(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.room_members m
    where m.user_id = auth.uid()
      and p_topic like 'room:%'
      and m.room_id::text = split_part(p_topic, ':', 2)
  );
$$;

revoke execute on function public.is_room_member(text) from public, anon;
grant execute on function public.is_room_member(text) to authenticated;

create policy "squawk realtime read" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and (realtime.topic() = 'lobby' or public.is_room_member(realtime.topic()))
  );

create policy "squawk realtime write" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and (realtime.topic() = 'lobby' or public.is_room_member(realtime.topic()))
  );
