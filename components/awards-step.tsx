"use client"

import { useState } from "react"
import { Award } from "lucide-react"
import { supabase } from "@/lib/supabase"
import Select from "@/components/ui-select"
import { battingText, bowlingText, performance, rankBatters, rankBowlers, rankForPotm, type PlayerLine } from "@/lib/match-awards"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string }

/**
 * Shown to admins right after a result is saved: choose player of the match, best batter and best bowler.
 * Optional — "Skip" leaves them unchosen (hidden from viewers) and they can be set later in Manage tournament → Matches.
 */
export default function AwardsStep({ matchId, title, winnerTeamId, teams, players, lines, onDone }: {
  matchId: string; title: string; winnerTeamId: string | null
  teams: Team[]; players: Player[]; lines: PlayerLine[]
  onDone: (message: string | null) => void
}) {
  const [pick, setPick] = useState({ potm: "", bat: "", bowl: "" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const short = (teamId: string) => teams.find(t => t.id === teamId)?.short_name ?? ""
  const teamIds = teams.map(t => t.id)

  const fields = [
    { key: "potm" as const, label: "Player of the match", ranked: rankForPotm(lines, winnerTeamId), detail: (l: PlayerLine) => `${performance(l)} · ${l.points} pts`, none: "no runs or wickets" },
    { key: "bat" as const, label: "Best batter", ranked: rankBatters(lines), detail: battingText, none: "did not bat" },
    { key: "bowl" as const, label: "Best bowler", ranked: rankBowlers(lines), detail: bowlingText, none: "did not bowl" },
  ]
  const useSuggested = () => setPick({ potm: fields[0].ranked[0]?.id ?? "", bat: fields[1].ranked[0]?.id ?? "", bowl: fields[2].ranked[0]?.id ?? "" })

  const save = async () => {
    if (!supabase) return
    setBusy(true); setError(null)
    const { error } = await supabase.from("matches")
      .update({ player_of_match: pick.potm || null, best_batter: pick.bat || null, best_bowler: pick.bowl || null }).eq("id", matchId)
    setBusy(false)
    if (error) { setError(/player_of_match|best_batter|best_bowler/.test(error.message) ? "Run the latest supabase/automation.sql in Supabase first — it adds the award columns." : error.message); return }
    const n = [pick.potm, pick.bat, pick.bowl].filter(Boolean).length
    onDone(n ? `Awards saved — viewers can now see ${n === 3 ? "all three" : n === 1 ? "it" : "them"}.` : null)
  }

  return <section className="admin-card awards-step">
    <h3><Award size={17}/> Match awards <span className="optional">(optional)</span></h3>
    <p className="muted">{title}. Choose now, or skip and set them later in Manage tournament → Matches. Viewers only see awards you choose. Players are listed most deserving first (★ = suggested).</p>
    <div className="form-grid">
      {fields.map(f => {
        const rest = players.filter(p => teamIds.includes(p.team_id) && !f.ranked.some(r => r.id === p.id))
        return <label key={f.key}>{f.label}<Select value={pick[f.key]} onChange={e => setPick({ ...pick, [f.key]: e.target.value })}>
          <option value="">Not chosen</option>
          {f.ranked.map((l, i) => <option key={l.id} value={l.id}>{i === 0 ? "★ " : ""}{l.name} ({short(l.team_id)}) — {f.detail(l)}</option>)}
          {rest.map(p => <option key={p.id} value={p.id}>{p.name} ({short(p.team_id)}) — {f.none}</option>)}
        </Select></label>
      })}
    </div>
    {error && <div className="admin-msg error"><span>{error}</span></div>}
    <div className="form-actions awards-actions">
      <button type="button" className="btn-ghost" disabled={busy} onClick={useSuggested}>★ Use suggested</button>
      <span className="grow"/>
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => onDone(null)}>Skip — choose later</button>
      <button type="button" className="btn-primary" disabled={busy || (!pick.potm && !pick.bat && !pick.bowl)} onClick={save}>Save awards</button>
    </div>
  </section>
}
