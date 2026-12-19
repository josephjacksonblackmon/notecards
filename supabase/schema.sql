-- Notecards cloud sync schema. Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.
-- Safe to re-run.
--
-- One table holds every class, folder, set and card. Each row belongs to one user, and
-- row-level security makes sure a signed-in user can only read and write their own rows.

create table if not exists public.records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  kind text not null check (kind in ('classes', 'folders', 'sets', 'cards')),
  data jsonb not null,
  updated_at bigint not null,          -- client edit time (ms); newest edit wins
  deleted boolean not null default false,
  server_updated_at timestamptz not null default clock_timestamp(),  -- pull cursor
  primary key (user_id, id)
);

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
