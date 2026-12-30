-- ElabAssist Cricket: automation + rules. Run in Supabase SQL Editor. Safe to rerun (rerun after every update of this file).
-- 1) Matches go LIVE only when an admin or the match's referee starts them (toss). Past the scheduled time and
--    not started yet, the app shows them as DELAYED. (The old automatic start is switched off below.)
-- 2) When the 2nd innings ends the scorer sees the result and can still undo; the result is saved only when
--    an admin or the match referee confirms it (finish_match). Deleting a ball that "un-ends" a match reopens it.
-- 3) Ties: the match is marked "Match tied"; the admin or the match's referee chooses
--      * shared points  -> tie_resolution = 'shared'     (1 point each)
--      * super over     -> tie_resolution = 'super_over' (innings 3 and 4: 1 over, 2 wickets each;
--                          the team that batted second bats first). Winner gets 2 points, loser 0.
--    Super-over runs are NOT counted in net run rate or player stats (standard rule).
-- 4) start_match(): admins or the match's assigned referees can set toss / batting first and go live.
-- 5) Every ball is validated by the database (cricket rules below); over/ball numbers are set server-side.
-- 6) Correct stats: bowler runs exclude byes/leg-byes, boundaries off no-balls count, NRR uses real all-out.
-- 7) Optional free-text umpire on each match.
-- 8) Retired out is recorded between deliveries (extra_type 'retired'): it never counts as a ball.
-- 9) Tournaments: every team and match belongs to a tournament. Existing data goes into the first one,
--    'BPHT Tournament'. Team names are unique per tournament. Stats views carry tournament_id.
-- 10) Repeated super overs: if a super over is tied, choose another super over (up to 4) or share points.
--     Super over k uses innings 2k+1 and 2k+2; the side that batted second in the previous one bats first.

begin;

-- ---------- schema additions ----------
alter table public.matches add column if not exists umpire text;
alter table public.matches add column if not exists tie_resolution text;
alter table public.matches drop constraint if exists matches_tie_resolution_check;
alter table public.matches add constraint matches_tie_resolution_check check (tie_resolution in ('shared','super_over'));
-- innings 3+ are super overs: super over k = innings 2k+1 and 2k+2 (up to 4 super overs)
alter table public.balls drop constraint if exists balls_innings_check;
alter table public.balls add constraint balls_innings_check check (innings between 1 and 10);
alter table public.matches add column if not exists super_overs smallint not null default 0;
update public.matches set super_overs = 1 where tie_resolution = 'super_over' and super_overs = 0;
-- 'retired' = a batter retiring between deliveries: not a ball, no runs (stored with wicket_type retired_out)
alter table public.balls drop constraint if exists balls_extra_type_check;
alter table public.balls add constraint balls_extra_type_check check (extra_type in ('none','wide','noball','bye','legbye','retired'));

-- match awards: empty = worked out automatically from the balls; an admin can pick someone instead
alter table public.matches add column if not exists player_of_match uuid references public.players(id) on delete set null;
alter table public.matches add column if not exists best_batter uuid references public.players(id) on delete set null;
alter table public.matches add column if not exists best_bowler uuid references public.players(id) on delete set null;

-- ---------- tournaments ----------
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  season text,
  status text not null default 'active' check (status in ('upcoming','active','completed')),
  created_at timestamptz not null default now()
);
alter table public.tournaments enable row level security;
grant select on public.tournaments to anon, authenticated;
grant insert, update, delete on public.tournaments to authenticated;
drop policy if exists tournaments_read_all on public.tournaments;
create policy tournaments_read_all on public.tournaments for select using (true);
drop policy if exists tournaments_admin_write on public.tournaments;
create policy tournaments_admin_write on public.tournaments for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- optional logo per tournament (image URL)
alter table public.tournaments add column if not exists logo_url text;

-- what viewers see: is_public = listed for everyone; is_featured = opens first for viewers (only one)
alter table public.tournaments add column if not exists is_public boolean not null default true;
alter table public.tournaments add column if not exists is_featured boolean not null default false;
create unique index if not exists tournaments_one_featured on public.tournaments (is_featured) where is_featured;
alter table public.tournaments drop constraint if exists tournaments_featured_public;
alter table public.tournaments add constraint tournaments_featured_public check (not is_featured or is_public);
-- (who can read hidden tournaments: see "hidden tournaments" below)

-- first tournament holds everything that already exists (only created when there are none yet)
insert into public.tournaments (name, season)
select 'BPHT Tournament', '2025-26' where not exists (select 1 from public.tournaments);

-- BPHT keeps the eLabAssist logo that used to be the app logo
update public.tournaments set logo_url = 'https://hebbkx1anhila5yf.public.blob.vercel-storage.com/image-EfOzwOrClBmNJ08Gtp8GHdarIOcNIy.png'
  where name = 'BPHT Tournament' and logo_url is null;

alter table public.teams add column if not exists tournament_id uuid references public.tournaments(id) on delete restrict;
alter table public.matches add column if not exists tournament_id uuid references public.tournaments(id) on delete restrict;
update public.teams set tournament_id = (select id from public.tournaments order by created_at limit 1) where tournament_id is null;
update public.matches m set tournament_id = coalesce((select t.tournament_id from public.teams t where t.id = m.team_a),
                                                    (select id from public.tournaments order by created_at limit 1))
  where tournament_id is null;
alter table public.teams alter column tournament_id set not null;
alter table public.matches alter column tournament_id set not null;
-- team names / short names are unique inside a tournament (the same team can exist in two tournaments)
alter table public.teams drop constraint if exists teams_name_key;
alter table public.teams drop constraint if exists teams_short_name_key;
create unique index if not exists teams_tournament_name_uq on public.teams(tournament_id, name);
create unique index if not exists teams_tournament_short_uq on public.teams(tournament_id, short_name);
create index if not exists matches_tournament_idx on public.matches(tournament_id, scheduled_at);

