-- ElabAssist Cricket Tournament
-- Review and run manually in the Supabase SQL Editor when you are ready.
begin;
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null check (role in ('admin','referee'))
);
create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(), name text not null unique,
  short_name text not null unique, created_at timestamptz not null default now()
);
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(), team_id uuid not null references public.teams(id) on delete cascade,
  name text not null, is_captain boolean not null default false, is_vice_captain boolean not null default false,
  created_at timestamptz not null default now(), unique(team_id,name),
  check (not (is_captain and is_vice_captain))
);
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(), team_a uuid not null references public.teams(id),
  team_b uuid not null references public.teams(id), scheduled_at timestamptz not null,
  overs integer not null check (overs between 1 and 50), max_overs_per_bowler integer not null check(max_overs_per_bowler > 0),
  stage text not null check(stage in ('league','semi','final')),
  status text not null default 'upcoming' check(status in ('upcoming','live','completed')),
  toss_winner uuid references public.teams(id), batting_first uuid references public.teams(id),
  winner_team_id uuid references public.teams(id), result_note text,
  created_at timestamptz not null default now(), check(team_a <> team_b)
);
create table if not exists public.match_referees (
  match_id uuid not null references public.matches(id) on delete cascade,
  referee_id uuid not null references public.profiles(id) on delete cascade,
  primary key(match_id,referee_id)
);
create table if not exists public.balls (
  id bigint generated always as identity primary key,
  match_id uuid not null references public.matches(id) on delete cascade,
  innings smallint not null check(innings in (1,2)), over_no integer not null check(over_no >= 0),
  ball_no integer not null check(ball_no between 1 and 6), striker_id uuid not null references public.players(id),
  non_striker_id uuid not null references public.players(id), bowler_id uuid not null references public.players(id),
  runs_off_bat integer not null default 0 check(runs_off_bat >= 0),
  extra_type text not null default 'none' check(extra_type in ('none','wide','noball','bye','legbye')),
  extra_runs integer not null default 0 check(extra_runs >= 0),
  wicket_type text check(wicket_type in ('bowled','caught','lbw','run_out','stumped','hit_wicket','retired_out','obstructing_field')),
  player_out_id uuid references public.players(id), fielder_id uuid references public.players(id),
  created_at timestamptz not null default now(),
  check(striker_id <> non_striker_id),
  check((wicket_type is null) = (player_out_id is null))
);
create index if not exists balls_match_innings_idx on public.balls(match_id,innings,created_at,id);
create index if not exists match_referees_referee_idx on public.match_referees(referee_id,match_id);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin') $$;
create or replace function public.is_assigned_live_referee(p_match_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.match_referees mr join public.matches m on m.id=mr.match_id where mr.match_id=p_match_id and mr.referee_id=(select auth.uid()) and m.status='live') $$;
revoke all on function public.is_admin() from public;
revoke all on function public.is_assigned_live_referee(uuid) from public;
grant execute on function public.is_admin() to anon,authenticated;
grant execute on function public.is_assigned_live_referee(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.teams enable row level security;
alter table public.players enable row level security;
alter table public.matches enable row level security;
alter table public.match_referees enable row level security;
alter table public.balls enable row level security;

grant select on public.profiles,public.teams,public.players,public.matches,public.match_referees,public.balls to anon,authenticated;
grant insert,update,delete on public.profiles,public.teams,public.players,public.matches,public.match_referees to authenticated;
grant insert,delete on public.balls to authenticated;
grant insert,update,delete on public.balls to service_role;
create policy profiles_read_all on public.profiles for select using(true);
create policy profiles_admin_write on public.profiles for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy teams_read_all on public.teams for select using(true);
create policy teams_admin_write on public.teams for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy players_read_all on public.players for select using(true);
create policy players_admin_write on public.players for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy matches_read_all on public.matches for select using(true);
create policy matches_admin_write on public.matches for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy referees_read_all on public.match_referees for select using(true);
create policy referees_admin_write on public.match_referees for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy balls_read_all on public.balls for select using(true);
create policy balls_admin_insert on public.balls for insert to authenticated with check(public.is_admin());
create policy balls_admin_update on public.balls for update to authenticated using(public.is_admin()) with check(public.is_admin());
create policy balls_admin_delete on public.balls for delete to authenticated using(public.is_admin());
create policy balls_referee_insert on public.balls for insert to authenticated with check(public.is_assigned_live_referee(match_id));
create policy balls_referee_delete on public.balls for delete to authenticated using(public.is_assigned_live_referee(match_id));

-- Innings summaries use only deliveries. Wides/no-balls do not count as legal balls;
-- an all-out innings is charged its full scheduled quota by the NRR view.
create or replace view public.innings_totals with (security_invoker=true) as
select m.id match_id, b.innings,
       case when b.innings=1 then m.batting_first else case when m.batting_first=m.team_a then m.team_b else m.team_a end end batting_team,
       coalesce(sum(b.runs_off_bat+b.extra_runs),0)::bigint runs,
       count(*) filter(where b.extra_type not in ('wide','noball'))::integer legal_balls,
       count(*) filter(where b.wicket_type is not null)::integer wickets
from public.matches m left join public.balls b on b.match_id=m.id
group by m.id,b.innings,m.batting_first,m.team_a,m.team_b;

create or replace view public.points_table with (security_invoker=true) as
with innings as (select * from public.innings_totals),
team_matches as (
 select t.id team_id,t.name,t.short_name,m.id match_id,m.status,
   case when m.team_a=t.id then m.team_b else m.team_a end opponent,
   case when m.winner_team_id=t.id then 1 else 0 end won,
   case when m.status='completed' and m.winner_team_id is null then 1 else 0 end tied,
   coalesce(sum(i.runs) filter(where i.batting_team=t.id),0) scored,
   coalesce(sum(i.runs) filter(where i.batting_team<>t.id),0) conceded,
   coalesce(sum(i.legal_balls) filter(where i.batting_team=t.id),0) faced,
   coalesce(sum(case when i.batting_team<>t.id and i.wickets>=7 then m.overs*6 else i.legal_balls end) filter(where i.batting_team<>t.id),0) bowled
 from public.teams t join public.matches m on t.id in(m.team_a,m.team_b)
 left join innings i on i.match_id=m.id
 where m.status='completed' group by t.id,t.name,t.short_name,m.id,m.status,m.team_a,m.team_b,m.winner_team_id
), aggregates as (
 select t.id team_id,t.name,t.short_name,
 count(tm.match_id)::integer played,coalesce(sum(tm.won),0)::integer won,
 (count(tm.match_id)-coalesce(sum(tm.won),0)-coalesce(sum(tm.tied),0))::integer lost,
 coalesce(sum(tm.tied),0)::integer tied,(coalesce(sum(tm.won),0)*2+coalesce(sum(tm.tied),0))::integer points,
 case when sum(tm.faced+tm.bowled)=0 then 0::numeric else
 round((sum(tm.scored)/greatest(sum(tm.faced),1)::numeric*6)-(sum(tm.conceded)/greatest(sum(tm.bowled),1)::numeric*6),3) end net_run_rate
 from public.teams t left join team_matches tm on tm.team_id=t.id group by t.id,t.name,t.short_name
)
select * from aggregates;

create or replace view public.batting_stats with (security_invoker=true) as
select p.id player_id,p.name player_name,t.id team_id,t.name team_name,
 sum(b.runs_off_bat)::integer runs,
 count(*) filter(where b.extra_type not in('wide'))::integer balls_faced,
 case when count(*) filter(where b.extra_type not in('wide'))=0 then 0 else round(sum(b.runs_off_bat)*100.0/count(*) filter(where b.extra_type not in('wide')),2) end strike_rate,
 count(*) filter(where b.runs_off_bat=4 and b.extra_type='none')::integer fours,
 count(*) filter(where b.runs_off_bat=6 and b.extra_type='none')::integer sixes,
 coalesce(max(inn.score),0)::integer highest_score
from public.players p join public.teams t on t.id=p.team_id left join public.balls b on b.striker_id=p.id
left join lateral (select sum(b2.runs_off_bat)::integer score from public.balls b2 where b2.striker_id=p.id and b2.match_id=b.match_id and b2.innings=b.innings group by b2.match_id,b2.innings) inn on true
group by p.id,p.name,t.id,t.name;
create or replace view public.bowling_stats with (security_invoker=true) as
select p.id player_id,p.name player_name,t.id team_id,t.name team_name,
 count(*) filter(where b.wicket_type is not null and b.wicket_type not in('run_out','retired_out','obstructing_field'))::integer wickets,
 count(*) filter(where b.extra_type not in('wide','noball'))::integer legal_balls,
 coalesce(sum(b.runs_off_bat+b.extra_runs),0)::integer runs_conceded,
 case when count(*) filter(where b.extra_type not in('wide','noball'))=0 then 0 else round(sum(b.runs_off_bat+b.extra_runs)*6.0/count(*) filter(where b.extra_type not in('wide','noball')),2) end economy
from public.players p join public.teams t on t.id=p.team_id left join public.balls b on b.bowler_id=p.id
group by p.id,p.name,t.id,t.name;
create or replace view public.all_rounder_stats with (security_invoker=true) as
select bs.player_id,bs.player_name,bs.team_id,bs.team_name,bs.runs,coalesce(ws.wickets,0) wickets,
 coalesce(c.catches,0) catches,(bs.runs+25*coalesce(ws.wickets,0)+10*coalesce(c.catches,0))::integer impact_score
from public.batting_stats bs left join public.bowling_stats ws using(player_id)
left join lateral(select count(*)::integer catches from public.balls b where b.fielder_id=bs.player_id and b.wicket_type='caught') c on true;

grant select on public.innings_totals,public.points_table,public.batting_stats,public.bowling_stats,public.all_rounder_stats to anon,authenticated;

-- Seed teams and squads. Safe to rerun; existing names are left unchanged.
insert into public.teams(name,short_name) values
('BPHT (Pathkind)','BPH'),('eLab Development','ELD'),('Onboarding/Support','OBS'),('Sales','SAL'),('Interfacing','INT')
on conflict(name) do nothing;
insert into public.players(team_id,name,is_captain,is_vice_captain)
select t.id,v.name,v.captain,v.vice from (values
('BPHT (Pathkind)','Sagar Dahe',true,false),('BPHT (Pathkind)','Shubham',false,true),('BPHT (Pathkind)','Sagar',false,false),('BPHT (Pathkind)','Bhagwat',false,false),('BPHT (Pathkind)','Ganesh',false,false),('BPHT (Pathkind)','Tejas',false,false),('BPHT (Pathkind)','Anna',false,false),('BPHT (Pathkind)','Vishal',false,false),
('eLab Development','Sagar M',true,false),('eLab Development','Bhushan',false,true),('eLab Development','Aniket M',false,false),('eLab Development','Kalyan',false,false),('eLab Development','Harshal',false,false),('eLab Development','Pratik',false,false),('eLab Development','Rushikesh P',false,false),('eLab Development','Shreyash P',false,false),
('Onboarding/Support','Akash R',true,false),('Onboarding/Support','Prashant S',false,true),('Onboarding/Support','Yuvraj',false,false),('Onboarding/Support','Manas',false,false),('Onboarding/Support','Amit',false,false),('Onboarding/Support','Sahil',false,false),('Onboarding/Support','Vinayak',false,false),('Onboarding/Support','Mauli',false,false),
('Sales','Shubham',true,false),('Sales','Amol',false,true),('Sales','Aditya',false,false),('Sales','Aditya M',false,false),('Sales','Aniket',false,false),('Sales','Sumit',false,false),('Sales','Vivek T',false,false),('Sales','Atharv',false,false),
('Interfacing','Digu',true,false),('Interfacing','Akshay M',false,true),('Interfacing','KK',false,false),('Interfacing','Pavan',false,false),('Interfacing','Sagar P',false,false),('Interfacing','Asaram',false,false),('Interfacing','Gajanan',false,false),('Interfacing','Shridhar sir',false,false)
) as v(team_name,name,captain,vice) join public.teams t on t.name=v.team_name
on conflict(team_id,name) do nothing;

-- Enable replication for live match and delivery subscriptions where supported.
do $$ begin
  alter publication supabase_realtime add table public.matches;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.balls;
exception when duplicate_object then null; when undefined_object then null; end $$;
commit;
