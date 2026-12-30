import { useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import { creaseAfter } from "@/lib/ball-label"
import { chosenAwards, oversText, performance, playerLines } from "@/lib/match-awards"

export type TeamRow = { id?: string; group?: string | null; qualified?: boolean; name: string; short: string; color: string; captain: string; players: number; played: number; won: number; lost: number; tied: number; nrr: string; pts: number }
export type FixtureStatus = "LIVE" | "UPCOMING" | "RESULT"
export type FixtureRow = {
  id: string; a: string; b: string; score: string; chase: string; over: string; status: FixtureStatus; note: string
  date: string; day: string; time: string; stage: string; aOvers: string; bOvers: string; aBatting: boolean
  /** Raw stage ("league" | "semi" | "final"), team ids and the winner's name, for the knockout bracket. */
  stageKey?: string; teamAId?: string; teamBId?: string; winner?: string | null
  /** ISO start time, to show "Delayed" when the time has passed and the match is not started */
  scheduledAt?: string
  /** Live matches: who is batting / bowling right now (null name = new batter coming in). */
  crease?: { striker: string | null; nonStriker: string | null; bowler: string | null; ballsLeftInOver: number; overDone: boolean } | null
  /** Completed matches: player of the match ("Aathav T", "70* (33) · 1/4"). */
  potm?: { name: string; team: string; line: string } | null
  /** Completed matches: best batter / bowler of the whole match. */
  bestBat?: { name: string; line: string } | null
  bestBowl?: { name: string; line: string } | null
}
export type LeaderRow = { name: string; team: string; value: string; sub: string; trend: string }
export type Awards = {
  batter: { name: string; team: string; runs: number; hs: number; sr: number; balls: number } | null
  bowler: { name: string; team: string; wickets: number; overs: string; economy: number; runs: number } | null
  allRounder: { name: string; team: string; impact: number; runs: number; wickets: number } | null
}
export type SquadPlayer = { name: string; captain: boolean; vice: boolean }
export type TournamentData = { teams: TeamRow[]; fixtures: FixtureRow[]; batters: LeaderRow[]; bowlers: LeaderRow[]; fielders: LeaderRow[]; allRounders: LeaderRow[]; squads: Record<string, SquadPlayer[]>; awards: Awards; totalPlayers: number }

const TEAM_COLORS: Record<string, string> = { ELD: "#377c60", BPH: "#bd7748", SAL: "#7770aa", INT: "#468a9a", OBS: "#ae6571" }
const FALLBACK_COLORS = ["#377c60", "#bd7748", "#7770aa", "#468a9a", "#ae6571", "#8a7a3c"]
export const teamColor = (short: string, index = 0) => TEAM_COLORS[short] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]

const formatNrr = (n: number) => (n > 0 ? `+${n.toFixed(2)}` : n < 0 ? `−${Math.abs(n).toFixed(2)}` : "0.00")
const formatOvers = (balls: number) => `${Math.floor(balls / 6)}.${balls % 6}`
const stageLabel = (stage: string) => (stage === "semi" ? "Semi-final" : stage === "final" ? "Final" : "League")

function dateParts(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase()
  const sameDay = (x: Date, y: Date) => x.toDateString() === y.toDateString()
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const rel = sameDay(d, now) ? "TODAY" : sameDay(d, yesterday) ? "YESTERDAY" : sameDay(d, tomorrow) ? "TOMORROW" : null
  const long = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }).toUpperCase()
  return {
    date: `${rel ?? long} · ${time}`,
    day: rel === "TODAY" ? "TODAY" : String(d.getDate()),
    time: rel === "TODAY" ? time : d.toLocaleDateString("en-IN", { month: "short" }).toUpperCase(),
  }
}