-- ---------- groups inside a tournament (e.g. Group A / Group B; top 2 of each go to the semi-finals) ----------
-- The tournament lists its groups; each team is in at most ONE group (a single column, so never in two).
alter table public.tournaments add column if not exists group_names text[] not null default '{}';
-- the tournament map (schedule tree + knockouts) is shown only for tournaments where the admin switches it on
alter table public.tournaments add column if not exists show_bracket boolean not null default false;
-- knockout format: auto = semi-finals with 2 groups or 4+ teams, otherwise the top 2 go straight to the final
alter table public.tournaments add column if not exists knockout text not null default 'auto';
alter table public.tournaments drop constraint if exists tournaments_knockout_check;
alter table public.tournaments add constraint tournaments_knockout_check check (knockout in ('auto','semis','final'));
-- tournament awards on the Stats page: empty = the leaderboard leader; an admin can pick someone instead
alter table public.tournaments add column if not exists award_batter uuid references public.players(id) on delete set null;
alter table public.tournaments add column if not exists award_bowler uuid references public.players(id) on delete set null;
alter table public.tournaments add column if not exists award_all_rounder uuid references public.players(id) on delete set null;
alter table public.teams add column if not exists group_name text;
-- "Q" (qualified for the knockouts) is shown only when an admin marks the team
alter table public.teams add column if not exists qualified boolean not null default false;
create or replace function public.teams_check_group()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.group_name is not null and not exists (
       select 1 from public.tournaments t where t.id = new.tournament_id and new.group_name = any(t.group_names)) then
    raise exception 'Group "%" does not exist in this tournament.', new.group_name;
  end if;
  return new;
end $$;
drop trigger if exists teams_check_group on public.teams;
create trigger teams_check_group before insert or update of group_name, tournament_id on public.teams
for each row execute function public.teams_check_group();
revoke all on function public.teams_check_group() from public, anon, authenticated;

-- ---------- hidden tournaments: hide their teams, players, matches and balls too ----------
-- Visible = the tournament is public, or the caller is an admin, or a referee assigned to one of its matches.
create or replace function public.tournament_visible(p_tournament_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.tournaments t where t.id = p_tournament_id and t.is_public)
          or public.is_admin()
          or exists (select 1 from public.match_referees r join public.matches m on m.id = r.match_id
                     where m.tournament_id = p_tournament_id and r.referee_id = (select auth.uid())) $$;
revoke all on function public.tournament_visible(uuid) from public;
grant execute on function public.tournament_visible(uuid) to anon, authenticated;

drop policy if exists tournaments_read_all on public.tournaments;
create policy tournaments_read_all on public.tournaments for select
  using (public.tournament_visible(id));
drop policy if exists teams_read_all on public.teams;
create policy teams_read_all on public.teams for select using (public.tournament_visible(tournament_id));
drop policy if exists matches_read_all on public.matches;
create policy matches_read_all on public.matches for select using (public.tournament_visible(tournament_id));
drop policy if exists players_read_all on public.players;
create policy players_read_all on public.players for select
  using (public.tournament_visible((select t.tournament_id from public.teams t where t.id = team_id)));
drop policy if exists balls_read_all on public.balls;
create policy balls_read_all on public.balls for select
  using (public.tournament_visible((select m.tournament_id from public.matches m where m.id = match_id)));
drop policy if exists referees_read_all on public.match_referees;
create policy referees_read_all on public.match_referees for select
  using (public.tournament_visible((select m.tournament_id from public.matches m where m.id = match_id)));

-- both teams of a match must be from the match's tournament
create or replace function public.matches_check_tournament()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (select tournament_id from public.teams where id = new.team_a) is distinct from new.tournament_id
     or (select tournament_id from public.teams where id = new.team_b) is distinct from new.tournament_id then
    raise exception 'Both teams must belong to this match''s tournament.';
  end if;
  return new;
end $$;
drop trigger if exists matches_check_tournament on public.matches;
create trigger matches_check_tournament before insert or update of team_a, team_b, tournament_id on public.matches
for each row execute function public.matches_check_tournament();

-- ---------- helpers ----------
-- Team batting in an innings. 1 = batting_first, 2 = other side. Super overs alternate who goes first:
-- SO1 (3,4) other then batting_first, SO2 (5,6) batting_first then other, SO3 (7,8) other then batting_first ...
create or replace function public.batting_team(p_match_id uuid, p_innings smallint)
returns uuid language sql stable security definer set search_path = ''
as $$ select case when p_innings = 1 or (p_innings > 2 and (p_innings - 3) % 4 in (1, 2)) then m.batting_first
                  else case when m.batting_first = m.team_a then m.team_b else m.team_a end end
      from public.matches m where m.id = p_match_id $$;

-- Legal-ball quota and all-out wicket count for an innings (super over: 6 balls, 2 wickets).
create or replace function public.innings_limits(p_match_id uuid, p_innings smallint, out quota int, out all_out int)
language sql stable security definer set search_path = ''
as $$
  select case when p_innings > 2 then 6 else m.overs * 6 end,
         case when p_innings > 2 then 2
              else greatest((select count(*) from public.players p where p.team_id = public.batting_team(p_match_id, p_innings)) - 1, 1)::int end
  from public.matches m where m.id = p_match_id
$$;

-- ---------- validate every delivery ----------
create or replace function public.balls_validate()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  m public.matches%rowtype;
  bat uuid; fld uuid;
  legal_now int; wkts_now int; runs_now int; quota int; all_out int;
  rp int; lp int; wp int; quota_p int; all_out_p int;
  is_legal boolean := new.extra_type not in ('wide','noball','retired');
  prev_bowler uuid;
  bowler_max int; bowler_used int;
  dead_ball_extras int;
