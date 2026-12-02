"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowLeftRight, Flag, Play, RotateCcw, Trash2, Trophy, X } from "lucide-react"
import { supabase } from "@/lib/supabase"
import type { Profile } from "@/lib/auth"
import { ballDescription, ballLabel } from "@/lib/ball-label"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string }
type Match = {
  id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; max_overs_per_bowler: number
  stage: string; status: "upcoming" | "live" | "completed"; toss_winner: string | null; batting_first: string | null
  winner_team_id?: string | null; result_note?: string | null; umpire?: string | null; tie_resolution?: "shared" | "super_over" | null
}
/** 1, 2 = main innings; 3, 4 = super over (side that batted 2nd bats first). */
type Inn = 1 | 2 | 3 | 4
const INN_LABEL: Record<Inn, string> = { 1: "1st innings", 2: "2nd innings", 3: "Super over 1", 4: "Super over 2" }
const MATCH_COLS = "id,team_a,team_b,scheduled_at,overs,max_overs_per_bowler,stage,status,toss_winner,batting_first,winner_team_id,result_note"
type ExtraType = "none" | "wide" | "noball" | "bye" | "legbye"
type WicketType = "bowled" | "caught" | "lbw" | "run_out" | "stumped" | "hit_wicket" | "retired_out" | "obstructing_field"
type Ball = {
  id: number; match_id: string; innings: Inn; over_no: number; ball_no: number
  striker_id: string; non_striker_id: string; bowler_id: string
  runs_off_bat: number; extra_type: ExtraType; extra_runs: number
  wicket_type: WicketType | null; player_out_id: string | null; fielder_id: string | null
}

const EXTRAS: [ExtraType, string][] = [["none", "Normal"], ["wide", "Wide"], ["noball", "No-ball"], ["bye", "Bye"], ["legbye", "Leg-bye"]]
const WICKETS: [WicketType, string][] = [["bowled", "Bowled"], ["caught", "Caught"], ["lbw", "LBW"], ["run_out", "Run out"], ["stumped", "Stumped"], ["hit_wicket", "Hit wicket"], ["retired_out", "Retired out"], ["obstructing_field", "Obstructing"]]
const NEEDS_FIELDER: WicketType[] = ["caught", "run_out", "stumped"]
/** Same rules as the database trigger (supabase/automation.sql). */
const WICKETS_FOR: Record<ExtraType, WicketType[]> = {
  none: ["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_out", "obstructing_field"],
  bye: ["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_out", "obstructing_field"],
  legbye: ["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_out", "obstructing_field"],
  wide: ["stumped", "run_out", "hit_wicket", "obstructing_field", "retired_out"],
  noball: ["run_out", "obstructing_field", "retired_out"],
}
const STRIKER_ONLY: WicketType[] = ["bowled", "caught", "lbw", "stumped", "hit_wicket"]

const isLegal = (b: Pick<Ball, "extra_type">) => b.extra_type !== "wide" && b.extra_type !== "noball"
const overs = (legal: number) => `${Math.floor(legal / 6)}.${legal % 6}`
/** Runs the batters physically ran (decides strike rotation). */
const runsRan = (b: Pick<Ball, "extra_type" | "runs_off_bat" | "extra_runs">) =>
  b.extra_type === "wide" || b.extra_type === "noball" ? (b.extra_type === "wide" ? b.extra_runs - 1 : b.runs_off_bat) : b.extra_type === "none" ? b.runs_off_bat : b.extra_runs


/** Who is on strike / bowling after a ball, using standard rotation rules. */
function afterBall(b: Pick<Ball, "striker_id" | "non_striker_id" | "bowler_id" | "extra_type" | "runs_off_bat" | "extra_runs" | "player_out_id">, legalAfter: number) {
  let striker = b.striker_id, nonStriker = b.non_striker_id, bowler = b.bowler_id
  if (runsRan(b) % 2 === 1) [striker, nonStriker] = [nonStriker, striker]
  if (b.player_out_id) { if (striker === b.player_out_id) striker = ""; if (nonStriker === b.player_out_id) nonStriker = "" }
  if (isLegal(b) && legalAfter > 0 && legalAfter % 6 === 0) { [striker, nonStriker] = [nonStriker, striker]; bowler = "" }
  return { striker, nonStriker, bowler }
}