/** "Sales need 35 from 20 balls" in a chase, "eLab Development batting · 1st innings" otherwise. */
function liveNote(m: any, current: any, inns: any[], teamsById: Map<string, { name: string }>) {
  if (!m.batting_first) return "Toss and line-ups coming up"
  if (!current) return `${teamsById.get(m.batting_first)?.name ?? "Team"} to bat first`
  const bat = teamsById.get(current.batting_team)?.name ?? "Batting side"
  if (current.innings === 2) {
    const first = inns.find(i => i && i.innings === 1)
    const need = (first?.runs ?? 0) + 1 - current.runs
    const left = m.overs * 6 - current.legal_balls
    return need > 0 ? `${bat} need ${need} run${need === 1 ? "" : "s"} from ${left} ball${left === 1 ? "" : "s"}` : `${bat} have reached the target`
  }
  const rr = current.legal_balls ? (current.runs / (current.legal_balls / 6)).toFixed(2) : "0.00"
  return `${bat} batting · 1st innings · RR ${rr}`
}

export type Tournament = { id: string; name: string; season: string | null; status: "upcoming" | "active" | "completed"; created_at: string; logo_url?: string | null
  /** Listed for everyone (false = admins only). Missing = older database, treated as public. */
  is_public?: boolean
  /** Opens first for viewers. */
  is_featured?: boolean
  /** Groups in this tournament, e.g. ["A", "B"]. Empty = one table, no groups. */
  group_names?: string[]
  /** Admin switch: show the tournament map (schedule tree + knockouts) to everyone. */
  show_bracket?: boolean
  /** Knockout format chosen by the admin: auto | semis | final (top 2 straight to the final). */
  knockout?: "auto" | "semis" | "final"
}

/** All tournaments the caller can see, newest first. Returns [] if the tournaments table does not exist yet (automation.sql not run). */
export async function fetchTournaments(): Promise<Tournament[]> {
  if (!supabase) return []
  let res = await supabase.from("tournaments").select("id,name,season,status,created_at,logo_url,is_public,is_featured,group_names,show_bracket,knockout").order("created_at", { ascending: false })
  if (res.error && /knockout/.test(res.error.message)) res = await supabase.from("tournaments").select("id,name,season,status,created_at,logo_url,is_public,is_featured,group_names,show_bracket").order("created_at", { ascending: false }) as typeof res
  if (res.error && /show_bracket/.test(res.error.message)) res = await supabase.from("tournaments").select("id,name,season,status,created_at,logo_url,is_public,is_featured,group_names").order("created_at", { ascending: false }) as typeof res
  if (res.error && /group_names/.test(res.error.message)) res = await supabase.from("tournaments").select("id,name,season,status,created_at,logo_url,is_public,is_featured").order("created_at", { ascending: false }) as typeof res
  // newer columns missing (latest automation.sql not run yet): load without them
  if (res.error && /is_public|is_featured/.test(res.error.message)) res = await supabase.from("tournaments").select("id,name,season,status,created_at,logo_url").order("created_at", { ascending: false }) as typeof res
  if (res.error && /logo_url/.test(res.error.message)) res = await supabase.from("tournaments").select("id,name,season,status,created_at").order("created_at", { ascending: false }) as typeof res
  if (res.error) { if (!/tournaments/.test(res.error.message)) console.error(res.error.message); return [] }
  return res.data as Tournament[]
}

/** How many players each Stats leaderboard lists (batting, bowling, fielding). */
const TOP_PLAYERS = 10

