-- Notecards cloud sync schema. Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.
-- Safe to re-run.
--
-- One table holds every class, folder, set and card. Each row belongs to one user, and
-- row-level security makes sure a signed-in user can only read and write their own rows.

create table if not exists public.records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  kind text not null,                  -- allowed values: see records_kind_check below
  data jsonb not null,
  updated_at bigint not null,          -- client edit time (ms); newest edit wins
  deleted boolean not null default false,
  server_updated_at timestamptz not null default clock_timestamp(),  -- pull cursor
  primary key (user_id, id)
);

-- Kinds of rows the app syncs (reviews = spaced-repetition progress, one per card).
alter table public.records drop constraint if exists records_kind_check;
alter table public.records add constraint records_kind_check
  check (kind in ('classes', 'folders', 'sets', 'cards', 'reviews'));

create index if not exists records_user_changes on public.records (user_id, server_updated_at);

-- Let signed-in users reach the table through the API (newer Supabase projects don't grant this
-- automatically). Row-level security below still limits each user to their own rows. No DELETE:
-- the app soft-deletes, and rows are removed only when the user's account is deleted.
grant select, insert, update on public.records to authenticated;

alter table public.records enable row level security;

drop policy if exists "Users manage their own records" on public.records;
create policy "Users manage their own records" on public.records
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Stamps the server time on every write, and ignores an update that is older than the stored copy
-- (so a device that was offline for a while can't overwrite newer edits from another device).
create or replace function public.records_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists records_before_write on public.records;
create trigger records_before_write
  before insert or update on public.records
  for each row execute function public.records_before_write();

-- ---------------------------------------------------------------------------
-- Usernames: one unique username per account, usable instead of email to sign in.
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  updated_at timestamptz not null default now()
);

grant select, insert, update on public.profiles to authenticated;
alter table public.profiles enable row level security;

drop policy if exists "Users manage their own profile" on public.profiles;
create policy "Users manage their own profile" on public.profiles
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Sign-up passes the chosen username as user metadata; this saves it when the account is created.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uname text := lower(nullif(trim(new.raw_user_meta_data ->> 'username'), ''));
begin
  if uname is not null then
    insert into public.profiles (user_id, username) values (new.id, uname);
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Lets the sign-up form say "that username is taken" before submitting.
create or replace function public.username_available(p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.profiles where username = lower(trim(p_username)));
$$;

-- Failed username sign-ins, to slow down password guessing (not reachable through the API).
create table if not exists public.login_attempts (
  username text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists login_attempts_recent on public.login_attempts (username, attempted_at);
alter table public.login_attempts enable row level security;

-- Username sign-in: returns the account's email only if the password is right, so emails can't be
-- looked up from usernames. The app then signs in normally with that email. 10 failures per
-- username per 15 minutes, then it refuses for a while.
create or replace function public.email_for_login(p_username text, p_password text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  uname text := lower(trim(p_username));
  v_email text;
  v_hash text;
begin
  delete from public.login_attempts where attempted_at < now() - interval '1 day';
  if (select count(*) from public.login_attempts
      where username = uname and attempted_at > now() - interval '15 minutes') >= 10 then
    raise exception 'Too many sign-in attempts. Try again in 15 minutes.';
  end if;
  select u.email, u.encrypted_password into v_email, v_hash
  from public.profiles p join auth.users u on u.id = p.user_id
  where p.username = uname;
  if v_hash is not null and v_hash = extensions.crypt(p_password, v_hash) then
    return v_email;
  end if;
  insert into public.login_attempts (username) values (uname);
  return null;
end;
$$;

revoke execute on function public.username_available(text) from public;
revoke execute on function public.email_for_login(text, text) from public;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.username_available(text) to anon, authenticated;
grant execute on function public.email_for_login(text, text) to anon, authenticated;

-- ---------- Public sets ----------
-- A set is public when its data has "public": true (toggled in the app). Other people never read
-- the records table directly: these read-only functions return just public sets, their cards and
-- the owner's username (never an email), so they work for signed-out visitors too.

-- People whose username contains the search text and who have at least one public set.
create or replace function public.search_users(p_query text)
returns table (username text, public_sets bigint)
language sql stable security definer set search_path = public
as $$
  with q as (select lower(trim(coalesce(p_query, ''))) as t)
  select p.username, count(s.id)
  from q, public.profiles p
  join public.records s on s.user_id = p.user_id and s.kind = 'sets' and not s.deleted
                       and s.data->'public' = 'true'::jsonb
  where length(q.t) >= 2 and position(q.t in p.username) > 0
  group by p.username, q.t
  order by starts_with(p.username, q.t) desc, length(p.username), p.username
  limit 25;
$$;

-- One person's public sets, with card counts.
create or replace function public.public_sets(p_username text)
returns table (id text, name text, cards bigint, updated_at bigint)
language sql stable security definer set search_path = public
as $$
  select s.id, s.data->>'name',
         (select count(*) from public.records c
           where c.user_id = s.user_id and c.kind = 'cards' and not c.deleted and c.data->>'setId' = s.id),
         s.updated_at
  from public.profiles p
  join public.records s on s.user_id = p.user_id and s.kind = 'sets' and not s.deleted
                       and s.data->'public' = 'true'::jsonb
  where p.username = lower(trim(p_username))
  order by lower(s.data->>'name');
$$;

-- One public set and its cards (null if it doesn't exist or isn't public).
create or replace function public.public_set(p_username text, p_set_id text)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.data->>'name', 'username', p.username, 'updatedAt', s.updated_at,
    'cards', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'front', c.data->>'front', 'back', c.data->>'back')
                       order by (c.data->>'order')::numeric nulls last, c.id)
      from public.records c
      where c.user_id = s.user_id and c.kind = 'cards' and not c.deleted and c.data->>'setId' = s.id
    ), '[]'::jsonb))
  from public.profiles p
  join public.records s on s.user_id = p.user_id and s.kind = 'sets' and not s.deleted
                       and s.data->'public' = 'true'::jsonb and s.id = p_set_id
  where p.username = lower(trim(p_username));
$$;

revoke execute on function public.search_users(text), public.public_sets(text), public.public_set(text, text) from public;
grant execute on function public.search_users(text), public.public_sets(text), public.public_set(text, text) to anon, authenticated;
