"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Award, Download, Share2, X } from "lucide-react"
import { renderScorecard, shareOrDownload } from "@/lib/scorecard-image"
import { chosenAwards, oversText, performance, playerLines } from "@/lib/match-awards"
import { supabase } from "@/lib/supabase"
import { coalesce, isDelayed, teamColor, useNow } from "@/lib/tournament-data"
import { ballDescription, ballLabel, creaseAfter } from "@/lib/ball-label"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string; is_captain: boolean; is_vice_captain: boolean }
type Match = { id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; stage: string; status: "upcoming" | "live" | "completed"; toss_winner: string | null; batting_first: string | null; winner_team_id: string | null; result_note: string | null; umpire?: string | null; tie_resolution?: string | null; player_of_match?: string | null; best_batter?: string | null; best_bowler?: string | null }
type Inn = number // 1, 2 main innings; super over k = 2k+1 and 2k+2
type Ball = { id: number; innings: Inn; over_no: number; ball_no: number; striker_id: string; non_striker_id: string; bowler_id: string; runs_off_bat: number; extra_type: string; extra_runs: number; wicket_type: string | null; player_out_id: string | null; fielder_id: string | null }
type View = "Scorecard" | "Squads" | "Overs"

const legal = (b: Ball) => b.extra_type !== "wide" && b.extra_type !== "noball" && b.extra_type !== "retired"
const ov = (n: number) => `${Math.floor(n / 6)}.${n % 6}`
const label = ballLabel

/** The two batters at the crease after the last delivery of `list` (one innings). */
const crease = (list: Ball[]) => creaseAfter(list[list.length - 1], list.filter(legal).length)

const Bat = ({ title }: { title: string }) => <span className="mc-bat" title={title} aria-label={title}>🏏</span>