export default function ScorePanel({ profile, onChanged }: { profile: Profile; onChanged: () => void }) {
  const isAdmin = profile.role === "admin"
  const [matches, setMatches] = useState<Match[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [balls, setBalls] = useState<Ball[]>([])
  const [innings, setInnings] = useState<Inn>(1)
  const [schemaOld, setSchemaOld] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)

  // Selections for the next delivery
  const [striker, setStriker] = useState("")
  const [nonStriker, setNonStriker] = useState("")
  const [bowler, setBowler] = useState("")
  const [extra, setExtra] = useState<ExtraType>("none")
  const [wicket, setWicket] = useState<WicketType | null>(null)
  const [outId, setOutId] = useState("")
  const [fielder, setFielder] = useState("")
  const [toss, setToss] = useState({ toss_winner: "", batting_first: "" })

  const loadMatches = useCallback(async () => {
    if (!supabase) return
    const statuses = isAdmin ? ["upcoming", "live", "completed"] : ["live"]
    // Newer columns exist only after supabase/automation.sql has been run; fall back if not.
    let mq: { data: unknown[] | null; error: { message: string } | null } = await supabase.from("matches").select(`${MATCH_COLS},umpire,tie_resolution`).in("status", statuses).order("scheduled_at")
    if (mq.error && /umpire|tie_resolution/.test(mq.error.message)) { setSchemaOld(true); mq = await supabase.from("matches").select(MATCH_COLS).in("status", statuses).order("scheduled_at") }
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
  }, [isAdmin, profile.id])

  const loadBalls = useCallback(async (matchId: string) => {
    const { data, error } = await supabase!.from("balls").select("*").eq("match_id", matchId).order("id")
    if (error) { setError(error.message); return [] as Ball[] }
    setBalls(data as Ball[]); return data as Ball[]
  }, [])

  useEffect(() => { loadMatches() }, [loadMatches])
  const match = matches.find(m => m.id === selectedId) ?? null

  // When a match is opened: load its balls, jump to the latest innings and restore who is batting/bowling.
  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    loadBalls(selectedId).then(list => {
      if (cancelled) return
      const inn = list.reduce<number>((mx, b) => Math.max(mx, b.innings), 1) as Inn
      setInnings(inn); restoreFrom(list, inn)
    })
    const channel = supabase!.channel(`score-${selectedId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "balls", filter: `match_id=eq.${selectedId}` }, () => { loadBalls(selectedId) })
      .subscribe()
    return () => { cancelled = true; supabase!.removeChannel(channel) }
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
  const battingTeam = match?.batting_first ? (innings === 1 || innings === 4 ? match.batting_first : otherSide) : null
  const superOver = match?.tie_resolution === "super_over"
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
  const second = summary(2), so1 = summary(3)
  // super over: 1 over (6 legal balls), 2 wickets
  const quotaOf = (inn: Inn) => inn > 2 ? 6 : (match?.overs ?? 0) * 6
  const allOutOf = (inn: Inn) => inn > 2 ? 2 : Math.max(1, players.filter(p => p.team_id === (inn === 1 || inn === 4 ? match?.batting_first : otherSide)).length - 1)
  const isDone = (inn: Inn) => { const s = summary(inn); return s.legal >= quotaOf(inn) || s.wickets >= allOutOf(inn) }
  const quota = quotaOf(innings)
  const maxWickets = allOutOf(innings)
  const target = innings === 2 ? first.runs + 1 : innings === 4 ? so1.runs + 1 : null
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

  /* ---------- actions ---------- */
  const record = async (runs: number) => {
    if (!match || !battingTeam) return
    if (!striker || !nonStriker || !bowler) return setError("Pick the striker, non-striker and bowler first.")
    if (striker === nonStriker) return setError("Striker and non-striker must be different players.")
    if (wicket && !outId) return setError("Choose which batter is out.")
    if (wicket && !WICKETS_FOR[extra].includes(wicket)) return setError(`A batter cannot be ${WICKETS.find(w => w[0] === wicket)?.[1].toLowerCase()} off a ${EXTRAS.find(e => e[0] === extra)?.[1].toLowerCase()}.`)
    if (wicket && STRIKER_ONLY.includes(wicket) && outId !== striker) return setError("Only the striker can be out that way.")
    if ((extra === "bye" || extra === "legbye") && runs === 0) return setError("Byes / leg-byes need at least 1 run.")
    if (bowlerLegal(bowler) >= bowlerMax && extra !== "wide" && extra !== "noball") return setError(innings > 2 ? "In a super over a bowler bowls only one over." : "This bowler has bowled the maximum overs.")
    if ((wicket === "caught" || wicket === "stumped") && !fielder) return setError(wicket === "caught" ? "Choose who took the catch — it counts toward their fielding points." : "Choose the wicket-keeper.")
    const ball = {
      match_id: match.id, innings, over_no: Math.floor(cur.legal / 6), ball_no: (cur.legal % 6) + 1,
      striker_id: striker, non_striker_id: nonStriker, bowler_id: bowler,
      runs_off_bat: extra === "none" || extra === "noball" ? runs : 0,
      extra_type: extra,
      extra_runs: extra === "wide" || extra === "noball" ? 1 + (extra === "wide" ? runs : 0) : extra === "bye" || extra === "legbye" ? runs : 0,
      wicket_type: wicket, player_out_id: wicket ? outId : null,
      fielder_id: wicket && NEEDS_FIELDER.includes(wicket) && fielder ? fielder : null,
    }
    const ok = await run(() => supabase!.from("balls").insert(ball))
    if (!ok) return
    const legalAfter = cur.legal + (isLegal(ball) ? 1 : 0)
    const next = afterBall(ball, legalAfter)
    setStriker(next.striker); setNonStriker(next.nonStriker); setBowler(next.bowler); resetDraft()
    await loadBalls(match.id); onChanged()
    if (innings === 2 || innings === 4) await checkFinished(match.id)
  }

  const removeBall = async (b: Ball) => {
    if (!confirm(`Delete ball ${b.over_no}.${b.ball_no} (${ballLabel(b)})? Totals will be recalculated.`)) return
    if (await run(() => supabase!.from("balls").delete().eq("id", b.id))) {
      const list = await loadBalls(b.match_id); restoreFrom(list, innings); onChanged()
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
      await loadMatches(); onChanged()
    }
  }

  /** The database closes the match automatically when the chase ends; leave the scorer screen when it does. */
  const checkFinished = async (matchId: string) => {
    const { data } = await supabase!.from("matches").select("status,result_note").eq("id", matchId).single()
    if (data?.status === "completed") {
      setNotice(`Match complete — ${data.result_note ?? "result saved"}. Points table and stats are updated.`)
      setSelectedId(null); await loadMatches()
    }
  }

  /** Admin decision for a tied match: share points 1–1 or play a super over. */
  const resolveTie = async (m: Match, choice: "shared" | "super_over") => {
    const msg = choice === "shared" ? "Share the points? Each team gets 1 point." : "Start a super over? 1 over and 2 wickets per side; the team that batted second bats first."
    if (!confirm(msg)) return
    const ok = await run(async () => {
      const r = await supabase!.rpc("resolve_tie", { p_match_id: m.id, p_choice: choice })
      if (r.error && /function|schema cache/i.test(r.error.message)) return { error: { message: "Run supabase/automation.sql in Supabase first — it adds ties and super overs." } }
      return r
    })
    if (!ok) return
    setNotice(choice === "shared" ? "Points shared — 1 point each. The points table is updated." : "Super over started. Score it below.")
    await loadMatches(); onChanged()
    if (choice === "super_over") { setSelectedId(m.id); const list = await loadBalls(m.id); setInnings(3); restoreFrom(list, 3) }
  }

  const finishMatch = async () => {
    if (!match || !match.batting_first) return
    const chasing = otherSide!
    const chasingSquad = players.filter(p => p.team_id === chasing).length
    let winner: string | null = null, note = "Match tied"
    if (superOver && balls.some(b => b.innings === 4)) {
      const so2 = summary(4)
      if (so2.runs > so1.runs) { winner = match.batting_first; note = `${teamName(match.batting_first)} won the super over (${so2.runs}/${so2.wickets} vs ${so1.runs}/${so1.wickets})` }
      else if (so1.runs > so2.runs) { winner = chasing; note = `${teamName(chasing)} won the super over (${so1.runs}/${so1.wickets} vs ${so2.runs}/${so2.wickets})` }
      else note = `Super over tied (${so1.runs} each)`
    }
    else if (second.runs > first.runs) { winner = chasing; const w = Math.max(0, chasingSquad - 1 - second.wickets); note = `${teamName(chasing)} won by ${w} wicket${w === 1 ? "" : "s"}` }
    else if (first.runs > second.runs) { winner = match.batting_first; const r = first.runs - second.runs; note = `${teamName(match.batting_first)} won by ${r} run${r === 1 ? "" : "s"}` }
    const edited = prompt("Result note (you can edit it):", note)
    if (edited === null) return
    if (await run(() => supabase!.from("matches").update({ status: "completed", winner_team_id: winner, result_note: edited.trim() || note }).eq("id", match.id))) {
      setSelectedId(null); await loadMatches(); onChanged()
    }
  }

  /* ---------- views ---------- */
  if (!loaded) return <p className="muted">Loading matches…</p>

  if (!match) return <div className="admin">
    {notice && <div className="admin-msg ok"><span><Trophy size={14}/> {notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    {error && <div className="admin-msg error"><span>{error}</span></div>}
    {schemaOld && isAdmin && <div className="admin-msg error"><span>Run <code>supabase/automation.sql</code> in Supabase to enable umpires, tie decisions and super overs.</span></div>}
    {matches.length === 0
      ? <div className="info-callout"><Flag size={17}/><span>{isAdmin ? <><b>No upcoming or live matches.</b> Schedule one in Manage tournament → Matches.</> : <><b>No live match assigned to you.</b> When an admin starts a match you referee, it appears here.</>}</span></div>
      : <div className="admin-list">{matches.map(m => m.status === "completed" ? <div key={m.id} className="admin-card tie-card">
          <span className="status result">TIED</span>
          <b>{teamName(m.team_a)} <span>vs</span> {teamName(m.team_b)}</b>
          <small className="muted">Scores are level. {isAdmin ? "Choose how to settle it:" : "Waiting for the admin to settle it."}</small>
          {isAdmin && <div className="tie-actions">
            <button className="btn-ghost" disabled={busy} onClick={() => resolveTie(m, "shared")}>Share points (1–1)</button>
            <button className="btn-primary" disabled={busy} onClick={() => resolveTie(m, "super_over")}>Play super over</button>
          </div>}
        </div> : <button key={m.id} className="admin-card match-pick" onClick={() => { setSelectedId(m.id); setToss({ toss_winner: m.toss_winner ?? "", batting_first: m.batting_first ?? "" }) }}>
          <span className={`status ${m.status}`}>{m.status === "live" && <i/>}{m.status.toUpperCase()}</span>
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
  if (match.status !== "live" || !match.batting_first) return <div className="admin">
    {header}
    {error && <div className="admin-msg error"><span>{error}</span></div>}
    {match.status === "live" && <p className="muted warn">This match went live at its scheduled time. Enter the toss to begin scoring.</p>}
    <div className="admin-card admin-form">
      <h3><Play size={16}/> Start match</h3>
      <div className="form-grid">
        <label>Toss won by<select value={toss.toss_winner} onChange={e => setToss({ ...toss, toss_winner: e.target.value })}><option value="">Select</option>{[match.team_a, match.team_b].map(id => <option key={id} value={id}>{teamName(id)}</option>)}</select></label>
        <label>Batting first<select value={toss.batting_first} onChange={e => setToss({ ...toss, batting_first: e.target.value })}><option value="">Select</option>{[match.team_a, match.team_b].map(id => <option key={id} value={id}>{teamName(id)}</option>)}</select></label>
      </div>
      <button className="btn-primary" disabled={busy} onClick={startMatch}><Play size={15}/> {match.status === "live" ? "Save and continue" : "Start match (go live)"}</button>
    </div>
  </div>

  const needFielder = wicket && NEEDS_FIELDER.includes(wicket)
  const overGroups = inningsBalls.reduce<Record<number, Ball[]>>((acc, b) => { (acc[b.over_no] ??= []).push(b); return acc }, {})
  const recentOvers = Object.entries(overGroups).sort((a, b) => Number(b[0]) - Number(a[0])).slice(0, 4)

  return <div className="admin score">
    {header}
    <div className="innings-switch">
      {((superOver ? [1, 2, 3, 4] : [1, 2]) as Inn[]).map(i => { const locked = i > 1 && !isDone((i - 1) as Inn) && !balls.some(b => b.innings === i) && !(i === 3 && mainTied); return <button key={i} disabled={locked} title={locked ? "Available when the previous innings ends" : undefined} className={innings === i ? "active" : ""} onClick={() => { setInnings(i); restoreFrom(balls, i) }}>{INN_LABEL[i]}</button> })}
    </div>

    <div className="score-board">
      <div><small>{teamName(battingTeam)} batting</small><strong>{cur.runs}<span>/{cur.wickets}</span></strong><small>{overs(cur.legal)} / {quota / 6} over{quota === 6 ? "" : "s"}{innings > 2 ? " · super over" : ""}</small></div>
      <div className="score-side">
        {target !== null ? <><small>Target {target}</small><b>{Math.max(0, target - cur.runs)} needed</b><small>from {Math.max(0, quota - cur.legal)} balls</small></>
          : <><small>Run rate</small><b>{cur.legal ? (cur.runs / (cur.legal / 6)).toFixed(2) : "0.00"}</b></>}
      </div>
    </div>

    {thisOver.length > 0 && <div className="this-over"><small>This over</small>{thisOver.map(b => <span key={b.id} title={ballDescription(b)} className={`ball-chip ${b.wicket_type ? "is-w" : b.runs_off_bat >= 4 ? "is-b" : ""}`}>{ballLabel(b)}</span>)}</div>}
    {error && <div className="admin-msg error"><span>{error}</span><button onClick={() => setError(null)} aria-label="Dismiss"><X size={14}/></button></div>}

    {inningsOver ? <div className="admin-card admin-form">
      <h3><Flag size={16}/> {innings === 1 ? "1st innings complete" : innings === 3 ? "Super over: 1st side done" : innings === 2 && mainTied && !superOver ? "Match tied!" : "Match complete"}</h3>
      {innings === 1 || innings === 3
        ? <><p className="muted">{teamName(fieldingTeam)} need {cur.runs + 1} to win{innings === 3 ? " the super over" : ""}.</p><button className="btn-primary" onClick={() => { const n = (innings + 1) as Inn; setInnings(n); restoreFrom(balls, n) }}>{innings === 1 ? "Start 2nd innings" : "Start 2nd super over"}</button></>
        : innings === 2 && mainTied && !superOver
          ? (isAdmin ? <div className="tie-actions"><button className="btn-ghost" disabled={busy} onClick={() => resolveTie(match, "shared")}>Share points (1–1)</button><button className="btn-primary" disabled={busy} onClick={() => resolveTie(match, "super_over")}>Play super over</button></div>
            : <p className="muted">Scores are level. The admin will choose: share points or a super over.</p>)
        : isAdmin ? <button className="btn-primary" disabled={busy} onClick={finishMatch}><Trophy size={15}/> Finish match & save result</button>
          : <p className="muted">The result is saved automatically. Ask an admin if it needs changing.</p>}
      <p className="muted">Made a mistake? Delete the wrong ball below and it reopens.</p>
    </div> : <>
      <div className="admin-card players-pick">
        {(!striker || !nonStriker) && cur.legal + inningsBalls.length > 0 && <p className="hint full">{cur.wickets > 0 && inningsBalls[inningsBalls.length - 1]?.wicket_type ? "Wicket! Choose the new batter." : "Choose both batters."}</p>}
        <label>On strike<select value={striker} onChange={e => setStriker(e.target.value)}><option value="">Select batter</option>{availableBatters.map(p => <option key={p.id} value={p.id} disabled={p.id === nonStriker}>{p.name}</option>)}</select></label>
        <button className="icon-btn swap" aria-label="Swap strike" title="Swap strike" onClick={() => { setStriker(nonStriker); setNonStriker(striker) }}><ArrowLeftRight size={16}/></button>
        <label>Non-striker<select value={nonStriker} onChange={e => setNonStriker(e.target.value)}><option value="">Select batter</option>{availableBatters.map(p => <option key={p.id} value={p.id} disabled={p.id === striker}>{p.name}</option>)}</select></label>
        <label className="full">Bowler{cur.legal % 6 === 0 && cur.legal > 0 && !bowler && <em className="hint"> — new over, pick bowler</em>}<select value={bowler} onChange={e => setBowler(e.target.value)}><option value="">Select bowler</option>{fieldingSquad.map(p => { const used = bowlerLegal(p.id); const full = used >= bowlerMax; return <option key={p.id} value={p.id} disabled={full || p.id === previousOverBowler}>{p.name} · {overs(used)} ov{full ? " (max)" : p.id === previousOverBowler ? " (bowled last over)" : ""}</option> })}</select></label>
      </div>

      <div className="admin-card">
        <div className="chip-row" role="radiogroup" aria-label="Delivery type">{EXTRAS.map(([v, l]) => <button key={v} role="radio" aria-checked={extra === v} className={`chip ${extra === v ? "on" : ""}`} onClick={() => { setExtra(v); if (wicket && !WICKETS_FOR[v].includes(wicket)) { setWicket(WICKETS_FOR[v][0]); if (STRIKER_ONLY.includes(WICKETS_FOR[v][0])) setOutId(striker) } }}>{l}</button>)}
          <button className={`chip wicket ${wicket ? "on" : ""}`} aria-pressed={!!wicket} onClick={() => { setWicket(wicket ? null : WICKETS_FOR[extra][0]); setOutId(wicket ? "" : striker) }}>Wicket</button>
        </div>
        {wicket && <div className="form-grid wicket-grid">
          <label>How out<select value={wicket} onChange={e => { const w = e.target.value as WicketType; setWicket(w); if (STRIKER_ONLY.includes(w)) setOutId(striker) }}>{WICKETS.filter(([v]) => WICKETS_FOR[extra].includes(v)).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>Batter out<select value={outId} onChange={e => setOutId(e.target.value)}><option value="">Select</option>{[striker, nonStriker].filter(Boolean).map(id => <option key={id} value={id} disabled={STRIKER_ONLY.includes(wicket) && id !== striker}>{players.find(p => p.id === id)?.name}{id === striker ? " (striker)" : " (non-striker)"}</option>)}</select></label>
          {needFielder && <label>{wicket === "stumped" ? "Keeper" : wicket === "caught" ? "Caught by (catch point)" : "Fielder (optional)"}<select value={fielder} onChange={e => setFielder(e.target.value)}><option value="">Select</option>{fieldingSquad.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        </div>}
        <div className="score-hint">{extra === "wide" ? "Wide: 1 run added automatically. Tap extra runs taken (usually 0)." : extra === "noball" ? "No-ball: 1 run added automatically. Tap runs scored off the bat." : extra === "bye" || extra === "legbye" ? "Tap runs taken as byes." : wicket ? "Tap runs completed before the wicket (usually 0)." : "Tap runs scored off the bat."}</div>
        <div className="run-pad">{[0, 1, 2, 3, 4, 5, 6].map(n => <button key={n} disabled={busy} className={n === 4 || n === 6 ? "boundary" : ""} onClick={() => record(n)}>{n}</button>)}</div>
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

    {isAdmin && <button className="btn-ghost danger-text" onClick={finishMatch} disabled={busy}><Trophy size={15}/> End match now & save result</button>}
  </div>
}
