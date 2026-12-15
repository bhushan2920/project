"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { coalesce, isDelayed, useNow } from "@/lib/tournament-data"
import AwardsStep from "@/components/awards-step"
import { playerLines, type PlayerLine } from "@/lib/match-awards"
import Select from "@/components/ui-select"
import { ArrowLeftRight, Flag, ListOrdered, Play, RotateCcw, Trash2, Trophy, X } from "lucide-react"
import MatchCentre from "@/components/match-centre"
import { supabase } from "@/lib/supabase"
import type { Profile } from "@/lib/auth"
import { ballDescription, ballLabel } from "@/lib/ball-label"
import { useDialog } from "@/components/dialog"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string }
type Match = {
  id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; max_overs_per_bowler: number
  stage: string; status: "upcoming" | "live" | "completed"; toss_winner: string | null; batting_first: string | null
  winner_team_id?: string | null; result_note?: string | null; umpire?: string | null; tie_resolution?: "shared" | "super_over" | null
  super_overs?: number
}
/** 1, 2 = main innings; super over k = innings 2k+1 and 2k+2 (up to 4 super overs). */
type Inn = number
const MAX_SUPER_OVERS = 4
const soOf = (i: Inn) => Math.floor((i - 1) / 2) // super over number of an innings (0 = main)
const innLabel = (i: Inn) => i === 1 ? "1st innings" : i === 2 ? "2nd innings" : `Super over ${soOf(i)} · ${i % 2 === 1 ? "1st" : "2nd"} side`
const MATCH_COLS = "id,team_a,team_b,scheduled_at,overs,max_overs_per_bowler,stage,status,toss_winner,batting_first,winner_team_id,result_note"
type ExtraType = "none" | "wide" | "noball" | "bye" | "legbye" | "retired" // retired = event between deliveries, not a ball
type WicketType = "bowled" | "caught" | "lbw" | "run_out" | "stumped" | "hit_wicket" | "retired_out" | "obstructing_field"
type Ball = {
  id: number; match_id: string; innings: Inn; over_no: number; ball_no: number
  striker_id: string; non_striker_id: string; bowler_id: string
  runs_off_bat: number; extra_type: ExtraType; extra_runs: number
  wicket_type: WicketType | null; player_out_id: string | null; fielder_id: string | null
}