export default function MatchCentre({ matchId, onClose }: { matchId: string; onClose: () => void }) {
  const [match, setMatch] = useState<Match | null>(null)
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [balls, setBalls] = useState<Ball[]>([])
  const [view, setView] = useState<View | null>(null)
  const [innings, setInnings] = useState<Inn | null>(null)
  const [error, setError] = useState<string | null>(null)
  const now = useNow()
  const [imgBusy, setImgBusy] = useState<null | "share" | "download">(null)
  const [imgMsg, setImgMsg] = useState<string | null>(null)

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
    // a ball fires several changes (insert, renumbering, result refresh): reload once
    const reload = coalesce(load, 350)
    const wake = () => { if (document.visibilityState === "visible") reload() }
    document.addEventListener("visibilitychange", wake)
    const ch = supabase.channel(`centre-${matchId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "balls", filter: `match_id=eq.${matchId}` }, reload)
      .on("postgres_changes", { event: "*", schema: "public", table: "matches", filter: `id=eq.${matchId}` }, reload)
      .subscribe()
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    window.addEventListener("keydown", esc)
    document.body.style.overflow = "hidden"
    return () => { reload.cancel(); document.removeEventListener("visibilitychange", wake); supabase!.removeChannel(ch); window.removeEventListener("keydown", esc); document.body.style.overflow = "" }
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
    const last = list[list.length - 1]
    const atCrease = last ? [last.striker_id, last.non_striker_id].filter(id => id !== last.player_out_id) : []
    const now = crease(list)
    for (const b of list) for (const id of [b.striker_id, b.non_striker_id]) if (!order.includes(id)) order.push(id)
    const batting = order.map(id => {
      const faced = list.filter(b => b.striker_id === id)
      const out = list.find(b => b.player_out_id === id)
      const runs = faced.reduce((s, b) => s + b.runs_off_bat, 0)
      const bf = faced.filter(b => b.extra_type !== "wide" && b.extra_type !== "retired").length
      let how = "not out"
      if (out) {
        const bw = name(out.bowler_id), f = name(out.fielder_id)
        how = ({ bowled: `b ${bw}`, caught: out.fielder_id === out.bowler_id ? `c & b ${bw}` : `c ${f} b ${bw}`, lbw: `lbw b ${bw}`, run_out: out.fielder_id ? `run out (${f})` : "run out", stumped: `st ${f} b ${bw}`, hit_wicket: `hit wicket b ${bw}`, retired_out: "(retired out)", obstructing_field: "obstructing the field" } as Record<string, string>)[out.wicket_type!] ?? out.wicket_type!
      }
      // not out but no longer at the crease = retired hurt (they may come back)
      else if (!atCrease.includes(id)) how = "(retired hurt)"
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
    return { batting, bowling, extras, yetToBat, overs, last, now }
  }, [balls, shownInnings, players, name, match]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Shell onClose={onClose}><p className="muted">{error}</p></Shell>
  if (!match) return <Shell onClose={onClose}><p className="muted">Loading match…</p></Shell>

  const t1 = totals(1), t2 = totals(2)
  // latest super over (the one that decides)
  const soA = 2 * soCount + 1, soB = soA + 1, t3 = totals(soA), t4 = totals(soB)
  const scoreFor = (teamId: string) => { const i = battingIn(1) === teamId ? t1 : battingIn(2) === teamId ? t2 : null; return i && i.any ? `${i.runs}/${i.wkts}` : "—" }
  const oversFor = (teamId: string) => { const i = battingIn(1) === teamId ? t1 : battingIn(2) === teamId ? t2 : null; return i && i.any ? `${ov(i.legal)} ov` : "" }
  const soName = `Super over${soCount > 1 ? ` ${soCount}` : ""}`
  const needLine = (who: string | undefined, need: number, left: number) => need <= 0 ? `${who} have reached the target`
    : `${who} need ${need} run${need === 1 ? "" : "s"} from ${left} ball${left === 1 ? "" : "s"}${left > 0 ? ` · RRR ${(need * 6 / left).toFixed(2)}` : ""}`
  const chaseInfo = match.status !== "live" ? null
    : soCount > 0 && t4.any ? `${soName}: ${needLine(team(battingIn(soB))?.name, t3.runs + 1 - t4.runs, Math.max(0, 6 - t4.legal))}`
    : soCount > 0 && t3.any ? `${soName}: ${team(battingIn(soA))?.name} batting · ${t3.runs}/${t3.wkts} (${ov(t3.legal)})`
    : soCount > 0 ? `${soName} about to start`
    : t2.any ? needLine(team(battingIn(2))?.name, t1.runs + 1 - t2.runs, Math.max(0, match.overs * 6 - t2.legal))
    : t1.any ? `${team(battingIn(1))?.name} batting · CRR ${t1.legal ? (t1.runs * 6 / t1.legal).toFixed(2) : "0.00"}` : null
  // the innings being played right now (live matches only)
  const liveInn = currentInnings
  const lt = totals(liveInn)
  const quota = liveInn > 2 ? 6 : match.overs * 6
  const allOut = liveInn > 2 ? 2 : Math.max(players.filter(p => p.team_id === battingIn(liveInn)).length - 1, 1)
  const target = liveInn % 2 === 0 ? totals(liveInn - 1).runs + 1 : Infinity
  const inningsOpen = match.status === "live" && lt.any && lt.legal < quota && lt.wkts < allOut && lt.runs < target
  const liveList = balls.filter(b => b.innings === liveInn)
  const liveNow = crease(liveList)
  const overDone = lt.legal % 6 === 0
  const thisOver = overDone ? [] : liveList.filter(b => b.over_no === Math.floor(lt.legal / 6))
  const ballsLeftInOver = overDone ? 6 : 6 - (lt.legal % 6)
  const delayed = isDelayed(match.status, match.scheduled_at, now)
  const status = match.status === "completed" ? "RESULT" : delayed ? "DELAYED" : match.status.toUpperCase()

  /** Builds the scorecard image and shares it (phones) or downloads it. */
  const makeImage = async (share: boolean) => {
    setImgBusy(share ? "share" : "download"); setImgMsg(null)
    try {
      const { potm, bat, bowl } = chosenAwards(playerLines(balls, players), players, { potm: match.player_of_match, bat: match.best_batter, bowl: match.best_bowler })
      const sn = (id: string) => team(id)?.short_name ?? ""
      const awards = [
        potm && { label: "Player of the match", name: potm.name, detail: [sn(potm.team_id), performance(potm)].filter(Boolean).join(" · ") },
        bat && { label: "Best batter", name: bat.name, detail: [sn(bat.team_id), bat.balls || bat.runs ? `${bat.runs}${bat.out ? "" : "*"} (${bat.balls})` : ""].filter(Boolean).join(" · ") },
        bowl && { label: "Best bowler", name: bowl.name, detail: [sn(bowl.team_id), bowl.legal ? `${bowl.wickets}/${bowl.conceded} (${oversText(bowl.legal)} ov)` : ""].filter(Boolean).join(" · ") },
      ].filter(Boolean) as { label: string; name: string; detail: string }[]
      const blob = await renderScorecard({
        title: `${team(match.team_a)?.name} vs ${team(match.team_b)?.name}`,
        when: `${new Date(match.scheduled_at).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · ${match.overs} overs`,
        umpire: match.umpire, result: match.result_note ?? chaseInfo ?? (match.status === "live" ? "Match in progress" : ""),
        teams, players, balls, battingIn, superOvers: soCount, awards,
      })
      const file = `${team(match.team_a)?.short_name ?? "A"}-vs-${team(match.team_b)?.short_name ?? "B"}-summary.png`.replace(/\s+/g, "")
      const how = await shareOrDownload(blob, file, `${team(match.team_a)?.name} vs ${team(match.team_b)?.name}`, share)
      setImgMsg(how === "shared" ? "Shared." : how === "downloaded" ? `Saved as ${file}` : null)
    } catch (e) { setImgMsg(e instanceof Error ? e.message : "Could not create the image.") }
    finally { setImgBusy(null) }
  }

  return <Shell onClose={onClose}>
    <div className="mc-meta"><span className={`status ${status.toLowerCase()}`}>{status === "LIVE" && <i/>}{status}</span><span>{new Date(match.scheduled_at).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {match.overs} overs</span>{match.umpire && <span>Umpire: {match.umpire}</span>}</div>
    <div className="mc-teams">{[match.team_a, match.team_b].map((id, i) => { const t = team(id); const c = teamColor(t?.short_name ?? "", i); return <div className="mc-team" key={id}>
      <span className="team-mark mark-lg" style={{ backgroundColor: `${c}18`, color: c }}>{t?.short_name}</span>
      <span className="grow"><b>{t?.name}</b>{match.winner_team_id === id && <small className="mc-win">Winner</small>}</span>
      <span className="mc-score"><strong>{scoreFor(id)}</strong><small>{oversFor(id)}</small></span>
    </div> })}</div>
    <p className="mc-note">{(match.status === "live" ? null : match.result_note) ?? chaseInfo ?? (match.toss_winner ? `${team(match.toss_winner)?.name} won the toss · ${team(match.batting_first)?.name} bat first` : match.status === "upcoming" ? (delayed ? "Delayed — the start time has passed; waiting for the toss." : "Squads below. Scores appear here live once the match starts.") : "Match in progress")}</p>
    {hasSuperOver && Array.from({ length: soCount }, (_, k) => k + 1).filter(k => totals(2 * k + 1).any).map(k => { const a = totals(2 * k + 1), b = totals(2 * k + 2); return <p className="mc-super" key={k}><b>Super over{soCount > 1 ? ` ${k}` : ""}</b> {team(battingIn(2 * k + 1))?.short_name} {a.runs}/{a.wkts} ({ov(a.legal)}) · {team(battingIn(2 * k + 2))?.short_name} {b.any ? `${b.runs}/${b.wkts} (${ov(b.legal)})` : "yet to bat"}{b.any && a.runs === b.runs && k < soCount ? " · tied" : ""}</p> })}
    {inningsOpen && <div className="mc-now">
      <p><b>At the crease:</b> {liveNow.striker ? <span className="mc-striker"><Bat title="On strike"/>{name(liveNow.striker)}*</span> : <em>new batter</em>}{" & "}{liveNow.nonStriker ? name(liveNow.nonStriker) : <em>new batter</em>}{!overDone && liveList.length > 0 && <> · <b>Bowling:</b> {name(liveList[liveList.length - 1].bowler_id)}</>}</p>
      <p className="mc-over"><b>{overDone ? `Over ${lt.legal / 6 + 1} next` : `This over (${Math.floor(lt.legal / 6) + 1})`}:</b>
        {thisOver.map(b => <span key={b.id} className={`ball-chip ${b.wicket_type ? "is-w" : b.runs_off_bat >= 4 ? "is-b" : ""}`} title={ballDescription(b)}>{label(b)}</span>)}
        {Array.from({ length: ballsLeftInOver }, (_, i) => <span key={`e${i}`} className="ball-chip is-empty" aria-hidden="true"/>)}
        <span className="mc-left">{ballsLeftInOver} ball{ballsLeftInOver === 1 ? "" : "s"} left in over{quota - lt.legal > ballsLeftInOver ? ` · ${quota - lt.legal} left in innings` : ""}</span></p>
    </div>}

    {inningsOpen && allOut > 1 && lt.wkts === allOut - 1 && <div className="last-wkt"><span className="last-wkt-warn">Last wicket</span><span>{team(battingIn(liveInn))?.name ?? "The batting side"} — last pair at the crease. The next wicket ends the innings.</span></div>}

    {match.status === "completed" && (match.player_of_match || match.best_batter || match.best_bowler) && (() => {
      // only what the admin has chosen is shown
      const lines = playerLines(balls, players)
      const { potm, bat, bowl } = chosenAwards(lines, players, { potm: match.player_of_match, bat: match.best_batter, bowl: match.best_bowler })
      const short = (id: string) => team(id)?.short_name ?? ""
      return <div className="mc-awards">
        {potm && <div className="mc-award potm">
          <span className="mc-award-icon"><Award size={18}/></span>
          <small>Player of the match</small>
          <b>{potm.name}</b><em>{short(potm.team_id)}{performance(potm) ? ` · ${performance(potm)}` : ""}</em>
        </div>}
        {bat && <div className="mc-award bat">
          <span className="mc-award-icon">🏏</span>
          <small>Best batter</small>
          <b>{bat.name}</b><em>{short(bat.team_id)}{bat.balls || bat.runs ? <> · <strong>{bat.runs}{bat.out ? "" : "*"}</strong> ({bat.balls}){bat.fours || bat.sixes ? ` · ${bat.fours}×4 ${bat.sixes}×6` : ""}</> : null}</em>
        </div>}
        {bowl && <div className="mc-award bowl">
          <span className="mc-award-icon">🎯</span>
          <small>Best bowler</small>
          <b>{bowl.name}</b><em>{short(bowl.team_id)}{bowl.legal ? <> · <strong>{bowl.wickets}/{bowl.conceded}</strong> ({oversText(bowl.legal)} ov)</> : null}</em>
        </div>}
      </div>
    })()}

    {balls.length > 0 && <div className="mc-share">
      <button className="btn-ghost" disabled={!!imgBusy} onClick={() => makeImage(false)}><Download size={15}/> {imgBusy === "download" ? "Creating…" : "Download image"}</button>
      <button className="btn-primary" disabled={!!imgBusy} onClick={() => makeImage(true)}><Share2 size={15}/> {imgBusy === "share" ? "Creating…" : "Share summary"}</button>
      {imgMsg && <small className="muted">{imgMsg}</small>}
    </div>}

    <div className="admin-tabs mc-tabs">{(["Scorecard", "Squads", "Overs"] as View[]).map(v => <button key={v} className={shownView === v ? "active" : ""} onClick={() => setView(v)}>{v}</button>)}</div>

    {shownView !== "Squads" && t1.any && <div className="innings-switch">{[1, 2, ...Array.from({ length: soCount * 2 }, (_, k) => k + 3)].map(i => <button key={i} disabled={!totals(i).any} className={shownInnings === i ? "active" : ""} onClick={() => setInnings(i)}>{team(battingIn(i))?.short_name ?? ""} {i > 2 ? `SO${soCount > 1 ? Math.floor((i - 1) / 2) : ""}` : "innings"}</button>)}</div>}

    {shownView === "Squads" && <div className="mc-squads">{[match.team_a, match.team_b].map(id => <div className="admin-card" key={id}>
      <h3>{team(id)?.name}<small>{players.filter(p => p.team_id === id).length} players</small></h3>
      {players.filter(p => p.team_id === id).sort((a, b) => Number(b.is_captain) - Number(a.is_captain) || Number(b.is_vice_captain) - Number(a.is_vice_captain)).map(p => <div className="mc-player" key={p.id}>{p.name}{p.is_captain && <em className="tag">C</em>}{p.is_vice_captain && <em className="tag vc">VC</em>}</div>)}
      {players.every(p => p.team_id !== id) && <p className="muted">No players listed.</p>}
    </div>)}</div>}


    {shownView === "Scorecard" && (!t1.any ? <p className="muted">No balls bowled yet.</p> : <>
      <div className="admin-card mc-table">
        <div className="mc-row mc-head"><span>Batter</span><span>R</span><span>B</span><span>4s</span><span>6s</span><span>SR</span></div>
        {card.batting.map(r => { const onField = inningsOpen && shownInnings === liveInn && (r.id === card.now.striker || r.id === card.now.nonStriker); return <div className={`mc-row ${onField ? "mc-batting" : ""}`} key={r.id}><span><b>{onField && r.id === card.now.striker && <Bat title="On strike"/>}{name(r.id)}{onField && r.id === card.now.striker ? "*" : ""}</b><small>{r.how}</small></span><span><b>{r.runs}</b></span><span>{r.bf}</span><span>{r.fours}</span><span>{r.sixes}</span><span>{r.bf ? (r.runs * 100 / r.bf).toFixed(0) : "0"}</span></div> })}
        <div className="mc-foot">Extras {card.extras.wd + card.extras.nb + card.extras.b + card.extras.lb} <small>(wd {card.extras.wd}, nb {card.extras.nb}, b {card.extras.b}, lb {card.extras.lb})</small></div>
        <div className="mc-foot"><b>Total {totals(shownInnings).runs}/{totals(shownInnings).wkts}</b> <small>({ov(totals(shownInnings).legal)} overs)</small></div>
        {card.yetToBat.length > 0 && <div className="mc-foot"><small>Yet to bat: {card.yetToBat.map(p => p.name).join(", ")}</small></div>}
      </div>
      <div className="admin-card mc-table">
        <div className="mc-row mc-head bowl"><span>Bowler</span><span>O</span><span>R</span><span>W</span><span>Econ</span></div>
        {card.bowling.map(r => <div className="mc-row bowl" key={r.id}><span><b>{name(r.id)}</b></span><span>{r.overs}</span><span>{r.runs}</span><span><b>{r.wk}</b></span><span>{r.econ}</span></div>)}
      </div>
    </>)}

    {shownView === "Overs" && <div className="admin-card score">{card.overs.length === 0 ? <p className="muted">No balls bowled yet.</p> : card.overs.map(([o, list]) => <div className="over-line mc-over-line" key={o}>
      <span className="over-no">Over {Number(o) + 1}<small>{name(list[0].bowler_id)}</small></span>
      <span className="mc-over-runs">{(() => { const r = list.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0); const w = list.filter(b => b.wicket_type && b.extra_type !== "retired").length; return <>{r} run{r === 1 ? "" : "s"}{w > 0 && <em>{w} wkt{w === 1 ? "" : "s"}</em>}</> })()}</span>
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