/** Everything the dashboard shows, limited to one tournament (or everything when tournamentId is null). */
export async function fetchTournamentData(tournamentId: string | null = null): Promise<TournamentData> {
  if (!supabase) throw new Error("Supabase is not configured")
  // newer team columns arrive with automation.sql updates: try the newest set first, then step back
  const TEAM_COLS = ["id,name,short_name,group_name,qualified", "id,name,short_name,group_name", "id,name,short_name"]
  let teamCols = 0
  const load = (scoped: boolean) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (q: any) => (scoped && tournamentId ? q.eq("tournament_id", tournamentId) : q)
    return Promise.all<{ data: any[] | null; error: { message: string } | null }>([
      s(supabase!.from("teams").select(TEAM_COLS[teamCols]).order("name")),
      s(supabase!.from("points_table").select("*")),
      supabase!.from("players").select("id,team_id,name,is_captain,is_vice_captain").order("name"),
      s(supabase!.from("matches").select("*").order("scheduled_at")),
      s(supabase!.from("innings_totals").select("*")),
      s(supabase!.from("batting_stats").select("*").gt("runs", 0).order("runs", { ascending: false }).order("strike_rate", { ascending: false }).limit(TOP_PLAYERS)),
      s(supabase!.from("bowling_stats").select("*").gt("wickets", 0).order("wickets", { ascending: false }).order("economy").limit(TOP_PLAYERS)),
      s(supabase!.from("all_rounder_stats").select("*").gt("impact_score", 0).order("impact_score", { ascending: false }).order("runs", { ascending: false }).limit(TOP_PLAYERS)),
      s(supabase!.from("all_rounder_stats").select("player_name,team_name,catches,impact_score").gt("catches", 0).order("catches", { ascending: false }).order("impact_score", { ascending: false }).limit(TOP_PLAYERS)),
    ])
  }
  let results = await load(true)
  while (results[0].error && /group_name|qualified/.test(results[0].error.message) && teamCols < TEAM_COLS.length - 1) { teamCols++; results = await load(true) }
  // tournament_id columns missing (automation.sql not run yet): show everything instead of failing
  if (results.some(r => r.error && /tournament_id/.test(r.error.message))) results = await load(false)
  const [teamsRes, pointsRes, playersAll, matchesRes, inningsRes, battingRes, bowlingRes, allRes, catchRes] = results
  const firstError = results.find(r => r.error)?.error
  if (firstError) throw new Error(firstError.message)
  const teamIds = new Set((teamsRes.data ?? []).map((t: any) => t.id))
  const playersRes = { data: (playersAll.data ?? []).filter((p: any) => teamIds.has(p.team_id)) }

  const teamsById = new Map<string, { name: string; short: string }>()
  for (const t of teamsRes.data!) teamsById.set(t.id, { name: t.name, short: t.short_name })
  const points = new Map<string, any>(pointsRes.data!.map((p: any) => [p.team_id, p]))
  const players = playersRes.data!

  const teams: TeamRow[] = teamsRes.data!.map((t: any, i: number) => {
    const p = points.get(t.id) ?? {}
    const squad = players.filter((pl: any) => pl.team_id === t.id)
    return {
      id: t.id, group: t.group_name ?? null, qualified: !!t.qualified,
      name: t.name, short: t.short_name, color: teamColor(t.short_name, i),
      captain: squad.find((pl: any) => pl.is_captain)?.name ?? "—", players: squad.length,
      played: p.played ?? 0, won: p.won ?? 0, lost: p.lost ?? 0, tied: p.tied ?? 0, pts: p.points ?? 0,
      nrr: formatNrr(Number(p.net_run_rate ?? 0)), _nrr: Number(p.net_run_rate ?? 0),
    } as TeamRow & { _nrr: number }
  }).sort((x: any, y: any) => y.pts - x.pts || y._nrr - x._nrr)

  // live matches: the latest delivery tells who is at the crease
  const liveIds = (matchesRes.data ?? []).filter((m: any) => m.status === "live").map((m: any) => m.id)
  const lastBall = new Map<string, any>()
  if (liveIds.length) {
    const { data: recent } = await supabase.from("balls")
      .select("match_id,innings,striker_id,non_striker_id,bowler_id,runs_off_bat,extra_type,extra_runs,wicket_type,player_out_id")
      .in("match_id", liveIds).order("id", { ascending: false }).limit(10 * liveIds.length)
    for (const b of recent ?? []) if (!lastBall.has(b.match_id)) lastBall.set(b.match_id, b)
  }
  // completed matches: the balls give the player of the match
  const doneIds = (matchesRes.data ?? []).filter((m: any) => m.status === "completed" && (m.player_of_match || m.best_batter || m.best_bowler)).map((m: any) => m.id)
  const ballsByMatch = new Map<string, any[]>()
  if (doneIds.length) {
    // the server returns at most 1000 rows per request: read page by page
    for (let from = 0; ; from += 1000) {
      const { data: page, error } = await supabase.from("balls")
        .select("match_id,innings,striker_id,bowler_id,runs_off_bat,extra_type,extra_runs,wicket_type,player_out_id,fielder_id")
        .in("match_id", doneIds).lte("innings", 2).order("id").range(from, from + 999)
      if (error || !page?.length) break
      for (const b of page) { const l = ballsByMatch.get(b.match_id) ?? []; l.push(b); ballsByMatch.set(b.match_id, l) }
      if (page.length < 1000) break
    }
  }
  const awardPlayers = (playersAll.data ?? []).map((p: any) => ({ id: p.id, name: p.name, team_id: p.team_id }))
  const awardsFor = (m: any): Pick<FixtureRow, "potm" | "bestBat" | "bestBowl"> => {
    // viewers only see awards the admin has chosen
    if (!m.player_of_match && !m.best_batter && !m.best_bowler) return { potm: null, bestBat: null, bestBowl: null }
    const lines = playerLines(ballsByMatch.get(m.id) ?? [], awardPlayers)
    const { potm, bat, bowl } = chosenAwards(lines, awardPlayers, { potm: m.player_of_match, bat: m.best_batter, bowl: m.best_bowler })
    const short = (teamId: string) => teamsById.get(teamId)?.short ?? ""
    return {
      potm: potm ? { name: potm.name, team: teamsById.get(potm.team_id)?.name ?? "", line: performance(potm) } : null,
      bestBat: bat ? { name: bat.name, line: [bat.balls || bat.runs ? `${bat.runs}${bat.out ? "" : "*"} (${bat.balls})` : "", short(bat.team_id)].filter(Boolean).join(" · ") } : null,
      bestBowl: bowl ? { name: bowl.name, line: [bowl.legal ? `${bowl.wickets}/${bowl.conceded} (${oversText(bowl.legal)} ov)` : "", short(bowl.team_id)].filter(Boolean).join(" · ") } : null,
    }
  }
  const playerName = new Map<string, string>((playersAll.data ?? []).map((p: any) => [p.id, p.name]))
  const creaseFor = (m: any): FixtureRow["crease"] => {
    const last = lastBall.get(m.id)
    if (!last) return null
    const legalBalls = (inningsRes.data ?? []).find((r: any) => r.match_id === m.id && r.innings === last.innings)?.legal_balls ?? 0
    if (legalBalls >= (last.innings > 2 ? 6 : m.overs * 6)) return null // innings over
    const c = creaseAfter(last, legalBalls)
    const overDone = legalBalls % 6 === 0
    return { striker: c.striker && (playerName.get(c.striker) ?? null), nonStriker: c.nonStriker && (playerName.get(c.nonStriker) ?? null),
      bowler: overDone ? null : playerName.get(last.bowler_id) ?? null, ballsLeftInOver: overDone ? 6 : 6 - (legalBalls % 6), overDone }
  }

  const innings = (inningsRes.data ?? []).filter((r: any) => r.innings === 1 || r.innings === 2) // super over shown via result note
  const fixtures: FixtureRow[] = matchesRes.data!.map((m: any) => {
    const a = teamsById.get(m.team_a)?.name ?? "TBD"
    const b = teamsById.get(m.team_b)?.name ?? "TBD"
    const inn = (teamId: string) => innings.find((r: any) => r.match_id === m.id && r.batting_team === teamId)
    const ia = inn(m.team_a), ib = inn(m.team_b)
    const status: FixtureStatus = m.status === "live" ? "LIVE" : m.status === "completed" ? "RESULT" : "UPCOMING"
    const current = [ia, ib].filter(Boolean).sort((x: any, y: any) => y.innings - x.innings)[0]
    const winner = m.winner_team_id ? teamsById.get(m.winner_team_id)?.name : null
    const note = status === "RESULT" ? (m.result_note ?? (winner ? `${winner} won` : "Match tied"))
      : status === "LIVE" ? liveNote(m, current, [ia, ib], teamsById)
      : `${stageLabel(m.stage)} · ${m.overs} overs`
    const over = status === "LIVE" ? `${current ? formatOvers(current.legal_balls) : "0.0"} / ${m.overs} ov`
      : status === "RESULT" ? `${stageLabel(m.stage)} · ${m.overs} overs` : `${stageLabel(m.stage)} · ${m.overs} overs`
    return {
      id: m.id, a, b, status, note, over, stage: stageLabel(m.stage), ...dateParts(m.scheduled_at),
      score: ia ? `${ia.runs}/${ia.wickets}` : "—", chase: ib ? `${ib.runs}/${ib.wickets}` : "—",
      aOvers: ia ? formatOvers(ia.legal_balls) : "0.0", bOvers: ib ? formatOvers(ib.legal_balls) : "0.0",
      aBatting: current ? current.batting_team === m.team_a : m.batting_first === m.team_a,
      crease: status === "LIVE" ? creaseFor(m) : null,
      ...(status === "RESULT" ? awardsFor(m) : {}),
      stageKey: m.stage, teamAId: m.team_a, teamBId: m.team_b, winner, scheduledAt: m.scheduled_at,
    }
  })

  const batters: LeaderRow[] = battingRes.data!.map((r: any) => ({
    name: r.player_name, team: r.team_name, value: String(r.runs),
    sub: `${r.balls_faced} balls · HS ${r.highest_score}`, trend: `SR ${Number(r.strike_rate).toFixed(1)}`,
  }))
  const bowlers: LeaderRow[] = bowlingRes.data!.map((r: any) => ({
    name: r.player_name, team: r.team_name, value: String(r.wickets),
    sub: `${formatOvers(r.legal_balls)} overs · Econ ${Number(r.economy).toFixed(2)}`, trend: `${r.runs_conceded} runs`,
  }))
  // awards the admin chose for this tournament (empty = the leaderboard leader)
  const chosen = await chosenTournamentAwards(tournamentId)
  const pick = async (view: string, id: string | null, top: any) => {
    if (!id) return top
    const { data } = await supabase!.from(view).select("*").eq("player_id", id).limit(1)
    return data?.[0] ?? top
  }
  const [bt, bw, ar] = await Promise.all([
    pick("batting_stats", chosen.batter, battingRes.data![0]),
    pick("bowling_stats", chosen.bowler, bowlingRes.data![0]),
    pick("all_rounder_stats", chosen.allRounder, allRes.data![0]),
  ])
  const awards: Awards = {
    batter: bt ? { name: bt.player_name, team: bt.team_name, runs: bt.runs, hs: bt.highest_score, sr: Number(bt.strike_rate), balls: bt.balls_faced } : null,
    bowler: bw ? { name: bw.player_name, team: bw.team_name, wickets: bw.wickets, overs: formatOvers(bw.legal_balls), economy: Number(bw.economy), runs: bw.runs_conceded } : null,
    allRounder: ar ? { name: ar.player_name, team: ar.team_name, impact: ar.impact_score, runs: ar.runs, wickets: ar.wickets } : null,
  }

  const fielders: LeaderRow[] = catchRes.data!.map((r: any) => ({
    name: r.player_name, team: r.team_name, value: String(r.catches), sub: `${r.catches * 10} fielding pts`, trend: `Impact ${r.impact_score}`,
  }))
  // impact score = runs + 25 per wicket + 10 per catch (all_rounder_stats view)
  const allRounders: LeaderRow[] = allRes.data!.map((r: any) => ({
    name: r.player_name, team: r.team_name, value: String(r.impact_score),
    sub: `Bat ${r.runs} · Bowl ${r.wickets * 25} · Field ${r.catches * 10} pts`, trend: `${r.runs}R · ${r.wickets}W · ${r.catches}C`,
  }))
  const squads: Record<string, SquadPlayer[]> = {}
  for (const t of teamsRes.data!) squads[t.name] = players.filter((p: any) => p.team_id === t.id)
    .map((p: any) => ({ name: p.name, captain: p.is_captain, vice: p.is_vice_captain }))
    .sort((a, b) => Number(b.captain) - Number(a.captain) || Number(b.vice) - Number(a.vice))

  return { teams, fixtures, batters, bowlers, fielders, allRounders, squads, awards, totalPlayers: players.length }
}