const EXTRAS: [Exclude<ExtraType, "retired">, string][] = [["none", "Normal"], ["wide", "Wide"], ["noball", "No-ball"], ["bye", "Bye"], ["legbye", "Leg-bye"]]
const WICKETS: [WicketType, string][] = [["bowled", "Bowled"], ["caught", "Caught"], ["lbw", "LBW"], ["run_out", "Run out"], ["stumped", "Stumped"], ["hit_wicket", "Hit wicket"], ["retired_out", "Retired out"], ["obstructing_field", "Obstructing"]]
const NEEDS_FIELDER: WicketType[] = ["caught", "run_out", "stumped"]
/** Same rules as the database trigger (supabase/automation.sql). */
const WICKETS_FOR: Record<ExtraType, WicketType[]> = {
  // retired out only from "Normal": it is then saved as a retirement (not a ball), never as a delivery
  none: ["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "obstructing_field"],
  // byes / leg-byes are runs taken after the ball: only a run out (or obstruction) can happen
  bye: ["run_out", "obstructing_field"],
  legbye: ["run_out", "obstructing_field"],
  wide: ["stumped", "run_out", "hit_wicket", "obstructing_field"],
  noball: ["run_out", "obstructing_field"],
  retired: ["retired_out"],
}
const STRIKER_ONLY: WicketType[] = ["bowled", "caught", "lbw", "stumped", "hit_wicket"]
/** The ball is dead at once: no runs can be scored on it (a wide still gives its 1 penalty run). */
const DEAD_BALL_WICKETS: WicketType[] = ["bowled", "caught", "lbw", "stumped", "hit_wicket"]

/**
 * Which numbers on the run pad are possible for this delivery (same rules as the database trigger).
 * Returns the allowed values and, for the others, why not.
 */
function allowedRuns(extra: ExtraType, wicket: WicketType | null): { ok: number[]; why: string } {
  if (wicket && DEAD_BALL_WICKETS.includes(wicket)) return { ok: [0], why: `No runs can be scored when the batter is ${WICKETS.find(w => w[0] === wicket)?.[1].toLowerCase()} — the ball is dead.` }
  if (wicket === "run_out" || wicket === "obstructing_field") {
    // a boundary ends the ball, so a run out can only follow runs that were run
    return extra === "bye" || extra === "legbye" ? { ok: [1, 2, 3], why: "Run out off byes: only the runs completed (1–3)." }
      : extra === "wide" ? { ok: [0, 1, 2, 3], why: "Run out off a wide: only the extra runs completed (0–3)." }
      : { ok: [0, 1, 2, 3, 5], why: "A run out cannot happen on a boundary (4 or 6). Tap the runs completed." }
  }
  if (extra === "wide") return { ok: [0, 1, 2, 3, 4], why: "A wide gives at most 4 extra runs (a wide that goes for four)." }
  if (extra === "bye" || extra === "legbye") return { ok: [1, 2, 3, 4, 5], why: "Byes / leg-byes: 1 to 5 runs (6 is only possible off the bat)." }
  return { ok: [0, 1, 2, 3, 4, 5, 6], why: "" }
}

const isLegal = (b: Pick<Ball, "extra_type">) => b.extra_type !== "wide" && b.extra_type !== "noball" && b.extra_type !== "retired"
const overs = (legal: number) => `${Math.floor(legal / 6)}.${legal % 6}`
/** Runs the batters physically ran (decides strike rotation). */
const runsRan = (b: Pick<Ball, "extra_type" | "runs_off_bat" | "extra_runs">) =>
  b.extra_type === "retired" ? 0 : b.extra_type === "wide" || b.extra_type === "noball" ? (b.extra_type === "wide" ? b.extra_runs - 1 : b.runs_off_bat) : b.extra_type === "none" ? b.runs_off_bat : b.extra_runs


/** Who is on strike / bowling after a ball, using standard rotation rules. */
function afterBall(b: Pick<Ball, "striker_id" | "non_striker_id" | "bowler_id" | "extra_type" | "runs_off_bat" | "extra_runs" | "player_out_id">, legalAfter: number) {
  let striker = b.striker_id, nonStriker = b.non_striker_id, bowler = b.bowler_id
  if (runsRan(b) % 2 === 1) [striker, nonStriker] = [nonStriker, striker]
  if (b.player_out_id) { if (striker === b.player_out_id) striker = ""; if (nonStriker === b.player_out_id) nonStriker = "" }
  if (isLegal(b) && legalAfter > 0 && legalAfter % 6 === 0) { [striker, nonStriker] = [nonStriker, striker]; bowler = "" }
  return { striker, nonStriker, bowler }
}

export default function ScorePanel({ profile, onChanged, selectedId: openId, onSelect, tournamentId, tournamentName }: {
  profile: Profile; onChanged: () => void
  /** The tournament chosen in the sidebar: the list shows its matches (with an "All tournaments" switch). */
  tournamentId?: string | null; tournamentName?: string | null
  /** The match being scored; kept by the page (in the address) so a refresh comes back to it. */
  selectedId?: string | null; onSelect?: (id: string | null) => void
}) {
  const isAdmin = profile.role === "admin"
  const dlg = useDialog()
  const [matches, setMatches] = useState<Match[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [ownId, setOwnId] = useState<string | null>(null)
  const selectedId = onSelect ? (openId ?? null) : ownId
  const setSelectedId = onSelect ?? setOwnId
  const [showCard, setShowCard] = useState(false) // full scorecard dialog
  const [balls, setBalls] = useState<Ball[]>([])
  const [innings, setInnings] = useState<Inn>(1)
  const [schemaOld, setSchemaOld] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [allTournaments, setAllTournaments] = useState(false)
  const now = useNow()
  const scopeId = allTournaments ? null : tournamentId ?? null

  // Selections for the next delivery
  const [striker, setStriker] = useState("")
  const [nonStriker, setNonStriker] = useState("")
  const [bowler, setBowler] = useState("")
  const [extra, setExtra] = useState<ExtraType>("none")
  const [wicket, setWicket] = useState<WicketType | null>(null)
  const [outId, setOutId] = useState("")
  const [fielder, setFielder] = useState("")
  const [toss, setToss] = useState({ toss_winner: "", batting_first: "" })
  // "Change toss": only before the first ball (after that the batting order is fixed)
  const [editToss, setEditToss] = useState(false)
  // admins: choose the match awards right after the result is saved (optional)
  const [awardsFor, setAwardsFor] = useState<{ matchId: string; title: string; winner: string | null; teams: Team[]; lines: PlayerLine[] } | null>(null)
  /** Opens the awards step for a just-finished match (admins only — referees cannot set awards). */
  const offerAwards = async (m: Match, winner: string | null) => {
    if (!isAdmin) return
    const list = await loadBalls(m.id)
    setAwardsFor({
      matchId: m.id, winner, title: `${teamName(m.team_a)} vs ${teamName(m.team_b)}`,
      teams: teams.filter(t => t.id === m.team_a || t.id === m.team_b), lines: playerLines(list, players),
    })
  }
  // "Retire batter" panel: retirements happen between deliveries and are never a ball
  const [retire, setRetire] = useState<{ who: string; kind: "hurt" | "out" } | null>(null)

  const loadMatches = useCallback(async () => {
    if (!supabase) return
    // referees see their assigned matches from the start: upcoming ones too, so they can set the toss and start them
    const statuses = ["upcoming", "live", "completed"]
    // Newer columns exist only after supabase/automation.sql has been run; fall back if not.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scoped = (q: any) => (scopeId ? q.eq("tournament_id", scopeId) : q)
    let mq: { data: unknown[] | null; error: { message: string } | null } = await scoped(supabase.from("matches").select(`${MATCH_COLS},umpire,tie_resolution,super_overs`).in("status", statuses).order("scheduled_at"))
    if (mq.error && /umpire|tie_resolution|super_overs/.test(mq.error.message)) { setSchemaOld(true); mq = await scoped(supabase.from("matches").select(MATCH_COLS).in("status", statuses).order("scheduled_at")) }
    // tournaments not set up yet in the database: list everything
    if (mq.error && /tournament_id/.test(mq.error.message)) mq = await supabase.from("matches").select(MATCH_COLS).in("status", statuses).order("scheduled_at")
    const [m, t, p, mine] = await Promise.all([
      Promise.resolve(mq),
      supabase.from("teams").select("id,name,short_name"),
      supabase.from("players").select("id,team_id,name").order("name"),
      isAdmin ? Promise.resolve({ data: null, error: null }) : supabase.from("match_referees").select("match_id").eq("referee_id", profile.id),
    ])
    const err = [m, t, p, mine].find(r => r.error)?.error
    if (err) setError(err.message)
    const allowed = isAdmin ? null : new Set((mine.data ?? []).map((r: { match_id: string }) => r.match_id))
    setMatches(((m.data ?? []) as Match[])
      .filter(x => !allowed || allowed.has(x.id))
      // completed matches only matter while a tie is waiting for the admin's decision
      .filter(x => x.status !== "completed" || (!x.winner_team_id && !x.tie_resolution)))
    setTeams((t.data ?? []) as Team[]); setPlayers((p.data ?? []) as Player[]); setLoaded(true)
  }, [isAdmin, profile.id, scopeId])

  const loadBalls = useCallback(async (matchId: string) => {
    const { data, error } = await supabase!.from("balls").select("*").eq("match_id", matchId).order("id")
    if (error) { setError(error.message); return [] as Ball[] }
    setBalls(data as Ball[]); return data as Ball[]
  }, [])

  useEffect(() => { loadMatches() }, [loadMatches])
  const match = matches.find(m => m.id === selectedId) ?? null
  useEffect(() => { if (match) setToss({ toss_winner: match.toss_winner ?? "", batting_first: match.batting_first ?? "" }) }, [match?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // When a match is opened: load its balls, jump to the latest innings and restore who is batting/bowling.
  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    loadBalls(selectedId).then(list => {
      if (cancelled) return
      const m = matches.find(x => x.id === selectedId)
      const so = m?.tie_resolution === "super_over" ? (m.super_overs ?? 1) : 0
      const inn = Math.max(list.reduce<number>((mx, b) => Math.max(mx, b.innings), 1), so ? 2 * so + 1 : 1)
      setInnings(inn); restoreFrom(list, inn)
    })
    // another scorer's ball (insert + renumbering) → one reload
    const reloadBalls = coalesce(() => { loadBalls(selectedId) }, 250)
    const channel = supabase!.channel(`score-${selectedId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "balls", filter: `match_id=eq.${selectedId}` }, reloadBalls)
      .subscribe()
    return () => { cancelled = true; reloadBalls.cancel(); supabase!.removeChannel(channel) }
  }, [selectedId, loadBalls])

  const restoreFrom = (list: Ball[], inn: Inn) => {
    const inInnings = list.filter(b => b.innings === inn)
    const last = inInnings[inInnings.length - 1]
    resetDraft()
    if (!last) { setStriker(""); setNonStriker(""); setBowler(""); return }
    const next = afterBall(last, inInnings.filter(isLegal).length)
    setStriker(next.striker); setNonStriker(next.nonStriker); setBowler(next.bowler)
  }
  const resetDraft = () => { setExtra("none"); setWicket(null); setOutId(""); setFielder("") }

  /* ---------- derived match state ---------- */
  const teamName = (id: string | null) => teams.find(t => t.id === id)?.name ?? "—"
  const otherSide = match?.batting_first ? (match.batting_first === match.team_a ? match.team_b : match.team_a) : null
  /** 1 = batting_first, 2 = other; super overs alternate: SO1 other then first, SO2 first then other, ... */
  const battingOf = (i: Inn) => !match?.batting_first ? null : (i === 1 || (i > 2 && (i - 3) % 4 === 1) || (i > 2 && (i - 3) % 4 === 2)) ? match.batting_first : otherSide
  const battingTeam = battingOf(innings)
  const superOver = match?.tie_resolution === "super_over"
  const soCount = superOver ? (match?.super_overs || 1) : 0
  // a super over that no longer exists (tie undone): go back to the 2nd innings
  useEffect(() => { if (match && innings > 2 + 2 * soCount) { setInnings(2); restoreFrom(balls, 2) } }, [match, soCount]) // eslint-disable-line react-hooks/exhaustive-deps
  const fieldingTeam = match && battingTeam ? (battingTeam === match.team_a ? match.team_b : match.team_a) : null
  const inningsBalls = useMemo(() => balls.filter(b => b.innings === innings), [balls, innings])
  const summary = (inn: Inn) => {
    const list = balls.filter(b => b.innings === inn)
    return { runs: list.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0), wickets: list.filter(b => b.wicket_type).length, legal: list.filter(isLegal).length }
  }
  const cur = summary(innings)
  const first = summary(1)
  const battingSquad = players.filter(p => p.team_id === battingTeam)
  const fieldingSquad = players.filter(p => p.team_id === fieldingTeam)
  const outIds = new Set(inningsBalls.map(b => b.player_out_id).filter(Boolean) as string[])
  const availableBatters = battingSquad.filter(p => !outIds.has(p.id))
  const second = summary(2)
  // super over: 1 over (6 legal balls), 2 wickets
  const quotaOf = (inn: Inn) => inn > 2 ? 6 : (match?.overs ?? 0) * 6
  const allOutOf = (inn: Inn) => inn > 2 ? 2 : Math.max(1, players.filter(p => p.team_id === battingOf(inn)).length - 1)
  const isDone = (inn: Inn) => { const s = summary(inn); return s.legal >= quotaOf(inn) || s.wickets >= allOutOf(inn) }
  const quota = quotaOf(innings)
  const maxWickets = allOutOf(innings)
  const target = innings % 2 === 0 ? summary(innings - 1).runs + 1 : null
  const firstDone = !!match && isDone(1)
  const mainTied = !!match && isDone(1) && (isDone(2) || second.runs > first.runs) && second.runs === first.runs && balls.some(b => b.innings === 2)
  const bowlerMax = innings > 2 ? 6 : (match?.max_overs_per_bowler ?? 0) * 6
  const thisOver = cur.legal % 6 === 0 && inningsBalls.length && isLegal(inningsBalls[inningsBalls.length - 1]) ? [] : inningsBalls.filter(b => b.over_no === Math.floor(cur.legal / 6))
  const inningsOver = !!match && (cur.legal >= quota || cur.wickets >= maxWickets || (target !== null && cur.runs >= target))
  const bowlerLegal = (id: string) => inningsBalls.filter(b => b.bowler_id === id && isLegal(b)).length
  const lastLegal = [...inningsBalls].reverse().find(isLegal)
  const previousOverBowler = cur.legal > 0 && cur.legal % 6 === 0 ? lastLegal?.bowler_id : undefined

  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true); setError(null)
    try { const r = await fn(); if (r.error) throw new Error(r.error.message); return true }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false }
    finally { setBusy(false) }
  }

  /* ---------- popups: new batter after a wicket, next bowler after an over ---------- */
  type BallLike = Omit<Ball, "id">
  /** Asks who comes in and fills the empty crease spot. "Choose later" leaves it to the dropdowns on the screen. */
  const askNewBatter = async (o: { striker: string; nonStriker: string; inn: BallLike[]; leaving?: string; title?: string }) => {
    const slot = !o.striker ? "striker" : !o.nonStriker ? "nonStriker" : null
    if (!slot) return
    const atCrease = slot === "striker" ? o.nonStriker : o.striker
    const out = new Set(o.inn.map(b => b.player_out_id).filter(Boolean) as string[])
    const options = battingSquad.filter(p => !out.has(p.id) && p.id !== atCrease && p.id !== o.leaving).map(p => ({ value: p.id, label: p.name }))
    const pick = await dlg.choose({
      title: o.title ?? "Wicket! Who is the new batter?",
      message: slot === "striker" ? "The new batter takes strike." : "The new batter goes to the non-striker's end.",
      label: "New batter", placeholder: "Select batter", options, confirmLabel: "Send in", cancelLabel: "Choose later", emptyText: "No batters left in the squad.",
    })
    if (pick) (slot === "striker" ? setStriker : setNonStriker)(pick)
  }
  /** Asks who bowls the next over. The last over's bowler and bowlers at their limit cannot be picked. */
  const askBowler = async (inn: BallLike[], lastBowler: string | undefined, newOver: boolean) => {
    const legalBy = (id: string) => inn.filter(b => b.bowler_id === id && isLegal(b)).length
    const options = fieldingSquad.map(p => {
      const used = legalBy(p.id), full = used >= bowlerMax, prev = newOver && p.id === lastBowler
      return { value: p.id, label: p.name, disabled: full || prev, note: `${overs(used)} ov${full ? " · max reached" : prev ? " · bowled last over" : ""}` }
    })
    const pick = await dlg.choose({
      title: newOver ? "Over complete — who bowls next?" : "Who is bowling?",
      message: newOver ? "The same bowler cannot bowl two overs in a row." : undefined,
      label: "Bowler", placeholder: "Select bowler", options, confirmLabel: newOver ? "Start over" : "Select", cancelLabel: "Choose later", emptyText: "No bowlers in the fielding squad.",
    })
    if (pick) setBowler(pick)
  }

  /* ---------- actions ---------- */
  const record = async (runs: number, retiredOutId?: string) => {
    if (!match || !battingTeam) return
    const retiring = !!retiredOutId || wicket === "retired_out"
    const outPlayer = retiredOutId ?? outId
    // a retirement is not a delivery: it needs the two batters, and reuses the current/last bowler
    const bowlerId = bowler || (retiring ? (lastLegal?.bowler_id ?? inningsBalls[inningsBalls.length - 1]?.bowler_id ?? fieldingSquad[0]?.id ?? "") : "")
    // a batter or the bowler is missing: ask in a popup (the ball is not recorded; tap the runs again after choosing)
    if (!retiring && inningsBalls.length > 0 && (!striker || !nonStriker) && (striker || nonStriker)) return askNewBatter({ striker, nonStriker, inn: inningsBalls, title: "Choose the new batter first" })
    if (!retiring && striker && nonStriker && !bowlerId) return askBowler(inningsBalls, previousOverBowler, !!previousOverBowler)
    if (!striker || !nonStriker || !bowlerId) return setError(retiring ? "Pick both batters first." : "Pick the striker, non-striker and bowler first.")
    if (striker === nonStriker) return setError("Striker and non-striker must be different players.")
    if (!retiring && wicket && !outId) return setError("Choose which batter is out.")
    if (!retiring && wicket && !WICKETS_FOR[extra].includes(wicket)) return setError(`A batter cannot be ${WICKETS.find(w => w[0] === wicket)?.[1].toLowerCase()} off a ${EXTRAS.find(e => e[0] === extra)?.[1].toLowerCase()}.`)
    if (!retiring && wicket && STRIKER_ONLY.includes(wicket) && outId !== striker) return setError("Only the striker can be out that way.")
    if ((extra === "bye" || extra === "legbye") && runs === 0) return setError("Byes / leg-byes need at least 1 run.")
    if (!retiring) { const a = allowedRuns(extra, wicket); if (!a.ok.includes(runs)) return setError(a.why || "Those runs are not possible on this delivery.") }
    if (!retiring && bowlerLegal(bowler) >= bowlerMax && extra !== "wide" && extra !== "noball") return setError(innings > 2 ? "In a super over a bowler bowls only one over." : "This bowler has bowled the maximum overs.")
    if ((wicket === "caught" || wicket === "stumped") && !fielder) return setError(wicket === "caught" ? "Choose who took the catch — it counts toward their fielding points." : "Choose the wicket-keeper.")
    const ball: Omit<Ball, "id"> = retiring
      ? {
          match_id: match.id, innings, over_no: Math.floor(cur.legal / 6), ball_no: (cur.legal % 6) + 1,
          striker_id: striker, non_striker_id: nonStriker, bowler_id: bowlerId,
          runs_off_bat: 0, extra_type: "retired", extra_runs: 0,
          wicket_type: "retired_out", player_out_id: outPlayer, fielder_id: null,
        }
      : {
          match_id: match.id, innings, over_no: Math.floor(cur.legal / 6), ball_no: (cur.legal % 6) + 1,
          striker_id: striker, non_striker_id: nonStriker, bowler_id: bowlerId,
          runs_off_bat: extra === "none" || extra === "noball" ? runs : 0,
          extra_type: extra,
          extra_runs: extra === "wide" || extra === "noball" ? 1 + (extra === "wide" ? runs : 0) : extra === "bye" || extra === "legbye" ? runs : 0,
          wicket_type: wicket, player_out_id: wicket ? outId : null,
          fielder_id: wicket && NEEDS_FIELDER.includes(wicket) && fielder ? fielder : null,
        }
    const ok = await run(() => supabase!.from("balls").insert(ball))
    if (!ok) return
    if (retiring) { setRetire(null); setNotice(`${players.find(p => p.id === outPlayer)?.name} retired out — not counted as a ball. Pick the new batter.`) }
    const legalAfter = cur.legal + (isLegal(ball) ? 1 : 0)
    const next = afterBall(ball, legalAfter)
    const nextBowler = retiring ? bowler : next.bowler
    setStriker(next.striker); setNonStriker(next.nonStriker); setBowler(nextBowler); resetDraft()
    await loadBalls(match.id); onChanged()
    // innings still going: ask for the new batter (after a wicket) and the next bowler (after an over)
    const inn: BallLike[] = [...inningsBalls, ball]
    const runsNow = inn.reduce((t, b) => t + b.runs_off_bat + b.extra_runs, 0)
    const wktsNow = inn.filter(b => b.wicket_type).length
    const ended = legalAfter >= quota || wktsNow >= maxWickets || (target !== null && runsNow >= target)
    if (ended) return
    if (!next.striker || !next.nonStriker) await askNewBatter({ striker: next.striker, nonStriker: next.nonStriker, inn, title: retiring ? "Retired out — who is the new batter?" : undefined })
    if (!nextBowler && legalAfter > 0 && legalAfter % 6 === 0) await askBowler(inn, ball.bowler_id, true)
  }

  const confirmRetire = async () => {
    if (!retire?.who) return setError("Choose which batter is retiring.")
    const name = players.find(p => p.id === retire.who)?.name
    if (retire.kind === "out") {
      if (!(await dlg.confirm({ title: `${name} retired out?`, message: "This counts as a wicket but NOT as a ball. No runs are added, the over does not change, and they cannot bat again in this innings.", confirmLabel: "Record retired out", tone: "danger" }))) return
      return record(0, retire.who)
    }
    // retired hurt: not out and not a ball, nothing to save; just free the crease (they can return later)
    const left = retire.who
    if (left === striker) setStriker(""); else setNonStriker("")
    setRetire(null)
    setNotice(`${name} retired hurt — not out, not a ball. ${name} can come back in later.`)
    await askNewBatter({ striker: left === striker ? "" : striker, nonStriker: left === striker ? nonStriker : "", inn: inningsBalls, leaving: left, title: `${name} retired hurt — who comes in?` })
  }

  const removeBall = async (b: Ball) => {
    if (!(await dlg.confirm({ title: `Delete ball ${b.over_no}.${b.ball_no} (${ballLabel(b)})?`, message: <>{ballDescription(b)}. The score, overs and player stats are recalculated.</>, confirmLabel: "Delete ball", tone: "danger" }))) return
    if (await run(() => supabase!.from("balls").delete().eq("id", b.id))) {
      // the database may have cancelled a super over (the tie is gone): reload the match too
      const [list] = await Promise.all([loadBalls(b.match_id), loadMatches()])
      restoreFrom(list, innings); onChanged()
    }
  }
  const undo = () => { const last = inningsBalls[inningsBalls.length - 1]; if (last) removeBall(last) }

  const startMatch = async () => {
    if (!match) return
    if (!toss.batting_first) return setError("Choose which team bats first.")
    // RPC lets both admins and this match's referees set the toss and go live.
    const values = { p_match_id: match.id, p_toss_winner: toss.toss_winner || null, p_batting_first: toss.batting_first }
    if (await run(async () => {
      const r = await supabase!.rpc("start_match", values)
      // Function not installed yet (automation.sql not run): admins can still update directly.
      if (r.error && isAdmin && /function|schema cache/i.test(r.error.message))
        return supabase!.from("matches").update({ status: "live", toss_winner: values.p_toss_winner, batting_first: values.p_batting_first }).eq("id", match.id)
      return r
    })) {
      const changed = match.batting_first && match.batting_first !== values.p_batting_first
      setEditToss(false)
      // batting side changed: the batters / bowler picked so far belong to the other team
      if (changed) { setStriker(""); setNonStriker(""); setBowler("") }
      setNotice(editToss ? "Toss updated." : null)
      await loadMatches(); onChanged()
    }
  }

  /** Result worked out from the balls (same rules as the database). Nothing is saved until it is confirmed. */
  const previewResult = () => {
    if (!match || !match.batting_first) return null
    const chasing = otherSide!
    const chasingSquad = players.filter(p => p.team_id === chasing).length
    if (superOver && soCount > 0 && balls.some(b => b.innings === 2 * soCount + 2)) {
      const ia = 2 * soCount + 1, ib = ia + 1, a = summary(ia), b = summary(ib)
      const label = soCount === 1 ? "the super over" : `super over ${soCount}`
      if (b.runs > a.runs) return { winner: battingOf(ib), tied: false, note: `${teamName(battingOf(ib))} won ${label} (${b.runs}/${b.wickets} vs ${a.runs}/${a.wickets})` }
      if (a.runs > b.runs) return { winner: battingOf(ia), tied: false, note: `${teamName(battingOf(ia))} won ${label} (${a.runs}/${a.wickets} vs ${b.runs}/${b.wickets})` }
      return { winner: null, tied: true, note: `${label.charAt(0).toUpperCase() + label.slice(1)} tied (${a.runs} each)` }
    }
    if (second.runs > first.runs) { const w = Math.max(0, chasingSquad - 1 - second.wickets); return { winner: chasing, tied: false, note: `${teamName(chasing)} won by ${w} wicket${w === 1 ? "" : "s"}` } }
    if (first.runs > second.runs) { const r = first.runs - second.runs; return { winner: match.batting_first, tied: false, note: `${teamName(match.batting_first)} won by ${r} run${r === 1 ? "" : "s"}` } }
    return { winner: null, tied: true, note: "Match tied" }
  }

  /** Confirm and save the result (admin or this match's referee). force = end now although unfinished. */
  const submitResult = async (force = false) => {
    if (!match) return
    const preview = previewResult()
    const confirmed = force
      ? await dlg.confirm({ title: "End the match now?", message: "The match is saved as NO RESULT and each team gets 1 point. An admin can set a winner later in Manage tournament → Matches.", confirmLabel: "End match", tone: "danger" })
      : await dlg.confirm({ title: "Submit the final result?", message: <><p className="dlg-result">{preview?.note}</p>The points table and player stats update, and the match can no longer be scored.</>, confirmLabel: "Submit result" })
    if (!confirmed) return
    const ok = await run(async () => {
      const r = await supabase!.rpc("finish_match", { p_match_id: match.id, p_force: force })
      // automation.sql not installed yet: admins can still save directly
      if (r.error && /function|schema cache/i.test(r.error.message)) {
        if (!isAdmin) return { error: { message: "Ask the admin to run supabase/automation.sql so referees can submit results." } }
        return supabase!.from("matches").update(force
          ? { status: "completed", winner_team_id: null, result_note: "Match ended early — no result (1 point each)" }
          : { status: "completed", winner_team_id: preview?.winner ?? null, result_note: preview?.note ?? null }).eq("id", match.id)
      }
      return r
    })
    if (!ok) return
    setNotice(`Result saved — ${force ? "Match ended early, no result" : preview?.note}. Points table and stats are updated.`)
    await offerAwards(match, force ? null : preview?.winner ?? null)
    setSelectedId(null); await loadMatches(); onChanged()
  }

  /** Tied match: share points 1–1 or play a super over (admin or this match's referee). */
  const resolveTie = async (m: Match, choice: "shared" | "super_over") => {
    const next = (m.tie_resolution === "super_over" ? (m.super_overs || 1) : 0) + 1
    const confirmed = choice === "shared"
      ? await dlg.confirm({ title: "Share the points?", message: "The tie is saved and each team gets 1 point. This ends the match.", confirmLabel: "Share points (1–1)" })
      : await dlg.confirm({ title: next === 1 ? "Start a super over?" : `Start super over ${next}?`, message: next === 1
          ? "Each side gets 1 over and 2 wickets. The team that batted second in the match bats first."
          : `Super over ${next - 1} was tied. Each side again gets 1 over and 2 wickets; the team that batted second in the last super over bats first.`, confirmLabel: next === 1 ? "Start super over" : `Start super over ${next}` })
    if (!confirmed) return
    const ok = await run(async () => {
      const r = await supabase!.rpc("resolve_tie", { p_match_id: m.id, p_choice: choice })
      if (r.error && /function|schema cache/i.test(r.error.message)) return { error: { message: "Run supabase/automation.sql in Supabase first — it adds ties and super overs." } }
      return r
    })
    if (!ok) return
    await loadMatches(); onChanged()
    if (choice === "super_over") { setNotice(`Super over ${next} started. Score it below.`); setSelectedId(m.id); const list = await loadBalls(m.id); setInnings(2 * next + 1); restoreFrom(list, 2 * next + 1) }
    else { setNotice("Tie saved — points shared, 1 each. The points table is updated."); await offerAwards(m, null); setSelectedId(null) }
  }
  /* ---------- views ---------- */
  if (!loaded) return <p className="muted">Loading matches…</p>

  if (!match) return <div className="admin">
    {notice && <div className="admin-msg ok"><span><Trophy size={14}/> {notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    {awardsFor && <AwardsStep key={awardsFor.matchId} matchId={awardsFor.matchId} title={awardsFor.title} winnerTeamId={awardsFor.winner}
      teams={awardsFor.teams} players={players} lines={awardsFor.lines}
      onDone={msg => { setAwardsFor(null); if (msg) setNotice(msg); onChanged() }}/>}
    {error && <div className="admin-msg error"><span>{error}</span></div>}
    {schemaOld && isAdmin && <div className="admin-msg error"><span>Run <code>supabase/automation.sql</code> in Supabase to enable umpires, tie decisions and super overs.</span></div>}
    {tournamentId && <div className="score-scope">
      <span>{allTournaments ? <>Showing matches from <b>all tournaments</b></> : <>Showing matches in <b>{tournamentName ?? "the selected tournament"}</b> · switch tournament in the sidebar</>}</span>
      <button type="button" className="chip" role="radio" aria-checked={allTournaments} onClick={() => setAllTournaments(a => !a)}>{allTournaments ? "This tournament only" : "All tournaments"}</button>
    </div>}
    {matches.length === 0
      ? <div className="info-callout"><Flag size={17}/><span>{isAdmin ? <><b>No upcoming or live matches.</b> Schedule one in Manage tournament → Matches.</> : <><b>No match assigned to you yet.</b> When an admin makes you the referee of a match, it appears here — you can start it (toss) and score it.</>}</span></div>
      : <div className="admin-list">{matches.map(m => m.status === "completed" ? <div key={m.id} className="admin-card tie-card">
          <span className="status result">TIED</span>
          <b>{teamName(m.team_a)} <span>vs</span> {teamName(m.team_b)}</b>
          <small className="muted">Scores are level. Choose how to settle it:</small>
          {<div className="tie-actions">
            <button className="btn-ghost" disabled={busy} onClick={() => resolveTie(m, "shared")}>Share points (1–1)</button>
            <button className="btn-primary" disabled={busy} onClick={() => resolveTie(m, "super_over")}>Play super over</button>
          </div>}
        </div> : <button key={m.id} className="admin-card match-pick" onClick={() => { setSelectedId(m.id); setToss({ toss_winner: m.toss_winner ?? "", batting_first: m.batting_first ?? "" }) }}>
          {(() => { const d = isDelayed(m.status, m.scheduled_at, now); return <span className={`status ${d ? "delayed" : m.status}`}>{m.status === "live" && <i/>}{d ? "DELAYED" : m.status.toUpperCase()}</span> })()}
          <b>{teamName(m.team_a)} <span>vs</span> {teamName(m.team_b)}</b>
          <small className="muted">{new Date(m.scheduled_at).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {m.overs} overs{m.umpire ? ` · Umpire: ${m.umpire}` : ""}{m.tie_resolution === "super_over" ? " · Super over" : ""}</small>
          <span className="pick-cta">{m.status === "live" ? "Score" : "Start"} →</span>
        </button>)}</div>}
  </div>

  const header = <div className="score-top">
    <button className="btn-ghost" onClick={() => { setSelectedId(null); setError(null); loadMatches() }}><X size={15}/> Matches</button>
    <b>{teamName(match.team_a)} <span>vs</span> {teamName(match.team_b)}</b>
  </div>

  // Match not started yet, or went live automatically without a toss: set toss + batting first.
  const changingToss = editToss && balls.length === 0 && match.status === "live" && !!match.batting_first
  if (match.status !== "live" || !match.batting_first || changingToss) return <div className="admin">
    {header}
    {error && <div className="admin-msg error"><span>{error}</span></div>}
    {match.status === "live" && !changingToss && <p className="muted warn">This match went live at its scheduled time. Enter the toss to begin scoring.</p>}
    <div className="admin-card admin-form">
      <h3><Play size={16}/> {changingToss ? "Change toss" : "Start match"}</h3>
      {changingToss && <p className="muted">No ball has been bowled yet, so the toss and batting order can still be corrected.</p>}
      <div className="form-grid">
        <label>Toss won by<Select value={toss.toss_winner} onChange={e => setToss({ ...toss, toss_winner: e.target.value })}><option value="">Select</option>{[match.team_a, match.team_b].map(id => <option key={id} value={id}>{teamName(id)}</option>)}</Select></label>
        <label>Batting first<Select value={toss.batting_first} onChange={e => setToss({ ...toss, batting_first: e.target.value })}><option value="">Select</option>{[match.team_a, match.team_b].map(id => <option key={id} value={id}>{teamName(id)}</option>)}</Select></label>
      </div>
      {changingToss
        ? <div className="form-actions"><button type="button" className="btn-ghost" disabled={busy} onClick={() => { setEditToss(false); setToss({ toss_winner: match.toss_winner ?? "", batting_first: match.batting_first ?? "" }) }}>Cancel</button><button className="btn-primary" disabled={busy} onClick={startMatch}>Save toss</button></div>
        : <button className="btn-primary" disabled={busy} onClick={startMatch}><Play size={15}/> {match.status === "live" ? "Save and continue" : "Start match (go live)"}</button>}
    </div>
  </div>

  const needFielder = wicket && NEEDS_FIELDER.includes(wicket)
  const overGroups = inningsBalls.reduce<Record<number, Ball[]>>((acc, b) => { (acc[b.over_no] ??= []).push(b); return acc }, {})
  const recentOvers = Object.entries(overGroups).sort((a, b) => Number(b[0]) - Number(a[0])).slice(0, 4)

  return <div className="admin score">
    {showCard && <MatchCentre matchId={match.id} onClose={() => setShowCard(false)}/>}
    {header}
    <div className="innings-switch">
      {[1, 2, ...Array.from({ length: soCount * 2 }, (_, k) => k + 3)].map(i => { const locked = i > 1 && !isDone(i - 1) && !balls.some(b => b.innings === i) && !(i % 2 === 1 && i > 2); return <button key={i} disabled={locked} title={locked ? "Available when the previous innings ends" : undefined} className={innings === i ? "active" : ""} onClick={() => { setInnings(i); restoreFrom(balls, i) }}>{innLabel(i)}</button> })}
    </div>

    {balls.length === 0 && <div className="toss-bar">
      <span>🪙 <b>{match.toss_winner ? `${teamName(match.toss_winner)} won the toss` : "Toss not recorded"}</b> · {teamName(match.batting_first)} bat first</span>
      <button className="btn-ghost" disabled={busy} onClick={() => { setToss({ toss_winner: match.toss_winner ?? "", batting_first: match.batting_first ?? "" }); setEditToss(true) }}>Change toss</button>
    </div>}

    <div className="score-board clickable" role="button" tabIndex={0} title="Open the full scorecard" onClick={() => setShowCard(true)} onKeyDown={e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setShowCard(true))}>
      <div><small>{teamName(battingTeam)} batting</small><strong>{cur.runs}<span>/{cur.wickets}</span></strong><small>{overs(cur.legal)} / {quota / 6} over{quota === 6 ? "" : "s"}{innings > 2 ? " · super over" : ""}</small></div>
      <span className="score-board-open"><ListOrdered size={14}/> Scorecard</span>
      <div className="score-side">
        {target !== null ? <><small>Target {target}</small><b>{Math.max(0, target - cur.runs)} needed</b><small>from {Math.max(0, quota - cur.legal)} balls</small></>
          : <><small>Run rate</small><b>{cur.legal ? (cur.runs / (cur.legal / 6)).toFixed(2) : "0.00"}</b></>}
      </div>
    </div>

    {!inningsOver && maxWickets > 1 && cur.wickets === maxWickets - 1 && <div className="last-wkt"><span className="last-wkt-warn">Last wicket</span><span>Last pair at the crease — the next wicket ends the innings.</span></div>}

    {notice && <div className="admin-msg ok"><span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    {thisOver.length > 0 && <div className="this-over"><small>This over</small>{thisOver.map(b => <span key={b.id} title={ballDescription(b)} className={`ball-chip ${b.wicket_type ? "is-w" : b.runs_off_bat >= 4 ? "is-b" : ""}`}>{ballLabel(b)}</span>)}</div>}
    {error && <div className="admin-msg error"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss"><X size={14}/></button></div>}

    {inningsOver ? <div className="admin-card admin-form">
      <h3><Flag size={16}/> {innings === 1 ? "1st innings complete" : innings % 2 === 1 ? `Super over ${soOf(innings)}: 1st side done` : innings === 2 && mainTied && !superOver ? "Scores level — match tied!" : innings > 2 && soOf(innings) < soCount ? `Super over ${soOf(innings)} was tied` : innings > 2 && previewResult()?.tied ? `Super over ${soOf(innings)} tied!` : "Last ball done — check and confirm"}</h3>
      {innings % 2 === 1
        ? <><p className="muted">{teamName(fieldingTeam)} need {cur.runs + 1} to win{innings > 2 ? ` super over ${soOf(innings)}` : ""}.</p><button className="btn-primary" onClick={() => { const n = innings + 1; setInnings(n); restoreFrom(balls, n) }}>{innings === 1 ? "Start 2nd innings" : `Start 2nd side of super over ${soOf(innings)}`}</button></>
        : innings > 2 && soOf(innings) < soCount
          ? <><p className="muted">This super over was tied, so super over {soCount} is being played.</p><button className="btn-primary" onClick={() => { const n = 2 * soCount + 1; setInnings(n); restoreFrom(balls, n) }}>Go to super over {soCount}</button></>
        : <>
          <div className="result-preview"><small>Result (not saved yet)</small><b>{previewResult()?.note}</b></div>
          <p className="muted">Check the last balls below. If something is wrong, use <b>Undo last ball</b> or tap a ball to delete it, then score it again.</p>
          {innings === 2 && mainTied && !superOver
            ? <div className="tie-actions"><button className="btn-ghost" disabled={busy} onClick={() => resolveTie(match, "shared")}>Share points (1–1)</button><button className="btn-primary" disabled={busy} onClick={() => resolveTie(match, "super_over")}>Play super over</button></div>
            : innings > 2 && previewResult()?.tied
              ? <div className="tie-actions">
                  <button className="btn-ghost" disabled={busy} onClick={() => resolveTie(match, "shared")}>Share points (1–1)</button>
                  {soCount < MAX_SUPER_OVERS
                    ? <button className="btn-primary" disabled={busy} onClick={() => resolveTie(match, "super_over")}>Play super over {soCount + 1}</button>
                    : <small className="muted">Maximum of {MAX_SUPER_OVERS} super overs reached — share the points.</small>}
                </div>
              : <div className="tie-actions"><button className="btn-ghost" disabled={busy || !inningsBalls.length} onClick={undo}><RotateCcw size={15}/> Undo last ball</button><button className="btn-primary" disabled={busy} onClick={() => submitResult(false)}><Trophy size={15}/> Confirm & submit result</button></div>}
        </>}
    </div> : <>
      <div className="admin-card players-pick">
        {(!striker || !nonStriker) && cur.legal + inningsBalls.length > 0 && <p className="hint full">{cur.wickets > 0 && inningsBalls[inningsBalls.length - 1]?.wicket_type ? "Wicket! Choose the new batter." : "Choose both batters."}</p>}
        <label>On strike<Select value={striker} onChange={e => setStriker(e.target.value)}><option value="">Select batter</option>{availableBatters.map(p => <option key={p.id} value={p.id} disabled={p.id === nonStriker}>{p.name}</option>)}</Select></label>
        <button className="icon-btn swap" aria-label="Swap strike" title="Swap strike" onClick={() => { setStriker(nonStriker); setNonStriker(striker) }}><ArrowLeftRight size={16}/></button>
        <label>Non-striker<Select value={nonStriker} onChange={e => setNonStriker(e.target.value)}><option value="">Select batter</option>{availableBatters.map(p => <option key={p.id} value={p.id} disabled={p.id === striker}>{p.name}</option>)}</Select></label>
        <label className="full">Bowler{cur.legal % 6 === 0 && cur.legal > 0 && !bowler && <em className="hint"> — new over, pick bowler</em>}<Select value={bowler} onChange={e => setBowler(e.target.value)}><option value="">Select bowler</option>{fieldingSquad.map(p => { const used = bowlerLegal(p.id); const full = used >= bowlerMax; return <option key={p.id} value={p.id} disabled={full || p.id === previousOverBowler}>{p.name} · {overs(used)} ov{full ? " (max)" : p.id === previousOverBowler ? " (bowled last over)" : ""}</option> })}</Select></label>
        {!retire
          ? <button className="btn-ghost retire-btn full" disabled={busy || (!striker && !nonStriker)} onClick={() => setRetire({ who: striker || nonStriker, kind: "hurt" })}>Retire batter (hurt / out) — not a ball</button>
          : <div className="retire-panel full">
              <b>Retire a batter</b>
              <div className="chip-row">
                <button role="radio" aria-checked={retire.kind === "hurt"} className={`chip ${retire.kind === "hurt" ? "on" : ""}`} onClick={() => setRetire({ ...retire, kind: "hurt" })}>Retired hurt</button>
                <button role="radio" aria-checked={retire.kind === "out"} className={`chip wicket ${retire.kind === "out" ? "on" : ""}`} onClick={() => setRetire({ ...retire, kind: "out" })}>Retired out</button>
              </div>
              <label>Batter<Select value={retire.who} onChange={e => setRetire({ ...retire, who: e.target.value })}>
                <option value="">Select batter</option>
                {[striker, nonStriker].filter(Boolean).map(id => <option key={id} value={id}>{players.find(p => p.id === id)?.name}{id === striker ? " (striker)" : " (non-striker)"}</option>)}
              </Select></label>
              <small className="muted">{retire.kind === "hurt" ? "Not out and not a ball. The batter leaves and can bat again later in this innings." : "Counts as a wicket but NOT as a ball. No runs, and the over does not change."}</small>
              <div className="tie-actions"><button className="btn-ghost" onClick={() => setRetire(null)}>Cancel</button><button className="btn-primary" disabled={busy || !retire.who} onClick={confirmRetire}>Confirm {retire.kind === "hurt" ? "retired hurt" : "retired out"}</button></div>
            </div>}
      </div>

      <div className="admin-card">
        <div className="chip-row" role="radiogroup" aria-label="Delivery type">{EXTRAS.map(([v, l]) => <button key={v} role="radio" aria-checked={extra === v} className={`chip ${extra === v ? "on" : ""}`} onClick={() => { setExtra(v); if (wicket && !WICKETS_FOR[v].includes(wicket)) { setWicket(WICKETS_FOR[v][0]); if (STRIKER_ONLY.includes(WICKETS_FOR[v][0])) setOutId(striker) } }}>{l}</button>)}
          <button className={`chip wicket ${wicket ? "on" : ""}`} aria-pressed={!!wicket} onClick={() => { setWicket(wicket ? null : WICKETS_FOR[extra][0]); setOutId(wicket ? "" : striker) }}>Wicket</button>
        </div>
        {wicket && <div className="form-grid wicket-grid">
          <label>How out<Select value={wicket} onChange={e => { const w = e.target.value as WicketType; setWicket(w); if (STRIKER_ONLY.includes(w)) setOutId(striker) }}>{WICKETS.filter(([v]) => WICKETS_FOR[extra].includes(v)).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
          <label>Batter out<Select value={outId} onChange={e => setOutId(e.target.value)}><option value="">Select</option>{[striker, nonStriker].filter(Boolean).map(id => <option key={id} value={id} disabled={STRIKER_ONLY.includes(wicket) && id !== striker}>{players.find(p => p.id === id)?.name}{id === striker ? " (striker)" : " (non-striker)"}</option>)}</Select></label>
          {needFielder && <label>{wicket === "stumped" ? "Keeper" : wicket === "caught" ? "Caught by (catch point)" : "Fielder (optional)"}<Select value={fielder} onChange={e => setFielder(e.target.value)}><option value="">Select</option>{fieldingSquad.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>}
        </div>}
        <div className="score-hint">{wicket === "retired_out" ? "Retired out happens between deliveries — it is NOT a ball and adds no runs. Pick the batter who retired, then save." : extra === "wide" ? "Wide: 1 run added automatically. Tap extra runs taken (usually 0)." : extra === "noball" ? "No-ball: 1 run added automatically. Tap runs scored off the bat." : extra === "bye" || extra === "legbye" ? "Tap runs taken as byes." : wicket ? "Tap runs completed before the wicket (usually 0)." : "Tap runs scored off the bat."}</div>
        {wicket === "retired_out"
          ? <button className="btn-primary wide" disabled={busy || !outId} onClick={() => record(0)}>Record retirement (not a ball)</button>
          : <>{(() => { const a = allowedRuns(extra, wicket); return <>
              <div className="run-pad">{[0, 1, 2, 3, 4, 5, 6].map(n => <button key={n} disabled={busy || !a.ok.includes(n)} title={a.ok.includes(n) ? undefined : a.why} className={n === 4 || n === 6 ? "boundary" : ""} onClick={() => record(n)}>{n}</button>)}</div>
              {a.ok.length < 7 && a.why && <p className="hint run-rule">{a.why}</p>}
            </> })()}</>}
      </div>
    </>}

    <div className="admin-card">
      <div className="balls-head"><h3>This innings</h3><button className="btn-ghost" disabled={busy || !inningsBalls.length} onClick={undo}><RotateCcw size={15}/> Undo last ball</button></div>
      {recentOvers.length === 0 && <p className="muted">No balls yet.</p>}
      {recentOvers.map(([over, list]) => <div className="over-line" key={over}>
        <span className="over-no">Over {Number(over) + 1}<small>{players.find(p => p.id === list[0].bowler_id)?.name}</small></span>
        <div className="ball-chips">{list.map(b => <button key={b.id} className={`ball-chip ${b.wicket_type ? "is-w" : b.runs_off_bat >= 4 ? "is-b" : ""}`} title={`${ballDescription(b)} — tap to delete`} onClick={() => removeBall(b)}>{ballLabel(b)}<Trash2 size={10}/></button>)}</div>
        {(() => {
          const runs = list.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0)
          const wkts = list.filter(b => b.wicket_type).length
          const upTo = inningsBalls.filter(b => b.over_no <= Number(over))
          const total = upTo.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0)
          const totalW = upTo.filter(b => b.wicket_type).length
          const done = list.filter(isLegal).length >= 6
          return <span className="over-sum"><b>{runs} run{runs === 1 ? "" : "s"}{wkts ? ` · ${wkts} wkt${wkts === 1 ? "" : "s"}` : ""}</b><small>{done ? "Score" : "So far"} {total}/{totalW}</small></span>
        })()}
      </div>)}
      <p className="muted">Tap any ball to delete it and correct the score.</p>
    </div>

    {!inningsOver && <button className="btn-ghost danger-text" onClick={() => submitResult(true)} disabled={busy}><Flag size={15}/> End match now (no result)</button>}
  </div>
}
