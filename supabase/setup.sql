-- J2M Prints Ops: shared database setup for Supabase.
--
-- How to use: create your two users first (Authentication > Users > Add user), then paste this whole
-- file into the SQL Editor and press Run. It is safe to run again later.
--
-- What it does:
--   * five tables (orders, payments, expenses, stock, settings), one row per record
--   * a member list; only people on it can read or change anything
--   * a private storage folder for receipt photos and print previews
--   * live updates, so two people see each other's changes
--   * adds every account that exists right now to the member list
--
-- The app only ever uses the project URL and the publishable key. Those are safe to publish because
-- every rule below is checked by the database itself, for every request.

-- ---------- member list ----------
create schema if not exists private;

create table if not exists public.app_members (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.app_members enable row level security;
-- No policies on purpose: the member list cannot be read or changed from the app, only from this editor.
revoke all on public.app_members from anon, authenticated;

create or replace function private.is_member()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.app_members m where m.user_id = (select auth.uid())); $$;

revoke all on function private.is_member() from public;
grant usage on schema private to authenticated;
grant execute on function private.is_member() to authenticated;

-- Lets the app tell a signed-in person whether they are on the list (it answers about the caller only).
create or replace function public.j2m_is_member()
returns boolean language sql stable set search_path = ''
as $$ select private.is_member(); $$;
revoke all on function public.j2m_is_member() from public, anon;
grant execute on function public.j2m_is_member() to authenticated;

-- ---------- records ----------
create or replace function private.touch()
returns trigger language plpgsql set search_path = ''
as $$ begin new.updated_at := now(); new.updated_by := (select auth.uid()); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['orders', 'payments', 'expenses', 'stock', 'settings'] loop
    execute format('create table if not exists public.%I (
        id         text primary key check (char_length(id) between 1 and 64),
        data       jsonb not null,
        updated_at timestamptz not null default now(),
        updated_by uuid
      )', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "members only" on public.%I', t);
    execute format('create policy "members only" on public.%I for all to authenticated
        using ((select private.is_member())) with check ((select private.is_member()))', t);
    execute format('drop trigger if exists touch on public.%I', t);
    execute format('create trigger touch before insert or update on public.%I
        for each row execute function private.touch()', t);
    -- live updates
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
       and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- receipt photos and print previews ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('j2m-files', 'j2m-files', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "j2m members read files"   on storage.objects;
drop policy if exists "j2m members add files"    on storage.objects;
drop policy if exists "j2m members change files" on storage.objects;
drop policy if exists "j2m members remove files" on storage.objects;
create policy "j2m members read files"   on storage.objects for select to authenticated using (bucket_id = 'j2m-files' and (select private.is_member()));
create policy "j2m members add files"    on storage.objects for insert to authenticated with check (bucket_id = 'j2m-files' and (select private.is_member()));
create policy "j2m members change files" on storage.objects for update to authenticated using (bucket_id = 'j2m-files' and (select private.is_member())) with check (bucket_id = 'j2m-files' and (select private.is_member()));
create policy "j2m members remove files" on storage.objects for delete to authenticated using (bucket_id = 'j2m-files' and (select private.is_member()));

-- ---------- who is allowed in ----------
-- Everyone who has an account at this moment becomes a member. Accounts created later are NOT added
-- automatically: run this file again (or just the next statement) after adding someone new.
insert into public.app_members (user_id) select id from auth.users on conflict do nothing;

-- The result below should list exactly the people you expect.
select u.email as member, m.added_at from public.app_members m join auth.users u on u.id = m.user_id order by u.email;