export type ChosenAwards = { batter: string | null; bowler: string | null; allRounder: string | null }

/** Tournament awards picked by an admin (player ids). All null when none are picked or the columns are not there yet. */
export async function chosenTournamentAwards(tournamentId: string | null): Promise<ChosenAwards & { missing?: boolean }> {
  const none = { batter: null, bowler: null, allRounder: null }
  if (!supabase || !tournamentId) return none
  const { data, error } = await supabase.from("tournaments").select("award_batter,award_bowler,award_all_rounder").eq("id", tournamentId).maybeSingle()
  if (error) return { ...none, missing: /award_/.test(error.message) }
  return { batter: data?.award_batter ?? null, bowler: data?.award_bowler ?? null, allRounder: data?.award_all_rounder ?? null }
}

/** Calls onChange whenever a match or delivery changes (requires Realtime on those tables). */
/** Past its start time but not started yet (no toss): shown as "Delayed" until an admin or referee starts it. */
export const isDelayed = (status: string, scheduledAt: string | null | undefined, now = Date.now()) =>
  (status === "UPCOMING" || status === "upcoming") && !!scheduledAt && Date.parse(scheduledAt) <= now

/** Re-renders every `ms` so time-based labels (Delayed) appear without a reload. */
export function useNow(ms = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}

