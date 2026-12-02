-- Fix: "permission denied for view points_table" etc.
-- The stats views were created without read grants. Run once in Supabase SQL Editor.
-- Views use security_invoker, so table RLS still applies (all those tables are publicly readable).
grant select on public.innings_totals, public.points_table, public.batting_stats,
  public.bowling_stats, public.all_rounder_stats to anon, authenticated;
