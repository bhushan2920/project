"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { X } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { teamColor } from "@/lib/tournament-data"
import { ballDescription, ballLabel } from "@/lib/ball-label"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string; is_captain: boolean; is_vice_captain: boolean }
type Match = { id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; stage: string; status: "upcoming" | "live" | "completed"; toss_winner: string | null; batting_first: string | null; winner_team_id: string | null; result_note: string | null; umpire?: string | null; tie_resolution?: string | null }
type Inn = number // 1, 2 main innings; super over k = 2k+1 and 2k+2
type Ball = { id: number; innings: Inn; over_no: number; ball_no: number; striker_id: string; non_striker_id: string; bowler_id: string; runs_off_bat: number; extra_type: string; extra_runs: number; wicket_type: string | null; player_out_id: string | null; fielder_id: string | null }
type View = "Scorecard" | "Squads" | "Overs"

const legal = (b: Ball) => b.extra_type !== "wide" && b.extra_type !== "noball" && b.extra_type !== "retired"
const ov = (n: number) => `${Math.floor(n / 6)}.${n % 6}`
const label = ballLabel

export default function MatchCentre({ matchId, onClose }: { matchId: string; onClose: () => void }) {
  const [match, setMatch] = useState<Match | null>(null)
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [balls, setBalls] = useState<Ball[]>([])
  const [view, setView] = useState<View | null>(null)
  const [innings, setInnings] = useState<Inn | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    const [m, b] = await Promise.all([
      supabase.from("matches").select("*").eq("id", matchId).single(),
      supabase.from("balls").select("id,innings,over_no,ball_no,striker_id,non_striker_id,bowler_id,runs_off_bat,extra_type,extra_runs,wicket_type,player_out_id,fielder_id").eq("match_id", matchId).order("id"),
    ])
    if (m.error) { setError(m.error.message); return }
    const mt = m.data as Match
    const [t, p] = await Promise.all([
      supabase.from("teams").select("id,name,short_name").in("id", [mt.team_a, mt.team_b]),
      supabase.from("players").select("id,team_id,name,is_captain,is_vice_captain").in("team_id", [mt.team_a, mt.team_b]).order("name"),
    ])
    setMatch(mt); setBalls((b.data ?? []) as Ball[]); setTeams((t.data ?? []) as Team[]); setPlayers((p.data ?? []) as Player[])
  }, [matchId])

  useEffect(() => {
    load()
    if (!supabase) return
    const ch = supabase.channel(`centre-${matchId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "balls", filter: `match_id=eq.${matchId}` }, load)
      .on("postgres_changes", { event: "*", schema: "public", table: "matches", filter: `id=eq.${matchId}` }, load)
      .subscribe()
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    window.addEventListener("keydown", esc)
    document.body.style.overflow = "hidden"
    return () => { supabase!.removeChannel(ch); window.removeEventListener("keydown", esc); document.body.style.overflow = "" }
  }, [matchId, load, onClose])

  const name = useCallback((id: string | null) => players.find(p => p.id === id)?.name ?? "—", [players])
  const team = (id: string | null) => teams.find(t => t.id === id)
  // 1 and 4 = side that batted first; 2 and 3 = the other side (super over: side that batted 2nd goes first)
  // same rule as the database: super overs alternate which side bats first
  const battingIn = (i: Inn) => !match?.batting_first ? null : (i === 1 || (i > 2 && [1, 2].includes((i - 3) % 4))) ? match.batting_first : match.batting_first === match.team_a ? match.team_b : match.team_a
  const totals = (i: Inn) => { const l = balls.filter(b => b.innings === i); return { runs: l.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0), wkts: l.filter(b => b.wicket_type).length, legal: l.filter(legal).length, any: l.length > 0 } }
  const currentInnings = balls.reduce<number>((mx, b) => Math.max(mx, b.innings), 1) as Inn
  const hasSuperOver = balls.some(b => b.innings > 2) || match?.tie_resolution === "super_over"
  const maxInn = balls.reduce<number>((mx, b) => Math.max(mx, b.innings), 2)
  const soCount = Math.max(Math.ceil((maxInn - 2) / 2), match?.tie_resolution === "super_over" ? 1 : 0)
  const shownInnings = innings ?? currentInnings
  const shownView: View = view ?? (match?.status === "upcoming" || balls.length === 0 ? "Squads" : "Scorecard")

  const card = useMemo(() => {
    const list = balls.filter(b => b.innings === shownInnings)
    const order: string[] = []
    for (const b of list) for (const id of [b.striker_id, b.non_striker_id]) if (!order.includes(id)) order.push(id)
    const batting = order.map(id => {
      const faced = list.filter(b => b.striker_id === id)
      const out = list.find(b => b.player_out_id === id)
      const runs = faced.reduce((s, b) => s + b.runs_off_bat, 0)
      const bf = faced.filter(b => b.extra_type !== "wide" && b.extra_type !== "retired").length
      let how = "not out"
      if (out) {
        const bw = name(out.bowler_id), f = name(out.fielder_id)
        how = ({ bowled: `b ${bw}`, caught: out.fielder_id === out.bowler_id ? `c & b ${bw}` : `c ${f} b ${bw}`, lbw: `lbw b ${bw}`, run_out: out.fielder_id ? `run out (${f})` : "run out", stumped: `st ${f} b ${bw}`, hit_wicket: `hit wicket b ${bw}`, retired_out: "retired out", obstructing_field: "obstructing the field" } as Record<string, string>)[out.wicket_type!] ?? out.wicket_type!
      }
      return { id, runs, bf, fours: faced.filter(b => b.runs_off_bat === 4).length, sixes: faced.filter(b => b.runs_off_bat === 6).length, how, out: !!out }
    })
    const bowlers: string[] = []
    for (const b of list) if (!bowlers.includes(b.bowler_id)) bowlers.push(b.bowler_id)
    const bowling = bowlers.map(id => {
      const l = list.filter(b => b.bowler_id === id)
      const lg = l.filter(legal).length
      const runs = l.reduce((s, b) => s + b.runs_off_bat + (b.extra_type === "bye" || b.extra_type === "legbye" ? 0 : b.extra_runs), 0)
      const wk = l.filter(b => b.wicket_type && !["run_out", "retired_out", "obstructing_field"].includes(b.wicket_type)).length
      return { id, overs: ov(lg), runs, wk, econ: lg ? (runs / (lg / 6)).toFixed(2) : "0.00" }
    })
    const sum = (t: string) => list.filter(b => b.extra_type === t).reduce((s, b) => s + b.extra_runs, 0)
    const extras = { wd: sum("wide"), nb: sum("noball"), b: sum("bye"), lb: sum("legbye") }
    const bt = battingIn(shownInnings)
    const yetToBat = players.filter(p => p.team_id === bt && !order.includes(p.id))
    const overs = Object.entries(list.reduce<Record<number, Ball[]>>((a, b) => { (a[b.over_no] ??= []).push(b); return a }, {})).sort((a, b) => Number(b[0]) - Number(a[0]))
    return { batting, bowling, extras, yetToBat, overs, last: list[list.length - 1] }
  }, [balls, shownInnings, players, name, match]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Shell onClose={onClose}><p className="muted">{error}</p></Shell>
  if (!match) return <Shell onClose={onClose}><p className="muted">Loading match…</p></Shell>

  const t1 = totals(1), t2 = totals(2)
  // latest super over (the one that decides)
  const soA = 2 * soCount + 1, soB = soA + 1, t3 = totals(soA), t4 = totals(soB)
  const scoreFor = (teamId: string) => { const i = battingIn(1) === teamId ? t1 : battingIn(2) === teamId ? t2 : null; return i && i.any ? `${i.runs}/${i.wkts}` : "—" }
  const oversFor = (teamId: string) => { const i = battingIn(1) === teamId ? t1 : battingIn(2) === teamId ? t2 : null; return i && i.any ? `${ov(i.legal)} ov` : "" }
  const chaseInfo = match.status !== "live" ? null
    : t4.any ? `Super over${soCount > 1 ? ` ${soCount}` : ""}: ${team(battingIn(soB))?.name} need ${Math.max(0, t3.runs + 1 - t4.runs)} from ${Math.max(0, 6 - t4.legal)} balls`
    : hasSuperOver ? `Super over${soCount > 1 ? ` ${soCount}` : ""} in progress`
    : t2.any ? `${team(battingIn(2))?.name} need ${Math.max(0, t1.runs + 1 - t2.runs)} from ${Math.max(0, match.overs * 6 - t2.legal)} balls` : null
  const status = match.status === "completed" ? "RESULT" : match.status.toUpperCase()

  return <Shell onClose={onClose}>
    <div className="mc-meta"><span className={`status ${status.toLowerCase()}`}>{status === "LIVE" && <i/>}{status}</span><span>{new Date(match.scheduled_at).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {match.overs} overs</span>{match.umpire && <span>Umpire: {match.umpire}</span>}</div>
    <div className="mc-teams">{[match.team_a, match.team_b].map((id, i) => { const t = team(id); const c = teamColor(t?.short_name ?? "", i); return <div className="mc-team" key={id}>
      <span className="team-mark mark-lg" style={{ backgroundColor: `${c}18`, color: c }}>{t?.short_name}</span>
      <span className="grow"><b>{t?.name}</b>{match.winner_team_id === id && <small className="mc-win">Winner</small>}</span>
      <span className="mc-score"><strong>{scoreFor(id)}</strong><small>{oversFor(id)}</small></span>
    </div> })}</div>
    <p className="mc-note">{match.result_note ?? chaseInfo ?? (match.toss_winner ? `${team(match.toss_winner)?.name} won the toss · ${team(match.batting_first)?.name} bat first` : match.status === "upcoming" ? "Squads below. Scores appear here live once the match starts." : "Match in progress")}</p>
    {hasSuperOver && Array.from({ length: soCount }, (_, k) => k + 1).filter(k => totals(2 * k + 1).any).map(k => { const a = totals(2 * k + 1), b = totals(2 * k + 2); return <p className="mc-super" key={k}><b>Super over{soCount > 1 ? ` ${k}` : ""}</b> {team(battingIn(2 * k + 1))?.short_name} {a.runs}/{a.wkts} ({ov(a.legal)}) · {team(battingIn(2 * k + 2))?.short_name} {b.any ? `${b.runs}/${b.wkts} (${ov(b.legal)})` : "yet to bat"}{b.any && a.runs === b.runs && k < soCount ? " · tied" : ""}</p> })}
    {match.status === "live" && card.last && <p className="mc-now"><b>At the crease:</b> {name(card.last.striker_id)} & {name(card.last.non_striker_id)} · <b>Bowling:</b> {name(card.last.bowler_id)}</p>}

    <div className="admin-tabs mc-tabs">{(["Scorecard", "Squads", "Overs"] as View[]).map(v => <button key={v} className={shownView === v ? "active" : ""} onClick={() => setView(v)}>{v}</button>)}</div>

    {shownView !== "Squads" && t1.any && <div className="innings-switch">{[1, 2, ...Array.from({ length: soCount * 2 }, (_, k) => k + 3)].map(i => <button key={i} disabled={!totals(i).any} className={shownInnings === i ? "active" : ""} onClick={() => setInnings(i)}>{team(battingIn(i))?.short_name ?? ""} {i > 2 ? `SO${soCount > 1 ? Math.floor((i - 1) / 2) : ""}` : "innings"}</button>)}</div>}

    {shownView === "Squads" && <div className="mc-squads">{[match.team_a, match.team_b].map(id => <div className="admin-card" key={id}>
      <h3>{team(id)?.name}</h3>
      {players.filter(p => p.team_id === id).sort((a, b) => Number(b.is_captain) - Number(a.is_captain) || Number(b.is_vice_captain) - Number(a.is_vice_captain)).map(p => <div className="mc-player" key={p.id}>{p.name}{p.is_captain && <em className="tag">C</em>}{p.is_vice_captain && <em className="tag vc">VC</em>}</div>)}
      {players.every(p => p.team_id !== id) && <p className="muted">No players listed.</p>}
    </div>)}</div>}

    {shownView === "Scorecard" && (!t1.any ? <p className="muted">No balls bowled yet.</p> : <>
      <div className="admin-card mc-table">
        <div className="mc-row mc-head"><span>Batter</span><span>R</span><span>B</span><span>4s</span><span>6s</span><span>SR</span></div>
        {card.batting.map(r => <div className="mc-row" key={r.id}><span><b>{name(r.id)}{!r.out && "*"}</b><small>{r.how}</small></span><span><b>{r.runs}</b></span><span>{r.bf}</span><span>{r.fours}</span><span>{r.sixes}</span><span>{r.bf ? (r.runs * 100 / r.bf).toFixed(0) : "0"}</span></div>)}
        <div className="mc-foot">Extras {card.extras.wd + card.extras.nb + card.extras.b + card.extras.lb} <small>(wd {card.extras.wd}, nb {card.extras.nb}, b {card.extras.b}, lb {card.extras.lb})</small></div>
        <div className="mc-foot"><b>Total {totals(shownInnings).runs}/{totals(shownInnings).wkts}</b> <small>({ov(totals(shownInnings).legal)} overs)</small></div>
        {card.yetToBat.length > 0 && <div className="mc-foot"><small>Yet to bat: {card.yetToBat.map(p => p.name).join(", ")}</small></div>}
      </div>
      <div className="admin-card mc-table">
        <div className="mc-row mc-head bowl"><span>Bowler</span><span>O</span><span>R</span><span>W</span><span>Econ</span></div>
        {card.bowling.map(r => <div className="mc-row bowl" key={r.id}><span><b>{name(r.id)}</b></span><span>{r.overs}</span><span>{r.runs}</span><span><b>{r.wk}</b></span><span>{r.econ}</span></div>)}
      </div>
    </>)}

    {shownView === "Overs" && <div className="admin-card score">{card.overs.length === 0 ? <p className="muted">No balls bowled yet.</p> : card.overs.map(([o, list]) => <div className="over-line" key={o}>
      <span className="over-no">Over {Number(o) + 1}<small>{name(list[0].bowler_id)} · {list.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0)} runs</small></span>
      <div className="ball-chips">{list.map(b => <span key={b.id} className={`ball-chip ${b.wicket_type ? "is-w" : b.runs_off_bat >= 4 ? "is-b" : ""}`} title={`${ballDescription(b)}${b.wicket_type ? ` — ${name(b.player_out_id)} out${b.fielder_id ? `, ${name(b.fielder_id)}` : ""}` : ""}`}>{label(b)}</span>)}</div>
    </div>)}</div>}
  </Shell>
}

function Shell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return <div className="mc-backdrop" onClick={onClose}>
    <div className="mc-sheet" role="dialog" aria-modal="true" aria-label="Match centre" onClick={e => e.stopPropagation()}>
      <div className="mc-bar"><b>Match centre</b><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16}/></button></div>
      <div className="mc-body">{children}</div>
    </div>
  </div>
}