/**
 * Calls fn at most once per `ms`: a burst of changes (a ball + renumbering + result refresh, an undo …)
 * becomes ONE reload instead of several.
 */
export function coalesce(fn: () => void, ms = 600) {
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { timer = null; fn() }, ms) }
  run.cancel = () => { if (timer) clearTimeout(timer) }
  return run
}

/**
 * Live updates for the dashboard: balls, this tournament's matches, its teams and the tournaments list.
 * Changes are coalesced into one reload. Also reloads when the page comes back to the foreground or the
 * network returns (phones drop the live connection while locked, which used to leave old scores on screen).
 */
export function subscribeToTournament(onChange: () => void, tournamentId?: string | null) {
  if (!supabase) return () => {}
  const reload = coalesce(onChange)
  const scoped = tournamentId ? { filter: `tournament_id=eq.${tournamentId}` } : {}
  let connectedOnce = false
  const channel = supabase.channel(`tournament-live-${tournamentId ?? "all"}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "balls" }, reload)
    .on("postgres_changes", { event: "*", schema: "public", table: "matches", ...scoped }, reload)
    .on("postgres_changes", { event: "*", schema: "public", table: "teams", ...scoped }, reload)
    .on("postgres_changes", { event: "*", schema: "public", table: "tournaments" }, reload)
    .subscribe(status => {
      // after a reconnect we may have missed changes: fetch once
      if (status === "SUBSCRIBED") { if (connectedOnce) reload(); connectedOnce = true }
    })
  const wake = () => { if (document.visibilityState === "visible") reload() }
  document.addEventListener("visibilitychange", wake)
  window.addEventListener("online", reload)
  return () => {
    reload.cancel(); supabase!.removeChannel(channel)
    document.removeEventListener("visibilitychange", wake)
    window.removeEventListener("online", reload)
  }
}
