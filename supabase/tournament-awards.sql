-- Tournament awards chosen by an admin (Top batter, Top bowler, All-rounder on the Stats page).
-- Run once in the Supabase SQL Editor. Safe to run again. Changes no existing data.
-- Empty = the app shows the leaderboard leader, as before.
alter table public.tournaments add column if not exists award_batter uuid references public.players(id) on delete set null;
alter table public.tournaments add column if not exists award_bowler uuid references public.players(id) on delete set null;
alter table public.tournaments add column if not exists award_all_rounder uuid references public.players(id) on delete set null;

-- make the new columns visible to the API straight away
notify pgrst, 'reload schema';
