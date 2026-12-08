-- TripSplit shared trips: paste this whole script into Supabase SQL Editor and run it.
-- Safe to run again, and safe on a database that already holds trips.
begin;

create table if not exists public.tripsplit_trips (
  code text primary key check (code ~ '^[A-Z]+-[A-Z]+-[0-9]{6}$'),
  data jsonb not null,
  updated_at timestamptz not null default now(),
  version integer not null default 1
);
-- Existing tables get the version column here; every existing trip starts at version 1.
alter table public.tripsplit_trips add column if not exists version integer not null default 1;
alter table public.tripsplit_trips enable row level security;
revoke all on table public.tripsplit_trips from public, anon, authenticated;

-- The return types change, so the old functions are dropped first (inside this transaction).
drop function if exists public.tripsplit_create_trip(text,jsonb);
drop function if exists public.tripsplit_update_trip(text,jsonb);
drop function if exists public.tripsplit_update_trip(text,jsonb,integer);

-- The invite code acts as the access token. Only share it with your crew.
-- Returns the version of the new trip (1).
create function public.tripsplit_create_trip(p_code text, p_data jsonb)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare new_version integer;
begin
  if p_code is null or p_code !~ '^[A-Z]+-[A-Z]+-[0-9]{6}$' or p_data->>'code' is distinct from p_code then
    raise exception 'Invalid trip code or payload';
  end if;
  if octet_length(p_data::text) > 500000 then raise exception 'Trip data is too large'; end if;
  insert into public.tripsplit_trips(code, data) values (p_code, p_data - '_version')
  returning version into new_version;
  return new_version;
end; $$;

-- Returns the trip JSON with the current version added as "_version".
create or replace function public.tripsplit_get_trip(p_code text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare result jsonb;
begin
  if p_code is null or p_code !~ '^[A-Z]+-[A-Z]+-[0-9]{6}$' then raise exception 'Invalid trip code'; end if;
  select data || jsonb_build_object('_version', version) into result
  from public.tripsplit_trips where code = p_code;
  return result;
end; $$;

-- Saves only if the trip is still at p_expected_version, then returns the new version.
-- Raises 'conflict' when someone else saved first.
-- p_expected_version = null skips the check (older pages that do not send it yet).
create function public.tripsplit_update_trip(p_code text, p_data jsonb, p_expected_version integer default null)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare new_version integer;
begin
  if p_code is null or p_code !~ '^[A-Z]+-[A-Z]+-[0-9]{6}$' or p_data->>'code' is distinct from p_code then
    raise exception 'Invalid trip code or payload';
  end if;
  if octet_length(p_data::text) > 500000 then raise exception 'Trip data is too large'; end if;
  update public.tripsplit_trips
     set data = p_data - '_version', updated_at = now(), version = version + 1
   where code = p_code
     and (p_expected_version is null or version = p_expected_version)
  returning version into new_version;
  if not found then
    if p_expected_version is null then raise exception 'Trip code not found'; end if;
    raise exception 'conflict';
  end if;
  return new_version;
end; $$;

revoke all on function public.tripsplit_create_trip(text,jsonb) from public;
revoke all on function public.tripsplit_get_trip(text) from public;
revoke all on function public.tripsplit_update_trip(text,jsonb,integer) from public;
grant execute on function public.tripsplit_create_trip(text,jsonb) to anon, authenticated;
grant execute on function public.tripsplit_get_trip(text) to anon, authenticated;
grant execute on function public.tripsplit_update_trip(text,jsonb,integer) to anon, authenticated;

commit;

-- Make the API pick up the changed functions straight away.
notify pgrst, 'reload schema';
