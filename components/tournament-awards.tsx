"use client"

import { useEffect, useState } from "react"
import { Award } from "lucide-react"
import { supabase } from "@/lib/supabase"
import Select from "@/components/ui-select"
import { chosenTournamentAwards } from "@/lib/tournament-data"

type Row = { player_id: string; player_name: string; team_name: string; [k: string]: unknown }
type Key = "batter" | "bowler" | "allRounder"

const oversOf = (balls: number) => `${Math.floor(balls / 6)}.${balls % 6}`

/**
 * Admin card: choose the tournament's top batter, top bowler and all-rounder shown on the Stats page.
 * "Automatic" keeps the leaderboard leader. Players are listed best first, from the same stats views as the leaderboards.
 */
export default function TournamentAwards({ tournamentId, name, onSaved }: { tournamentId: string; name: string; onSaved: () => void }) {
  const [lists, setLists] = useState<Record<Key, Row[]> | null>(null)
  const [pick, setPick] = useState<Record<Key, string>>({ batter: "", bowler: "", allRounder: "" })
  const [saved, setSaved] = useState<Record<Key, string>>({ batter: "", bowler: "", allRounder: "" })
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null)

  useEffect(() => {
    if (!supabase) return
    let alive = true
    setLists(null); setMessage(null)
    Promise.all([
      supabase.from("batting_stats").select("*").eq("tournament_id", tournamentId).order("runs", { ascending: false }).order("strike_rate", { ascending: false }),
      supabase.from("bowling_stats").select("*").eq("tournament_id", tournamentId).order("wickets", { ascending: false }).order("economy"),
      supabase.from("all_rounder_stats").select("*").eq("tournament_id", tournamentId).order("impact_score", { ascending: false }).order("runs", { ascending: false }),
      chosenTournamentAwards(tournamentId),
    ]).then(([bat, bowl, all, chosen]) => {
      if (!alive) return
      const err = bat.error ?? bowl.error ?? all.error
      if (err) { setMessage({ kind: "error", text: err.message }); return }
      setLists({ batter: bat.data ?? [], bowler: bowl.data ?? [], allRounder: all.data ?? [] })
      const p = { batter: chosen.batter ?? "", bowler: chosen.bowler ?? "", allRounder: chosen.allRounder ?? "" }
      setPick(p); setSaved(p); setMissing(!!chosen.missing)
    })
    return () => { alive = false }
  }, [tournamentId])

  const fields: { key: Key; label: string; ranked: (r: Row) => boolean; detail: (r: Row) => string }[] = [
    { key: "batter", label: "Top batter", ranked: r => Number(r.runs) > 0,
      detail: r => `${r.runs} runs (${r.balls_faced} balls) · HS ${r.highest_score} · SR ${Number(r.strike_rate).toFixed(1)}` },
    { key: "bowler", label: "Top bowler", ranked: r => Number(r.wickets) > 0,
      detail: r => `${r.wickets} wkts · ${oversOf(Number(r.legal_balls))} ov · Econ ${Number(r.economy).toFixed(2)}` },
    { key: "allRounder", label: "All-rounder", ranked: r => Number(r.impact_score) > 0,
      detail: r => `${r.impact_score} pts · ${r.runs} runs · ${r.wickets} wkts · ${r.catches} ct` },
  ]
  const changed = pick.batter !== saved.batter || pick.bowler !== saved.bowler || pick.allRounder !== saved.allRounder

  const save = async () => {
    if (!supabase) return
    setBusy(true); setMessage(null)
    const { error } = await supabase.from("tournaments")
      .update({ award_batter: pick.batter || null, award_bowler: pick.bowler || null, award_all_rounder: pick.allRounder || null }).eq("id", tournamentId)
    setBusy(false)
    if (error) {
      setMessage({ kind: "error", text: /award_/.test(error.message) ? "Run supabase/tournament-awards.sql in Supabase first — it adds the award columns." : error.message })
      return
    }
    setSaved(pick)
    setMessage({ kind: "ok", text: "Tournament awards saved — the Stats page now shows your choices." })
    onSaved()
  }

  return <section className="admin-card awards-step">
    <h3><Award size={17}/> Tournament awards · {name}</h3>
    <p className="muted">Choose who appears on the Stats page as Top batter, Top bowler and All-rounder. “Automatic” shows the leaderboard leader. Players are listed best first (★ = leader).</p>
    {missing && <div className="admin-msg error"><span>Run <code>supabase/tournament-awards.sql</code> in the Supabase SQL Editor first — it adds the award columns.</span></div>}
    {!lists && !message && <p className="muted">Loading players…</p>}
    {lists && <div className="form-grid">
      {fields.map(f => {
        const rows = lists[f.key]
        const top = rows.find(f.ranked)
        return <label key={f.key}>{f.label}<Select value={pick[f.key]} disabled={busy || missing} onChange={e => setPick({ ...pick, [f.key]: e.target.value })}>
          <option value="">Automatic{top ? ` — ${top.player_name}` : ""}</option>
          {rows.map(r => <option key={r.player_id} value={r.player_id}>{r === top ? "★ " : ""}{r.player_name} ({r.team_name}) — {f.ranked(r) ? f.detail(r) : "no stats yet"}</option>)}
        </Select></label>
      })}
    </div>}
    {message && <div className={`admin-msg ${message.kind}`}><span>{message.text}</span></div>}
    {lists && <div className="form-actions awards-actions">
      <button type="button" className="btn-ghost" disabled={busy || missing || (!pick.batter && !pick.bowler && !pick.allRounder)}
        onClick={() => setPick({ batter: "", bowler: "", allRounder: "" })}>Reset to automatic</button>
      <span className="grow"/>
      <button type="button" className="btn-primary" disabled={busy || missing || !changed} onClick={save}>Save awards</button>
    </div>}
  </section>
}
