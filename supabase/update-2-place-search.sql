-- =====================================================================
--  Wanderlist update 2: place search (website, Google Maps link,
--  Google rating and "what to look out for" from Google reviews)
--  Paste into Supabase -> SQL Editor -> New query -> Run.
--  Safe to run more than once. Your existing places are not changed.
-- =====================================================================

alter table public.places add column if not exists website_url     text;
alter table public.places add column if not exists maps_url        text;
alter table public.places add column if not exists google_place_id text;
alter table public.places add column if not exists tips                text;
alter table public.places add column if not exists google_rating       numeric(2,1);
alter table public.places add column if not exists google_rating_count integer;

-- Done. You should see "Success. No rows returned".
