-- =====================================================================
--  Wanderlist: database setup
--  Paste this whole file into Supabase -> SQL Editor -> New query -> Run.
--  It is safe to run more than once.
-- =====================================================================

-- ---------- Tables ----------------------------------------------------

-- One row per person (Jacques and Este). Created by the app on first sign-in.
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at   timestamptz not null default now()
);

-- Every wish-list item (restaurant, place or activity).
create table if not exists public.places (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  type        text not null default 'restaurant' check (type in ('restaurant','place','activity')),
  address     text,
  price_level smallint check (price_level between 1 and 4),
  wish_note   text,
  done        boolean not null default false,
  me_too      boolean not null default false,
  cover_path  text,
  menu_url    text,
  website_url text,
  maps_url    text,
  google_place_id text,
  tips        text,
  google_rating numeric(2,1),
  google_rating_count integer,
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Each time you go to a place.
create table if not exists public.visits (
  id         uuid primary key default gen_random_uuid(),
  place_id   uuid not null references public.places(id) on delete cascade,
  visit_date date not null default current_date,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

-- Each person's own ratings and notes for a visit (kept separate per person).
create table if not exists public.reviews (
  id             uuid primary key default gen_random_uuid(),
  visit_id       uuid not null references public.visits(id) on delete cascade,
  author_id      uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  food           smallint check (food between 1 and 5),
  atmosphere     smallint check (atmosphere between 1 and 5),
  service        smallint check (service between 1 and 5),
  would_go_again boolean,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (visit_id, author_id)
);

-- Photos: visit photos and saved menu photos.
create table if not exists public.photos (
  id          uuid primary key default gen_random_uuid(),
  place_id    uuid not null references public.places(id) on delete cascade,
  visit_id    uuid references public.visits(id) on delete cascade,
  kind        text not null default 'visit' check (kind in ('visit','menu')),
  path        text not null,
  thumb_path  text not null,
  width       int,
  height      int,
  uploaded_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create index if not exists places_owner_idx  on public.places(owner_id);
create index if not exists visits_place_idx  on public.visits(place_id);
create index if not exists reviews_visit_idx on public.reviews(visit_id);
create index if not exists photos_place_idx  on public.photos(place_id);

-- ---------- Helper functions -----------------------------------------

-- True when the signed-in person has a profile (i.e. is one of the two of you).
create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

-- How many people have joined (the app allows at most two).
create or replace function public.member_count()
returns integer language sql stable security definer set search_path = public as $$
  select count(*)::int from public.profiles;
$$;

-- Tiny function the "keep awake" job calls every few days.
create or replace function public.keepalive()
returns text language sql stable as $$
  select 'awake'::text;
$$;

revoke all on function public.is_member()    from public, anon;
revoke all on function public.member_count() from public, anon;
grant execute on function public.is_member()    to authenticated;
grant execute on function public.member_count() to authenticated;
grant execute on function public.keepalive()    to anon, authenticated;

-- ---------- "Last edited by" tracking --------------------------------

-- Any change to a place records who made it.
create or replace function public.touch_place()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;

drop trigger if exists places_touch on public.places;
create trigger places_touch before update on public.places
  for each row execute function public.touch_place();

-- Adding or changing visits, reviews or photos also counts as editing the place.
create or replace function public.touch_parent_place()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j   jsonb;
  pid uuid;
begin
  if tg_op = 'DELETE' then j := to_jsonb(old); else j := to_jsonb(new); end if;
  if tg_table_name = 'reviews' then
    select v.place_id into pid from public.visits v where v.id = (j->>'visit_id')::uuid;
  else
    pid := (j->>'place_id')::uuid;
  end if;
  if pid is not null and auth.uid() is not null then
    update public.places set updated_at = now(), updated_by = auth.uid() where id = pid;
  end if;
  return null;
end $$;

drop trigger if exists visits_touch on public.visits;
create trigger visits_touch after insert or update or delete on public.visits
  for each row execute function public.touch_parent_place();

drop trigger if exists reviews_touch on public.reviews;
create trigger reviews_touch after insert or update or delete on public.reviews
  for each row execute function public.touch_parent_place();

drop trigger if exists photos_touch on public.photos;
create trigger photos_touch after insert or update or delete on public.photos
  for each row execute function public.touch_parent_place();

create or replace function public.touch_review()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists reviews_updated_at on public.reviews;
create trigger reviews_updated_at before update on public.reviews
  for each row execute function public.touch_review();

-- ---------- Privacy (Row Level Security) -----------------------------
-- Only the two of you, signed in, can see or change anything.

alter table public.profiles enable row level security;
alter table public.places   enable row level security;
alter table public.visits   enable row level security;
alter table public.reviews  enable row level security;
alter table public.photos   enable row level security;

revoke all on public.profiles, public.places, public.visits, public.reviews, public.photos from anon;
grant select, insert, update, delete on public.profiles, public.places, public.visits, public.reviews, public.photos to authenticated;

-- Profiles
drop policy if exists "profiles: read"   on public.profiles;
drop policy if exists "profiles: create" on public.profiles;
drop policy if exists "profiles: rename" on public.profiles;
create policy "profiles: read" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_member());
create policy "profiles: create" on public.profiles for insert to authenticated
  with check (id = auth.uid() and public.member_count() < 2);
create policy "profiles: rename" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Places, visits and photos: both of you can do everything.
drop policy if exists "places: members" on public.places;
create policy "places: members" on public.places for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists "visits: members" on public.visits;
create policy "visits: members" on public.visits for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists "photos: members" on public.photos;
create policy "photos: members" on public.photos for all to authenticated
  using (public.is_member()) with check (public.is_member());

-- Reviews: both of you can read all reviews, but only change your own.
drop policy if exists "reviews: read"   on public.reviews;
drop policy if exists "reviews: write"  on public.reviews;
drop policy if exists "reviews: edit"   on public.reviews;
drop policy if exists "reviews: delete" on public.reviews;
create policy "reviews: read" on public.reviews for select to authenticated
  using (public.is_member());
create policy "reviews: write" on public.reviews for insert to authenticated
  with check (public.is_member() and author_id = auth.uid());
create policy "reviews: edit" on public.reviews for update to authenticated
  using (author_id = auth.uid()) with check (author_id = auth.uid());
create policy "reviews: delete" on public.reviews for delete to authenticated
  using (author_id = auth.uid());

-- ---------- Photo storage --------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false;

drop policy if exists "wanderlist photos: read"   on storage.objects;
drop policy if exists "wanderlist photos: upload" on storage.objects;
drop policy if exists "wanderlist photos: update" on storage.objects;
drop policy if exists "wanderlist photos: delete" on storage.objects;
create policy "wanderlist photos: read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_member());
create policy "wanderlist photos: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.is_member());
create policy "wanderlist photos: update" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and public.is_member());
create policy "wanderlist photos: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_member());

-- Done. You should see "Success. No rows returned".