begin
  select * into m from public.matches where id = new.match_id;
  if m.status <> 'live' then raise exception 'Match is not live. Start the match first.'; end if;
  if m.batting_first is null then raise exception 'Set the toss and batting-first team before scoring.'; end if;
  if new.innings > 2 and (m.tie_resolution is distinct from 'super_over' or new.innings > 2 + 2 * m.super_overs) then
    raise exception 'There is no such super over for this match.';
  end if;

  bat := public.batting_team(new.match_id, new.innings);
  fld := case when bat = m.team_a then m.team_b else m.team_a end;

  -- innings order: earlier innings must be finished, later ones not started
  if exists (select 1 from public.balls where match_id = new.match_id and innings > new.innings) then
    raise exception 'A later innings has started; this innings can no longer be changed.';
  end if;
  if new.innings > 1 then
    select coalesce(sum(runs_off_bat + extra_runs),0), count(*) filter (where extra_type not in ('wide','noball','retired')), count(*) filter (where wicket_type is not null)
      into rp, lp, wp from public.balls where match_id = new.match_id and innings = new.innings - 1;
    select l.quota, l.all_out into quota_p, all_out_p from public.innings_limits(new.match_id, (new.innings - 1)::smallint) l;
    if not (lp >= quota_p or wp >= all_out_p) then
      raise exception 'The previous innings is not finished yet.';
    end if;
  end if;

  -- this innings still open?
  select count(*) filter (where extra_type not in ('wide','noball','retired')), count(*) filter (where wicket_type is not null), coalesce(sum(runs_off_bat + extra_runs),0)
    into legal_now, wkts_now, runs_now from public.balls where match_id = new.match_id and innings = new.innings;
  select l.quota, l.all_out into quota, all_out from public.innings_limits(new.match_id, new.innings) l;
  if legal_now >= quota then raise exception 'All overs have been bowled in this innings.'; end if;
  if wkts_now >= all_out then raise exception 'The batting side is all out.'; end if;
  if new.innings % 2 = 0 and runs_now > rp then raise exception 'Target already reached.'; end if;

  -- right players on the right side
  if new.striker_id = new.non_striker_id then raise exception 'Striker and non-striker must be different.'; end if;
  if (select team_id from public.players where id = new.striker_id) is distinct from bat
     or (select team_id from public.players where id = new.non_striker_id) is distinct from bat then
    raise exception 'Both batters must belong to the batting team.';
  end if;
  if (select team_id from public.players where id = new.bowler_id) is distinct from fld then
    raise exception 'The bowler must belong to the fielding team.';
  end if;
  if exists (select 1 from public.balls where match_id = new.match_id and innings = new.innings
             and player_out_id in (new.striker_id, new.non_striker_id)) then
    raise exception 'A batter who is already out cannot bat again.';
  end if;

  -- bowler limits (super over: one over)
  -- (kept in a variable: a CASE ... THEN inside an IF condition confuses the PL/pgSQL parser)
  bowler_max := case when new.innings > 2 then 6 else m.max_overs_per_bowler * 6 end;
  select count(*) into bowler_used from public.balls where match_id = new.match_id and innings = new.innings
    and bowler_id = new.bowler_id and extra_type not in ('wide','noball','retired');
  if is_legal and bowler_used >= bowler_max then
    raise exception 'This bowler has already bowled the maximum overs.';
  end if;
  if legal_now > 0 and legal_now % 6 = 0 and new.extra_type <> 'retired' then
    select bowler_id into prev_bowler from public.balls where match_id = new.match_id and innings = new.innings
      and extra_type not in ('wide','noball','retired') order by id desc limit 1;
    if prev_bowler = new.bowler_id then raise exception 'A bowler cannot bowl two overs in a row.'; end if;
  end if;

  -- runs make sense for the delivery type
  if new.extra_type = 'none' and new.extra_runs <> 0 then raise exception 'A normal ball has no extra runs.'; end if;
  if new.extra_type = 'wide' and (new.runs_off_bat <> 0 or new.extra_runs < 1) then raise exception 'A wide gives at least 1 extra and no runs off the bat.'; end if;
  if new.extra_type = 'noball' and new.extra_runs < 1 then raise exception 'A no-ball gives at least 1 extra.'; end if;
  if new.extra_type in ('bye','legbye') and (new.runs_off_bat <> 0 or new.extra_runs < 1) then raise exception 'Byes / leg-byes need at least 1 run and none off the bat.'; end if;
  if new.runs_off_bat > 7 or new.extra_runs > 8 then raise exception 'Too many runs for one ball.'; end if;
  if new.extra_type = 'retired' and (new.wicket_type is distinct from 'retired_out' or new.runs_off_bat <> 0 or new.extra_runs <> 0 or new.fielder_id is not null) then
    raise exception 'A retirement records only the retired batter: no runs, no fielder.';
  end if;
  if new.wicket_type = 'retired_out' and new.extra_type <> 'retired' then
    raise exception 'Retired out is not a delivery. Record it as a retirement (it does not count as a ball).';
  end if;

  -- wickets
  if new.wicket_type is not null then
    if new.player_out_id not in (new.striker_id, new.non_striker_id) then raise exception 'The dismissed player must be one of the two batters.'; end if;
    if new.wicket_type in ('bowled','caught','lbw','stumped','hit_wicket') and new.player_out_id <> new.striker_id then
      raise exception 'Only the striker can be out %.', replace(new.wicket_type, '_', ' ');
    end if;
    if new.extra_type = 'noball' and new.wicket_type not in ('run_out','obstructing_field') then
      raise exception 'Off a no-ball a batter can only be run out (or obstructing the field).';
    end if;
    if new.extra_type = 'wide' and new.wicket_type not in ('stumped','run_out','hit_wicket','obstructing_field') then
      raise exception 'Off a wide a batter can only be stumped, run out, hit wicket or obstructing the field.';
    end if;
    if new.wicket_type in ('caught','stumped') and new.fielder_id is null then
      raise exception '% needs the fielder (catch credit / keeper).', initcap(new.wicket_type);
    end if;
    -- bowled / caught / lbw / stumped / hit wicket: the ball is dead, no runs (a wide keeps its 1 penalty)
    dead_ball_extras := case when new.extra_type = 'wide' then 1 else 0 end;
    if new.wicket_type in ('bowled','caught','lbw','stumped','hit_wicket')
       and (new.runs_off_bat <> 0 or new.extra_runs <> dead_ball_extras) then
      raise exception 'No runs can be scored when the batter is %: the ball is dead.', replace(new.wicket_type, '_', ' ');
    end if;
    if new.extra_type in ('bye','legbye') and new.wicket_type not in ('run_out','obstructing_field') then
      raise exception 'Off byes / leg-byes a batter can only be run out (or obstructing the field).';
    end if;
    -- a boundary ends the ball, so nobody can be run out on it
    if new.wicket_type in ('run_out','obstructing_field')
       and (new.runs_off_bat in (4, 6) or (new.extra_type = 'wide' and new.extra_runs > 4) or (new.extra_type in ('bye','legbye') and new.extra_runs > 3)) then
      raise exception 'A run out cannot happen on a boundary. Record only the runs completed.';
    end if;
  end if;
  -- the most runs one delivery can give
  if new.runs_off_bat > 6 then raise exception 'At most 6 runs off the bat.'; end if;
  if new.extra_type = 'wide' and new.extra_runs > 5 then raise exception 'A wide gives at most 5 runs (1 + 4).'; end if;
  if new.extra_type in ('bye','legbye') and new.extra_runs > 5 then raise exception 'Byes / leg-byes: at most 5 runs.'; end if;
  if new.fielder_id is not null and (select team_id from public.players where id = new.fielder_id) is distinct from fld then
    raise exception 'The fielder must belong to the fielding team.';
  end if;

  -- numbering is always derived from legal balls already bowled
  new.over_no := legal_now / 6;
  new.ball_no := legal_now % 6 + 1;
  return new;
