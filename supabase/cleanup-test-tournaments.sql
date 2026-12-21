-- One-time cleanup: keep ONLY these two tournaments and delete every other tournament
-- with all of its teams, players, matches, balls, referee assignments and activity-log entries.
--
--   KEEP  18511f1d-6727-4b09-8baf-88f3f35c647e  BPHT Tournament
--   KEEP  df7b0a3b-8872-4e9a-b2a5-8ccdff64e8de  Firday Turf (Group Matches)
--
-- At the time of writing this deletes: Friday Turf, IPL-Shubham Narke, Bhushan-IPL-2026.
-- Run once in Supabase -> SQL Editor. Everything runs as one transaction: if any step fails, nothing is deleted.
-- THIS CANNOT BE UNDONE. Take a backup first if you may need the data later (Database -> Backups).
do $$
declare
  keep uuid[] := array['18511f1d-6727-4b09-8baf-88f3f35c647e', 'df7b0a3b-8872-4e9a-b2a5-8ccdff64e8de']::uuid[];
  del_t uuid[];
  del_m uuid[];
  del_team uuid[];
  n bigint;
begin
  -- safety: both tournaments to keep must exist, otherwise stop
  if (select count(*) from public.tournaments where id = any(keep)) <> 2 then
    raise exception 'Stopped: one of the tournaments to keep was not found. Nothing was deleted.';
  end if;

  select coalesce(array_agg(id), '{}') into del_t from public.tournaments where not (id = any(keep));
  if cardinality(del_t) = 0 then raise notice 'Nothing to delete.'; return; end if;
  select coalesce(array_agg(id), '{}') into del_m from public.matches where tournament_id = any(del_t);
  select coalesce(array_agg(id), '{}') into del_team from public.teams where tournament_id = any(del_t);

  raise notice 'Deleting tournaments: %', (select string_agg(name, ', ') from public.tournaments where id = any(del_t));

  -- skip the per-row triggers while deleting (score recalculation and activity logging of each deleted row)
  alter table public.balls disable trigger balls_auto_result;
  alter table public.balls disable trigger audit_row;
  alter table public.match_referees disable trigger audit_row;
  alter table public.matches disable trigger audit_row;
  alter table public.players disable trigger audit_row;
  alter table public.teams disable trigger audit_row;
  alter table public.tournaments disable trigger audit_row;

  delete from public.balls where match_id = any(del_m);                 get diagnostics n = row_count; raise notice 'balls: %', n;
  delete from public.match_referees where match_id = any(del_m);        get diagnostics n = row_count; raise notice 'referee assignments: %', n;
  delete from public.matches where id = any(del_m);                     get diagnostics n = row_count; raise notice 'matches: %', n;
  delete from public.players where team_id = any(del_team);             get diagnostics n = row_count; raise notice 'players: %', n;
  delete from public.teams where id = any(del_team);                    get diagnostics n = row_count; raise notice 'teams: %', n;
  delete from public.tournaments where id = any(del_t);                 get diagnostics n = row_count; raise notice 'tournaments: %', n;

  -- activity log entries of the deleted tournaments / matches
  delete from public.audit_log where tournament_id = any(del_t) or match_id = any(del_m);
  get diagnostics n = row_count; raise notice 'activity log entries: %', n;

  alter table public.balls enable trigger balls_auto_result;
  alter table public.balls enable trigger audit_row;
  alter table public.match_referees enable trigger audit_row;
  alter table public.matches enable trigger audit_row;
  alter table public.players enable trigger audit_row;
  alter table public.teams enable trigger audit_row;
  alter table public.tournaments enable trigger audit_row;

  raise notice 'Done. Kept: BPHT Tournament, Firday Turf (Group Matches).';
end $$;

-- Optional: to clear the WHOLE activity log (also the entries of the two tournaments you keep),
-- remove the two dashes at the start of the next line and run it on its own:
-- truncate table public.audit_log;