end $$;

drop trigger if exists balls_validate on public.balls;
create trigger balls_validate before insert on public.balls
for each row execute function public.balls_validate();

-- After a correction (deleted ball), renumber the rest of that innings so overs stay right.
create or replace function public.renumber_innings(p_match_id uuid, p_innings smallint)
returns void language sql security definer set search_path = ''
as $$
  with seq as (
    select id,
           coalesce(sum(case when extra_type in ('wide','noball','retired') then 0 else 1 end)
             over (order by id rows between unbounded preceding and 1 preceding), 0) as legal_before
    from public.balls where match_id = p_match_id and innings = p_innings
  )
  update public.balls b set over_no = s.legal_before / 6, ball_no = s.legal_before % 6 + 1
  from seq s where b.id = s.id and (b.over_no, b.ball_no) is distinct from (s.legal_before / 6, s.legal_before % 6 + 1)
$$;

-- ---------- match result ----------
-- Works out the result from the balls. Does NOT change anything.
-- main_tied: 2nd innings finished level. done: the deciding innings (main or super over) is finished.
create or replace function public.match_outcome(p_match_id uuid,
  out done boolean, out main_tied boolean, out winner uuid, out note text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  m public.matches%rowtype;
  chasing uuid;
  r1 int; r2 int; w2 int; l2 int; n2 int; all_out int;
  r3 int; w3 int; r4 int; w4 int; l4 int; n4 int;
  ia smallint; ib smallint; so_label text;
  main_done boolean;
begin
  done := false; main_tied := false; winner := null; note := null;
  select * into m from public.matches where id = p_match_id;
  if not found or m.batting_first is null then return; end if;
  chasing := case when m.batting_first = m.team_a then m.team_b else m.team_a end;

  select coalesce(sum(runs_off_bat + extra_runs), 0) into r1 from public.balls where match_id = p_match_id and innings = 1;
  select coalesce(sum(runs_off_bat + extra_runs), 0), count(*) filter (where wicket_type is not null),
         count(*) filter (where extra_type not in ('wide','noball','retired')), count(*)
    into r2, w2, l2, n2 from public.balls where match_id = p_match_id and innings = 2;
  select l.all_out into all_out from public.innings_limits(p_match_id, 2::smallint) l;
  main_done := n2 > 0 and (r2 > r1 or l2 >= m.overs * 6 or w2 >= all_out);
  main_tied := main_done and r1 = r2;

  if main_tied and m.tie_resolution = 'super_over' and m.super_overs > 0 then
    -- only the latest super over decides; earlier ones were tied
    ia := (2 * m.super_overs + 1)::smallint; ib := (2 * m.super_overs + 2)::smallint;
    so_label := case when m.super_overs = 1 then 'the super over' else 'super over ' || m.super_overs end;
    select coalesce(sum(runs_off_bat + extra_runs), 0), count(*) filter (where wicket_type is not null)
      into r3, w3 from public.balls where match_id = p_match_id and innings = ia;
    select coalesce(sum(runs_off_bat + extra_runs), 0), count(*) filter (where wicket_type is not null),
           count(*) filter (where extra_type not in ('wide','noball','retired')), count(*)
      into r4, w4, l4, n4 from public.balls where match_id = p_match_id and innings = ib;
    done := n4 > 0 and (r4 > r3 or l4 >= 6 or w4 >= 2);
    if done then
      if r4 > r3 then winner := public.batting_team(p_match_id, ib); note := (select name from public.teams where id = winner) || ' won ' || so_label || ' (' || r4 || '/' || w4 || ' vs ' || r3 || '/' || w3 || ')';
      elsif r3 > r4 then winner := public.batting_team(p_match_id, ia); note := (select name from public.teams where id = winner) || ' won ' || so_label || ' (' || r3 || '/' || w3 || ' vs ' || r4 || '/' || w4 || ')';
      else note := initcap(so_label) || ' tied (' || r3 || ' each) — another super over or share points';
      end if;
    end if;
    return;
  end if;

  done := main_done;
  if done then
    if r2 > r1 then
      winner := chasing;
      note := (select name from public.teams where id = chasing) || ' won by ' || (all_out - w2) || case when all_out - w2 = 1 then ' wicket' else ' wickets' end;
    elsif r1 > r2 then
      winner := m.batting_first;
      note := (select name from public.teams where id = m.batting_first) || ' won by ' || (r1 - r2) || case when r1 - r2 = 1 then ' run' else ' runs' end;
    else
      note := 'Match tied — share points or play a super over';
    end if;
  end if;
end $$;

-- Runs after every ball insert/delete. It never completes a match (a person confirms that with
-- finish_match), it only undoes a result that a correction has made wrong.
create or replace function public.refresh_match_result(p_match_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare m public.matches%rowtype; o record;
begin
  select * into m from public.matches where id = p_match_id;
  if not found then return; end if;
  select * into o from public.match_outcome(p_match_id);
  -- a correction broke the tie: forget the tie decision
  -- (also clears the "Super over N in progress" note, which is no longer true)
  if m.tie_resolution is not null and not o.main_tied then
    update public.matches set tie_resolution = null, super_overs = 0,
      result_note = case when m.status = 'live' then null else m.result_note end
      where id = p_match_id;
  end if;
  -- a completed match whose deciding ball was deleted goes back to live
  if m.status = 'completed' and not o.done and exists (select 1 from public.balls where match_id = p_match_id) then
    update public.matches set status = 'live', winner_team_id = null, result_note = null where id = p_match_id;
  end if;
end $$;

-- Confirm the result (admin or this match's referee). p_force = end now even if unfinished (no result).
create or replace function public.finish_match(p_match_id uuid, p_force boolean default false)
returns text language plpgsql security definer set search_path = ''
as $$
declare m public.matches%rowtype; o record;
begin
  select * into m from public.matches where id = p_match_id;
  if not found then raise exception 'Match not found'; end if;
  if not (public.is_admin() or exists (select 1 from public.match_referees where match_id = p_match_id and referee_id = (select auth.uid()))) then
    raise exception 'Only an admin or this match''s referee can submit the result';
  end if;
  if m.status <> 'live' then raise exception 'Only a live match can be finished'; end if;
  select * into o from public.match_outcome(p_match_id);
  if o.done then
    update public.matches set status = 'completed', winner_team_id = o.winner, result_note = o.note where id = p_match_id;
    return o.note;
  elsif p_force then
    update public.matches set status = 'completed', winner_team_id = null, result_note = 'Match ended early — no result (1 point each)' where id = p_match_id;
    return 'Match ended early — no result';
  else
    raise exception 'The match is not finished yet. Keep scoring, or use "End match now".';
  end if;
end $$;
create or replace function public.balls_after_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then perform public.renumber_innings(old.match_id, old.innings); end if;
  perform public.refresh_match_result(coalesce(new.match_id, old.match_id));
  return null;
end $$;

drop trigger if exists balls_auto_result on public.balls;
create trigger balls_auto_result after insert or delete on public.balls
for each row execute function public.balls_after_change();

-- ---------- settle a tie (admin, or a referee assigned to this match) ----------
-- shared: save the tie, 1 point each. super_over: keep the match live and open innings 3 and 4.
create or replace function public.resolve_tie(p_match_id uuid, p_choice text)
returns void language plpgsql security definer set search_path = ''
as $$
declare m public.matches%rowtype; o record;
begin
  select * into m from public.matches where id = p_match_id;
  if not found then raise exception 'Match not found'; end if;
  if not (public.is_admin() or exists (select 1 from public.match_referees where match_id = p_match_id and referee_id = (select auth.uid()))) then
    raise exception 'Only an admin or this match''s referee can settle the tie';
  end if;
  select * into o from public.match_outcome(p_match_id);
  if not o.main_tied then raise exception 'The scores are not level'; end if;
  -- a decision is due when the main innings are level (no super over yet) or the latest super over is tied
  if m.tie_resolution = 'super_over' and not (o.done and o.winner is null) then
    raise exception 'Finish the current super over first';
  end if;
  if m.tie_resolution = 'shared' then raise exception 'This tie has already been settled'; end if;
  if p_choice = 'shared' then
    update public.matches set status = 'completed', winner_team_id = null,
      tie_resolution = coalesce(m.tie_resolution, 'shared'),
      result_note = case when m.super_overs > 0
        then 'Tied after ' || m.super_overs || case when m.super_overs = 1 then ' super over' else ' super overs' end || ' — points shared (1 each)'
        else 'Match tied — points shared (1 each)' end
      where id = p_match_id;
  elsif p_choice = 'super_over' then
    if m.super_overs >= 4 then raise exception 'Maximum of 4 super overs reached — share the points'; end if;
    update public.matches set tie_resolution = 'super_over', super_overs = m.super_overs + 1, status = 'live', winner_team_id = null,
      result_note = 'Super over ' || (m.super_overs + 1) || ' in progress' where id = p_match_id;
  else
    raise exception 'Choice must be shared or super_over';
  end if;
end $$;
-- ---------- start / toss for admin or assigned referee ----------
create or replace function public.start_match(p_match_id uuid, p_toss_winner uuid, p_batting_first uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare m public.matches%rowtype;
begin
  select * into m from public.matches where id = p_match_id;
  if not found then raise exception 'Match not found'; end if;
  if not (public.is_admin() or exists (select 1 from public.match_referees where match_id = p_match_id and referee_id = (select auth.uid()))) then
    raise exception 'Only an admin or this match''s referee can start it';
  end if;
  if m.status = 'completed' then raise exception 'Match is already completed'; end if;
  if p_batting_first is null or p_batting_first not in (m.team_a, m.team_b) then raise exception 'Batting-first team must be one of the two teams'; end if;
  if p_toss_winner is not null and p_toss_winner not in (m.team_a, m.team_b) then raise exception 'Toss winner must be one of the two teams'; end if;
  update public.matches set toss_winner = p_toss_winner, batting_first = p_batting_first, status = 'live' where id = p_match_id;
end $$;

-- Toss and batting order can be corrected only until the first ball (a later change would credit runs to the wrong side).
create or replace function public.matches_lock_toss()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (new.batting_first is distinct from old.batting_first or new.toss_winner is distinct from old.toss_winner)
     and exists (select 1 from public.balls where match_id = new.id) then
    raise exception 'The toss cannot be changed after the first ball. Delete all balls first if it really was wrong.';
  end if;
  return new;
end $$;
drop trigger if exists matches_lock_toss on public.matches;
create trigger matches_lock_toss before update of batting_first, toss_winner on public.matches
for each row execute function public.matches_lock_toss();
revoke all on function public.matches_lock_toss() from public, anon, authenticated;

-- ---------- no automatic start any more ----------
-- A match goes live only when someone starts it (start_match: toss + batting first). Kept as a no-op so an
-- old scheduled job calling it does nothing.
create or replace function public.auto_start_matches()
returns void language plpgsql security definer set search_path = ''
as $$ begin end $$;
-- matches that were switched to live automatically but never started (no toss, no ball) are upcoming again,
-- so the app shows them as delayed until someone starts them
update public.matches m set status = 'upcoming'
  where m.status = 'live' and m.batting_first is null
    and not exists (select 1 from public.balls b where b.match_id = m.id);

-- ---------- one-time fix: retirements saved earlier as a normal ball ----------
do $fix$
declare r record;
begin
  for r in
    update public.balls set extra_type = 'retired', runs_off_bat = 0, extra_runs = 0, fielder_id = null
    where wicket_type = 'retired_out' and extra_type <> 'retired'
    returning match_id, innings
  loop
    perform public.renumber_innings(r.match_id, r.innings);
  end loop;
end $fix$;

-- ---------- one-time fix: live matches still showing a super-over note after the tie was undone ----------
update public.matches set result_note = null
  where status = 'live' and tie_resolution is null and result_note like 'Super over%in progress';

-- ---------- stats views (same columns as before; super over excluded) ----------
create or replace view public.innings_totals with (security_invoker=true) as
select m.id match_id, b.innings,
       case when b.innings = 1 or (b.innings > 2 and (b.innings - 3) % 4 in (1, 2)) then m.batting_first else case when m.batting_first=m.team_a then m.team_b else m.team_a end end batting_team,
       coalesce(sum(b.runs_off_bat+b.extra_runs),0)::bigint runs,
       count(*) filter(where b.extra_type not in ('wide','noball','retired'))::integer legal_balls,
       count(*) filter(where b.wicket_type is not null)::integer wickets,
       m.tournament_id
from public.matches m left join public.balls b on b.match_id=m.id
group by m.id,b.innings,m.batting_first,m.team_a,m.team_b,m.tournament_id;

create or replace view public.points_table with (security_invoker=true) as
with squad as (select team_id, greatest(count(*) - 1, 1) all_out from public.players group by team_id),
innings as (
  -- main innings only; an all-out side is charged its full quota of overs (standard NRR rule)
  select i.*, m.overs, case when i.wickets >= coalesce(s.all_out, 10) then m.overs * 6 else i.legal_balls end charged_balls
  from public.innings_totals i join public.matches m on m.id = i.match_id left join squad s on s.team_id = i.batting_team
  where i.innings in (1, 2)
),
team_matches as (
 select t.id team_id,t.name,t.short_name,m.id match_id,m.status,
   case when m.team_a=t.id then m.team_b else m.team_a end opponent,
   case when m.winner_team_id=t.id then 1 else 0 end won,
   case when m.status='completed' and m.winner_team_id is null then 1 else 0 end tied,
   coalesce(sum(i.runs) filter(where i.batting_team=t.id),0) scored,
   coalesce(sum(i.runs) filter(where i.batting_team<>t.id),0) conceded,
   coalesce(sum(i.charged_balls) filter(where i.batting_team=t.id),0) faced,
   coalesce(sum(i.charged_balls) filter(where i.batting_team<>t.id),0) bowled
 from public.teams t join public.matches m on t.id in(m.team_a,m.team_b)
 left join innings i on i.match_id=m.id
 where m.status='completed' group by t.id,t.name,t.short_name,m.id,m.status,m.team_a,m.team_b,m.winner_team_id
), aggregates as (
 select t.id team_id,t.name,t.short_name,
 count(tm.match_id)::integer played,coalesce(sum(tm.won),0)::integer won,
 (count(tm.match_id)-coalesce(sum(tm.won),0)-coalesce(sum(tm.tied),0))::integer lost,
 coalesce(sum(tm.tied),0)::integer tied,(coalesce(sum(tm.won),0)*2+coalesce(sum(tm.tied),0))::integer points,
 case when coalesce(sum(tm.faced),0)=0 or coalesce(sum(tm.bowled),0)=0 then 0::numeric else
 round((sum(tm.scored)/sum(tm.faced)::numeric*6)-(sum(tm.conceded)/sum(tm.bowled)::numeric*6),3) end net_run_rate,
 t.tournament_id
 from public.teams t left join team_matches tm on tm.team_id=t.id group by t.id,t.name,t.short_name,t.tournament_id
)
select * from aggregates;

create or replace view public.batting_stats with (security_invoker=true) as
select p.id player_id,p.name player_name,t.id team_id,t.name team_name,
 coalesce(sum(b.runs_off_bat),0)::integer runs,
 count(b.id) filter(where b.extra_type not in ('wide','retired'))::integer balls_faced,
 case when count(b.id) filter(where b.extra_type not in ('wide','retired'))=0 then 0 else round(sum(b.runs_off_bat)*100.0/count(b.id) filter(where b.extra_type not in ('wide','retired')),2) end strike_rate,
 count(b.id) filter(where b.runs_off_bat=4 and b.extra_type in ('none','noball'))::integer fours,
 count(b.id) filter(where b.runs_off_bat=6 and b.extra_type in ('none','noball'))::integer sixes,
 coalesce((select max(s.score) from (select sum(b2.runs_off_bat) score from public.balls b2 where b2.striker_id=p.id and b2.innings <= 2 group by b2.match_id,b2.innings) s),0)::integer highest_score,
 t.tournament_id
from public.players p join public.teams t on t.id=p.team_id left join public.balls b on b.striker_id=p.id and b.innings <= 2
group by p.id,p.name,t.id,t.name,t.tournament_id;

create or replace view public.bowling_stats with (security_invoker=true) as
select p.id player_id,p.name player_name,t.id team_id,t.name team_name,
 count(b.id) filter(where b.wicket_type is not null and b.wicket_type not in('run_out','retired_out','obstructing_field'))::integer wickets,
 count(b.id) filter(where b.extra_type not in('wide','noball','retired'))::integer legal_balls,
 -- byes and leg-byes are not charged to the bowler
 coalesce(sum(b.runs_off_bat + case when b.extra_type in ('bye','legbye') then 0 else b.extra_runs end),0)::integer runs_conceded,
 case when count(b.id) filter(where b.extra_type not in('wide','noball','retired'))=0 then 0 else
   round(sum(b.runs_off_bat + case when b.extra_type in ('bye','legbye') then 0 else b.extra_runs end)*6.0/count(b.id) filter(where b.extra_type not in('wide','noball','retired')),2) end economy,
 t.tournament_id
from public.players p join public.teams t on t.id=p.team_id left join public.balls b on b.bowler_id=p.id and b.innings <= 2
group by p.id,p.name,t.id,t.name,t.tournament_id;

create or replace view public.all_rounder_stats with (security_invoker=true) as
select bs.player_id,bs.player_name,bs.team_id,bs.team_name,bs.runs,coalesce(ws.wickets,0) wickets,
 coalesce(c.catches,0) catches,(bs.runs+25*coalesce(ws.wickets,0)+10*coalesce(c.catches,0))::integer impact_score,
 bs.tournament_id
from public.batting_stats bs left join public.bowling_stats ws using(player_id)
left join lateral(select count(*)::integer catches from public.balls b where b.fielder_id=bs.player_id and b.wicket_type='caught' and b.innings <= 2) c on true;

grant select on public.innings_totals,public.points_table,public.batting_stats,public.bowling_stats,public.all_rounder_stats to anon,authenticated;

-- ---------- activity log (admins only): who created, changed or deleted what, and when ----------
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid,                -- null = the system (scheduled auto-start, server tasks)
  actor_name text,
  actor_email text,
  action text not null check (action in ('create','update','delete')),
  entity text not null,         -- tournament | team | player | match | referee | ball | user
  record_id text,
  tournament_id uuid,           -- no foreign keys: the log keeps entries of deleted things
  match_id uuid,
  summary text not null,
  changes jsonb                 -- update: {field: [old, new]}; delete: the removed row
);
create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_match_idx on public.audit_log (match_id, at desc);
create index if not exists audit_log_tournament_idx on public.audit_log (tournament_id, at desc);
alter table public.audit_log enable row level security;
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
drop policy if exists audit_log_admin_read on public.audit_log;
create policy audit_log_admin_read on public.audit_log for select to authenticated using (public.is_admin());

create or replace function public.audit_team_name(p_id text)
returns text language sql stable security definer set search_path = ''
-- empty stays empty (shown as —); only a real id that no longer exists is "a deleted team"
as $$ select case when p_id is null then null else coalesce((select name from public.teams where id::text = p_id), 'a deleted team') end $$;
create or replace function public.audit_player_name(p_id text)
returns text language sql stable security definer set search_path = ''
as $$ select coalesce((select name from public.players where id::text = p_id), '—') $$;

create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb; o jsonb;
  act text := case tg_op when 'INSERT' then 'create' when 'UPDATE' then 'update' else 'delete' end;
  ent text; rec text; v_tour uuid; v_match uuid; s text; ch jsonb; what text; diff text;
  uid uuid := (select auth.uid());
  runs int; lbl text;
begin
  r := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  o := case when tg_op = 'INSERT' then null else to_jsonb(old) end;

  -- updates: only real changes, shown as {field: [old, new]}
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(k, jsonb_build_array(o -> k, r -> k)) into ch
      from jsonb_object_keys(r) k where (o -> k) is distinct from (r -> k) and k not in ('created_at');
    if ch is null then return null; end if;
  elsif tg_op = 'DELETE' then
    ch := o;
  end if;

  if tg_table_name = 'tournaments' then
    ent := 'tournament'; v_tour := (r ->> 'id')::uuid; what := 'tournament "' || (r ->> 'name') || '"';
  elsif tg_table_name = 'teams' then
    ent := 'team'; v_tour := (r ->> 'tournament_id')::uuid; what := 'team "' || (r ->> 'name') || '"';
  elsif tg_table_name = 'players' then
    ent := 'player';
    select t.tournament_id into v_tour from public.teams t where t.id = (r ->> 'team_id')::uuid;
    if tg_op = 'DELETE' and v_tour is null then return null; end if;  -- deleted with its team
    what := 'player "' || (r ->> 'name') || '" (' || public.audit_team_name(r ->> 'team_id') || ')';
  elsif tg_table_name = 'matches' then
    ent := 'match'; v_match := (r ->> 'id')::uuid; v_tour := (r ->> 'tournament_id')::uuid;
    what := 'match ' || public.audit_team_name(r ->> 'team_a') || ' vs ' || public.audit_team_name(r ->> 'team_b')
            || ' (' || to_char(((r ->> 'scheduled_at')::timestamptz) at time zone 'Asia/Kolkata', 'DD Mon HH12:MI AM') || ')';
  elsif tg_table_name = 'match_referees' then
    ent := 'referee'; v_match := (r ->> 'match_id')::uuid;
    select m.tournament_id into v_tour from public.matches m where m.id = v_match;
    -- removed together with a deleted match: the match entry already says so
    if tg_op = 'DELETE' and v_tour is null then return null; end if;
    what := 'referee ' || coalesce((select name from public.profiles where id = (r ->> 'referee_id')::uuid), '—');
  elsif tg_table_name = 'balls' then
    ent := 'ball'; v_match := (r ->> 'match_id')::uuid;
    if tg_op = 'UPDATE' then return null; end if;           -- only renumbering after a correction
    select m.tournament_id into v_tour from public.matches m where m.id = v_match;
    if tg_op = 'DELETE' and v_tour is null then return null; end if;  -- deleted with its match
    runs := (r ->> 'runs_off_bat')::int + (r ->> 'extra_runs')::int;
    lbl := case when r ->> 'extra_type' = 'retired' then 'retired out'
                else runs || case r ->> 'extra_type' when 'wide' then ' wd' when 'noball' then ' nb' when 'bye' then ' b' when 'legbye' then ' lb' else '' end
                     || case when r ->> 'wicket_type' is not null then ' + WICKET (' || replace(r ->> 'wicket_type', '_', ' ') || ', ' || public.audit_player_name(r ->> 'player_out_id') || ')' else '' end end;
    what := 'ball ' || case when (r ->> 'innings')::int > 2 then 'SO ' else '' end
            || ((r ->> 'over_no')::int) || '.' || (r ->> 'ball_no') || ' (innings ' || (r ->> 'innings') || '): ' || lbl
            || ' — ' || public.audit_player_name(r ->> 'striker_id') || ' facing ' || public.audit_player_name(r ->> 'bowler_id');
  elsif tg_table_name = 'profiles' then
    ent := 'user'; what := 'user "' || (r ->> 'name') || '" (' || (r ->> 'role') || ')';
  else
    return null;
  end if;

  if tg_op = 'UPDATE' then
    -- readable list of what changed; team ids shown as team names
    select string_agg(k || ': ' ||
             case when k in ('team_a','team_b','winner_team_id','batting_first','toss_winner') then coalesce(public.audit_team_name(o ->> k), '—') else coalesce(o ->> k, '—') end
             || ' → ' ||
             case when k in ('team_a','team_b','winner_team_id','batting_first','toss_winner') then coalesce(public.audit_team_name(r ->> k), '—') else coalesce(r ->> k, '—') end, '; ')
      into diff from jsonb_object_keys(ch) k;
  end if;
  rec := r ->> 'id';
  s := case act when 'create' then case ent when 'ball' then 'Scored ' else 'Created ' end
                when 'delete' then 'Deleted ' else 'Changed ' end
       || what || coalesce(' — ' || diff, '');

  insert into public.audit_log (actor_id, actor_name, actor_email, action, entity, record_id, tournament_id, match_id, summary, changes)
  values (uid,
          coalesce((select name from public.profiles where id = uid), case when uid is null then 'System' end),
          (select email from auth.users where id = uid),
          act, ent, rec, v_tour, v_match, s, ch);
  return null;
end $$;

do $audit$
declare t text;
begin
  foreach t in array array['tournaments','teams','players','matches','match_referees','balls','profiles'] loop
    execute format('drop trigger if exists audit_row on public.%I', t);
    execute format('create trigger audit_row after insert or update or delete on public.%I for each row execute function public.audit_row()', t);
  end loop;
end $audit$;
revoke all on function public.audit_row() from public, anon, authenticated;
revoke all on function public.audit_team_name(text) from public, anon, authenticated;
revoke all on function public.audit_player_name(text) from public, anon, authenticated;

-- ---------- permissions ----------
revoke all on function public.innings_limits(uuid, smallint) from public, anon, authenticated;
revoke all on function public.matches_check_tournament() from public, anon, authenticated;
revoke all on function public.renumber_innings(uuid, smallint) from public, anon, authenticated;
revoke all on function public.balls_validate() from public, anon, authenticated;
revoke all on function public.batting_team(uuid, smallint) from public, anon, authenticated;
revoke all on function public.refresh_match_result(uuid) from public, anon, authenticated;
revoke all on function public.balls_after_change() from public, anon, authenticated;
revoke all on function public.auto_start_matches() from public, anon, authenticated;
revoke all on function public.start_match(uuid, uuid, uuid) from public, anon;
revoke all on function public.resolve_tie(uuid, text) from public, anon;
grant execute on function public.start_match(uuid, uuid, uuid) to authenticated;
grant execute on function public.resolve_tie(uuid, text) to authenticated;
revoke all on function public.match_outcome(uuid) from public, anon;
grant execute on function public.match_outcome(uuid) to authenticated;
revoke all on function public.finish_match(uuid, boolean) from public, anon;
grant execute on function public.finish_match(uuid, boolean) to authenticated;

commit;

-- The automatic start job is no longer used (matches start when the toss is entered). Remove it if it exists.
-- (two separate steps: cron.job must not even be looked at when pg_cron is not installed)
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $q$select cron.unschedule(jobid) from cron.job where jobname = 'auto-start-matches'$q$;
  end if;
end $cron$;

-- Check: matches waiting to be started (shown as DELAYED once their time has passed)
select count(*) as not_started_yet from public.matches where status = 'upcoming';
