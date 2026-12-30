"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import type { Bracket } from "@/lib/knockout"
import { battingText, bowlingText, performance, playerLines, rankBatters, rankBowlers, rankForPotm, type AwardBall, type PlayerLine } from "@/lib/match-awards"
import Select from "@/components/ui-select"
import ActivityLog from "@/components/activity-log"
import TournamentAwards from "@/components/tournament-awards"
import { Award, CalendarPlus, Check, Network, ChevronDown, Eye, EyeOff, Star, KeyRound, Pencil, Plus, Trash2, Trophy, UserPlus, Users, X } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { isDelayed, teamColor, type Tournament } from "@/lib/tournament-data"
import { useDialog } from "@/components/dialog"

type Team = { id: string; name: string; short_name: string; group_name?: string | null; qualified?: boolean }
type Player = { id: string; team_id: string; name: string; is_captain: boolean; is_vice_captain: boolean }
type Match = {
  id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; max_overs_per_bowler: number
  stage: "league" | "semi" | "final"; status: "upcoming" | "live" | "completed"
  toss_winner: string | null; batting_first: string | null; winner_team_id: string | null; result_note: string | null
  umpire?: string | null; tie_resolution?: "shared" | "super_over" | null; player_of_match?: string | null; best_batter?: string | null; best_bowler?: string | null
}
type Profile = { id: string; name: string; role: "admin" | "referee" }
type UserRow = { id: string; email: string | null; name: string | null; role: string | null }
type Section = "Tournaments" | "Teams" | "Matches" | "Users" | "Log"

const STAGES = [["league", "League"], ["semi", "Semi-final"], ["final", "Final"]] as const
const STATUSES = [["upcoming", "Upcoming"], ["live", "Live"], ["completed", "Completed"]] as const

function toLocalInput(iso: string) {
  const d = new Date(iso)
  const off = d.getTimezoneOffset() * 60000
  return new Date(d.getTime() - off).toISOString().slice(0, 16)
}
function formatWhen(iso: string) {
  return new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })
}
async function accessToken() {
  const { data } = await supabase!.auth.getSession()
  return data.session?.access_token ?? ""
}

export default function AdminPanel({ onChanged, tournamentId, tournaments, onTournamentsChanged, onSelectTournament, bracket }: {
  /** Knockout bracket from the current standings (for the "schedule semi-final / final" shortcuts). */
  bracket?: Bracket | { unsupported: string } | null
  onChanged: () => void; tournamentId: string | null; tournaments: Tournament[]
  onTournamentsChanged: () => Promise<void> | void; onSelectTournament: (id: string) => void
}) {
  const [section, setSection] = useState<Section>(tournaments.length ? "Teams" : "Tournaments")
  const current = tournaments.find(t => t.id === tournamentId) ?? null
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [matches, setMatches] = useState<Match[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [assignments, setAssignments] = useState<{ match_id: string; referee_id: string }[]>([])
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    if (!supabase) return
    // tournaments exist but none chosen yet: wait, never list every tournament's teams together
    if (tournaments.length > 0 && !tournamentId) return
    const seq = ++loadSeq.current
    const scoped = (q: any) => (tournamentId ? q.eq("tournament_id", tournamentId) : q) // eslint-disable-line @typescript-eslint/no-explicit-any
    let [t, p, m, pr, mr] = await Promise.all([
      scoped(supabase.from("teams").select("id,name,short_name,group_name,qualified").order("name")),
      supabase.from("players").select("id,team_id,name,is_captain,is_vice_captain").order("name"),
      scoped(supabase.from("matches").select("*").order("scheduled_at")),
      supabase.from("profiles").select("id,name,role").order("name"),
      supabase.from("match_referees").select("match_id,referee_id"),
    ])
    // older database: drop the newest team columns one at a time (never lose the groups because "qualified" is missing)
    if (t.error && /qualified/.test(t.error.message)) t = await scoped(supabase.from("teams").select("id,name,short_name,group_name").order("name"))
    if (t.error && /group_name/.test(t.error.message)) t = await scoped(supabase.from("teams").select("id,name,short_name").order("name"))
    if ([t, m].some(r => r.error && /tournament_id/.test(r.error.message))) {
      // automation.sql not run yet: no tournament column, show everything
      ;[t, m] = await Promise.all([supabase.from("teams").select("id,name,short_name").order("name"), supabase.from("matches").select("*").order("scheduled_at")])
    }
    if (seq !== loadSeq.current) return // a newer load has started (tournament switched)
    const err = [t, p, m, pr, mr].find(r => r.error)?.error
    if (err) setMessage({ kind: "error", text: err.message })
    setTeams((t.data ?? []) as Team[]); setPlayers((p.data ?? []) as Player[]); setMatches((m.data ?? []) as Match[])
    setProfiles((pr.data ?? []) as Profile[]); setAssignments(mr.data ?? [])
  }, [tournamentId, tournaments.length])
  useEffect(() => { load() }, [load])

  /** Runs a write, shows the result, then reloads admin and public data. */
  const run = async (label: string, action: () => PromiseLike<{ error: { message: string } | null } | void>) => {
    setBusy(true); setMessage(null)
    try {
      const res = await action()
      if (res && res.error) throw new Error(res.error.message)
      setMessage({ kind: "ok", text: label })
      await load(); onChanged()
      return true
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) })
      return false
    } finally { setBusy(false) }
  }

  const teamName = (id: string | null) => teams.find(t => t.id === id)?.name ?? "—"
  const referees = profiles.filter(p => p.role === "referee")

  return <div className="admin">
    {(section === "Teams" || section === "Matches") && <div className="admin-scope"><Trophy size={15}/><span>{current ? <>Managing <b>{current.name}</b>{current.season ? ` · ${current.season}` : ""}. Switch tournament in the sidebar.</> : tournaments.length ? "Choose a tournament in the sidebar." : "Create a tournament first (Tournaments tab)."}</span></div>}
    <div className="admin-tabs five" role="tablist">
      {(["Tournaments", "Teams", "Matches", "Users", "Log"] as Section[]).map(s => <button key={s} role="tab" aria-selected={section === s} className={section === s ? "active" : ""} onClick={() => { setSection(s); setMessage(null) }}>{s}</button>)}
    </div>
    {message && <div className={`admin-msg ${message.kind}`}><span>{message.text}</span><button onClick={() => setMessage(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    {section === "Tournaments" && <TournamentsSection tournaments={tournaments} currentId={tournamentId} busy={busy} run={run} setBusy={setBusy} setMessage={setMessage} onTournamentsChanged={onTournamentsChanged} onSelect={onSelectTournament}/>}
    {section === "Tournaments" && current && <TournamentAwards key={current.id} tournamentId={current.id} name={current.name} onSaved={onChanged}/>}
    {section === "Teams" && <TeamsSection teams={teams} players={players} busy={busy || (tournaments.length > 0 && !tournamentId)} run={run} tournamentId={tournamentId}
      groups={current?.group_names ?? null} onGroupsChanged={async () => { await onTournamentsChanged(); await load(); onChanged() }}/>}
    {section === "Matches" && <MatchesSection bracket={bracket ?? null} knockout={current?.knockout ?? (current && "knockout" in current ? "auto" : undefined)}
      onKnockout={async v => { if (await run(v === "final" ? "Knockouts: top 2 go straight to the final" : v === "semis" ? "Knockouts: semi-finals, then the final" : "Knockout format: automatic", async () => {
        const r = await supabase!.from("tournaments").update({ knockout: v }).eq("id", tournamentId!)
        return r.error && /knockout/.test(r.error.message) ? { error: { message: "Run the latest supabase/automation.sql in Supabase first — it adds the knockout format." } } : r
      })) await onTournamentsChanged() }} tournamentId={tournamentId} teams={teams} players={players} matches={matches} referees={referees} assignments={assignments} teamName={teamName} busy={busy} run={run}/>}
    {section === "Users" && <UsersSection profiles={profiles} busy={busy} run={run}/>}
    {section === "Log" && <ActivityLog tournaments={tournaments} currentTournamentId={tournamentId}/>}
  </div>
}

type RunFn = (label: string, action: () => PromiseLike<{ error: { message: string } | null } | void>) => Promise<boolean>

/* ---------------- Tournaments ---------------- */
const T_STATUSES = [["upcoming", "Upcoming"], ["active", "Active"], ["completed", "Completed"]] as const

function TournamentsSection({ tournaments, currentId, busy, run, setBusy, setMessage, onTournamentsChanged, onSelect }: {
  tournaments: Tournament[]; currentId: string | null; busy: boolean; run: RunFn
  setBusy: (b: boolean) => void; setMessage: (m: { kind: "ok" | "error"; text: string } | null) => void
  onTournamentsChanged: () => Promise<void> | void; onSelect: (id: string) => void
}) {
  const dlg = useDialog()
  const [form, setForm] = useState({ name: "", season: "", status: "active", copyFrom: "", logo: "", hidden: false, format: "single" })
  const [edit, setEdit] = useState<{ id: string; name: string; season: string; logo: string } | null>(null)
  const validLogo = (u: string) => !u.trim() || /^https?:\/\/\S+$/i.test(u.trim())

  /** Creates the tournament and, if chosen, copies every team and player from another tournament. */
  const create = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setMessage(null)
    try {
      if (!validLogo(form.logo)) throw new Error("The logo must be a web address starting with http:// or https://")
      const { data: t, error } = await supabase!.from("tournaments")
        .insert({ name: form.name.trim(), season: form.season.trim() || null, status: form.status, ...(form.logo.trim() ? { logo_url: form.logo.trim() } : {}), ...(form.hidden ? { is_public: false } : {}), ...(form.format === "groups" ? { group_names: ["A", "B"] } : {}) }).select("id").single()
      if (error) throw new Error(/relation .*tournaments/.test(error.message) ? "Run supabase/automation.sql in Supabase first — it adds tournaments."
        : /group_names/.test(error.message) ? "Groups need the latest supabase/automation.sql — run it in Supabase, or choose “Single points table”." : error.message)
      let copied = ""
      if (form.copyFrom) {
        const { data: srcTeams, error: e1 } = await supabase!.from("teams").select("id,name,short_name").eq("tournament_id", form.copyFrom)
        if (e1) throw new Error(e1.message)
        if (srcTeams?.length) {
          const { data: newTeams, error: e2 } = await supabase!.from("teams")
            .insert(srcTeams.map(s => ({ name: s.name, short_name: s.short_name, tournament_id: t.id }))).select("id,name")
          if (e2) throw new Error(e2.message)
          const { data: srcPlayers, error: e3 } = await supabase!.from("players").select("team_id,name,is_captain,is_vice_captain").in("team_id", srcTeams.map(s => s.id))
          if (e3) throw new Error(e3.message)
          const newIdByName = new Map((newTeams ?? []).map(n => [n.name, n.id]))
          const oldNameById = new Map(srcTeams.map(s => [s.id, s.name]))
          const rows = (srcPlayers ?? []).map(p => ({ team_id: newIdByName.get(oldNameById.get(p.team_id)!)!, name: p.name, is_captain: p.is_captain, is_vice_captain: p.is_vice_captain }))
          if (rows.length) { const { error: e4 } = await supabase!.from("players").insert(rows); if (e4) throw new Error(e4.message) }
          copied = ` with ${srcTeams.length} teams and ${rows.length} players`
        }
      }
      setMessage({ kind: "ok", text: `Tournament “${form.name.trim()}” created${copied}. It is now selected — add teams and schedule matches.` })
      setForm({ name: "", season: "", status: "active", copyFrom: "", logo: "", hidden: false, format: "single" })
      await onTournamentsChanged(); onSelect(t.id)
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : String(err) })
    } finally { setBusy(false) }
  }

  const refresh = async () => { await onTournamentsChanged() }
  const needSql = (r: { error: { message: string } | null }) =>
    r.error && /is_public|is_featured/.test(r.error.message) ? { error: { message: "Run the latest supabase/automation.sql in Supabase first — it adds tournament visibility." } } : r
  const featured = tournaments.find(t => t.is_featured) ?? null
  const hiddenCount = tournaments.filter(t => t.is_public === false).length

  /** Makes this the tournament viewers see first (and makes sure it is visible). id null = no default. */
  const setDefault = async (id: string | null) => {
    const name = tournaments.find(t => t.id === id)?.name
    const ok = await run(id ? `${name} now opens first for everyone` : "No default tournament — viewers get the active one", async () => {
      const a = needSql(await supabase!.from("tournaments").update({ is_featured: false }).eq("is_featured", true))
      if (a.error || !id) return a
      return needSql(await supabase!.from("tournaments").update({ is_featured: true, is_public: true }).eq("id", id))
    })
    if (ok) await refresh()
  }
  /** Shows / hides the tournament bracket page for this tournament. */
  const setBracket = async (t: Tournament, on: boolean) => {
    const ok = await run(on ? `Bracket switched on for ${t.name}` : `Bracket switched off for ${t.name}`, async () => {
      const r = await supabase!.from("tournaments").update({ show_bracket: on }).eq("id", t.id)
      return r.error && /show_bracket/.test(r.error.message) ? { error: { message: "Run the latest supabase/automation.sql in Supabase first — it adds the bracket switch." } } : r
    })
    if (ok) await refresh()
  }
  const setVisible = async (t: Tournament, visible: boolean) => {
    if (!visible && !(await dlg.confirm({ title: `Hide “${t.name}”?`, message: "Viewers and referees will no longer see this tournament, its fixtures or scores in the tournament list. Admins still see it. You can make it visible again any time.", confirmLabel: "Hide tournament", tone: "danger" }))) return
    const ok = await run(visible ? `${t.name} is visible to everyone` : `${t.name} is hidden from viewers`, async () =>
      needSql(await supabase!.from("tournaments").update(visible ? { is_public: true } : { is_public: false, is_featured: false }).eq("id", t.id)))
    if (ok) await refresh()
  }

  return <>
    <section className="admin-card viewer-settings">
      <h3><Eye size={16}/> What everyone sees</h3>
      <p className="muted">Choose the tournament the live site opens with for viewers. Hidden tournaments are only visible to admins.</p>
      <label>Opens first for viewers
        <Select value={featured?.id ?? ""} disabled={busy || tournaments.length === 0} onChange={e => setDefault(e.target.value || null)}>
          <option value="">Automatic (the active tournament)</option>
          {tournaments.map(t => <option key={t.id} value={t.id}>{t.name}{t.season ? ` (${t.season})` : ""}{t.is_public === false ? " · hidden" : ""}</option>)}
        </Select>
      </label>
      <small className="muted">{tournaments.length - hiddenCount} visible · {hiddenCount} hidden. Viewers who already picked a tournament on their device keep their choice.</small>
    </section>

    <form className="admin-card admin-form" onSubmit={create}>
      <h3><Plus size={16}/> Create tournament</h3>
      <div className="form-grid">
        <label className="span-2">Tournament name<input required maxLength={80} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. BPHT Premier League 2026"/></label>
        <label>Season <span className="optional">(optional)</span><input maxLength={20} value={form.season} onChange={e => setForm({ ...form, season: e.target.value })} placeholder="2026"/></label>
        <label>Status<Select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>{T_STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        <label className="span-2">Logo image URL <span className="optional">(optional)</span><span className="logo-input">{form.logo.trim() && validLogo(form.logo) && <img src={form.logo.trim()} alt="Logo preview"/>}<input type="url" value={form.logo} onChange={e => setForm({ ...form, logo: e.target.value })} placeholder="https://…/logo.png"/></span></label>
        <label className="span-3">Copy teams & players from <span className="optional">(optional)</span><Select value={form.copyFrom} onChange={e => setForm({ ...form, copyFrom: e.target.value })}><option value="">Start empty</option>{tournaments.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>
        <label>Points table<Select value={form.format} onChange={e => setForm({ ...form, format: e.target.value })}>
          <option value="single">Single points table</option>
          <option value="groups">Two groups (Group A + Group B)</option>
        </Select></label>
        <label className="span-3 check-row"><input type="checkbox" checked={form.hidden} onChange={e => setForm({ ...form, hidden: e.target.checked })}/> Keep hidden from viewers until it is ready <span className="optional">(admins only)</span></label>
      </div>
      <button className="btn-primary" disabled={busy}>Create tournament</button>
    </form>

    <div className="admin-list">
      {tournaments.length === 0 && <p className="muted">No tournaments yet. Create the first one above.</p>}
      {tournaments.map(t => <section className={`admin-card tournament-item ${t.id === currentId ? "is-current" : ""}`} key={t.id}>
        {edit?.id === t.id
          ? <form className="inline-edit grow" onSubmit={async e => { e.preventDefault(); if (!validLogo(edit.logo)) { setMessage({ kind: "error", text: "The logo must be a web address starting with http:// or https://" }); return } if (await run("Tournament updated", () => supabase!.from("tournaments").update({ name: edit.name.trim(), season: edit.season.trim() || null, logo_url: edit.logo.trim() || null }).eq("id", t.id))) { setEdit(null); await refresh() } }}>
              <input required value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} aria-label="Tournament name"/>
              <input className="short-input" value={edit.season} onChange={e => setEdit({ ...edit, season: e.target.value })} aria-label="Season" placeholder="Season"/>
              <input type="url" value={edit.logo} onChange={e => setEdit({ ...edit, logo: e.target.value })} aria-label="Logo image URL" placeholder="Logo URL (optional)"/>
              <button className="icon-btn ok" disabled={busy} aria-label="Save"><Check size={16}/></button>
              <button type="button" className="icon-btn" onClick={() => setEdit(null)} aria-label="Cancel"><X size={16}/></button>
            </form>
          : <>
              {t.logo_url ? <img className="t-logo" src={t.logo_url} alt=""/> : <span className="t-logo t-logo-empty"><Trophy size={16}/></span>}
              <span className="grow"><b>{t.name}{t.id === currentId && <em className="tag">Selected</em>}{t.is_featured && <em className="tag tag-default">Default</em>}{t.is_public === false && <em className="tag tag-hidden">Hidden</em>}{t.show_bracket && <em className="tag tag-bracket">Bracket</em>}</b><small className="muted">{t.season ? `Season ${t.season} · ` : ""}created {new Date(t.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</small></span>
              <Select aria-label="Status" value={t.status} disabled={busy} onChange={async e => { if (await run(`${t.name} is now ${e.target.value}`, () => supabase!.from("tournaments").update({ status: e.target.value }).eq("id", t.id))) await refresh() }}>{T_STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
              <button className={`icon-btn ${t.is_featured ? "on" : ""}`} disabled={busy} onClick={() => setDefault(t.is_featured ? null : t.id)}
                aria-label={t.is_featured ? `Stop opening ${t.name} first` : `Open ${t.name} first for viewers`} title={t.is_featured ? "Default for viewers (tap to clear)" : "Make default for viewers"}><Star size={16} fill={t.is_featured ? "currentColor" : "none"}/></button>
              <button className={`icon-btn ${t.show_bracket ? "on-blue" : ""}`} disabled={busy} onClick={() => setBracket(t, !t.show_bracket)}
                aria-label={t.show_bracket ? `Hide the bracket of ${t.name}` : `Show a bracket for ${t.name}`} title={t.show_bracket ? "Bracket shown — tap to hide" : "Show the tournament bracket (semi-finals → final)"}><Network size={16}/></button>
              <button className="icon-btn" disabled={busy} onClick={() => setVisible(t, t.is_public === false)}
                aria-label={t.is_public === false ? `Show ${t.name} to everyone` : `Hide ${t.name} from viewers`} title={t.is_public === false ? "Hidden — tap to show to everyone" : "Visible to everyone — tap to hide"}>{t.is_public === false ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
              {t.id !== currentId && <button className="btn-ghost" onClick={() => onSelect(t.id)}>Open</button>}
              <button className="icon-btn" onClick={() => setEdit({ id: t.id, name: t.name, season: t.season ?? "", logo: t.logo_url ?? "" })} aria-label={`Edit ${t.name}`}><Pencil size={16}/></button>
              <button className="icon-btn danger" disabled={busy} aria-label={`Delete ${t.name}`} onClick={async () => {
                if (!(await dlg.confirm({ title: `Delete “${t.name}”?`, message: "Only an empty tournament (no teams and no matches) can be deleted. This cannot be undone.", confirmLabel: "Delete tournament", tone: "danger" }))) return
                const ok = await run(`${t.name} deleted`, async () => {
                  const r = await supabase!.from("tournaments").delete().eq("id", t.id)
                  return r.error && /foreign key|violates/i.test(r.error.message) ? { error: { message: `${t.name} still has teams or matches. Delete those first, or set it to Completed instead.` } } : r
                })
                if (ok) await refresh()
              }}><Trash2 size={16}/></button>
            </>}
      </section>)}
    </div>
  </>
}

/* ---------------- Teams & players ---------------- */
function TeamsSection({ teams, players, busy, run, tournamentId, groups, onGroupsChanged }: {
  teams: Team[]; players: Player[]; busy: boolean; run: RunFn; tournamentId: string | null
  /** null = the database has no groups yet (automation.sql not run) */
  groups: string[] | null; onGroupsChanged: () => Promise<void>
}) {
  const dlg = useDialog()
  const [newGroup, setNewGroup] = useState("")
  const [newTeamGroup, setNewTeamGroup] = useState("")
  const groupList = groups ?? []
  const saveGroups = (list: string[], label: string) => run(label, async () => {
    const r = await supabase!.from("tournaments").update({ group_names: list }).eq("id", tournamentId!)
    if (r.error && /group_names/.test(r.error.message)) return { error: { message: "Run the latest supabase/automation.sql in Supabase first — it adds groups." } }
    return r
  })
  const addGroup = async (e: FormEvent) => {
    e.preventDefault()
    const g = newGroup.trim().replace(/^group\s+/i, "")
    if (!g) return
    if (groupList.some(x => x.toLowerCase() === g.toLowerCase())) { await dlg.notice({ title: `Group ${g} already exists`, tone: "info" }); return }
    if (await saveGroups([...groupList, g], `Group ${g} created`)) { setNewGroup(""); await onGroupsChanged() }
  }
  const removeGroup = async (g: string) => {
    const inGroup = teams.filter(t => t.group_name === g)
    if (!(await dlg.confirm({ title: `Delete Group ${g}?`, message: inGroup.length ? `${inGroup.length} team${inGroup.length === 1 ? "" : "s"} in this group will have no group. Their matches and points are kept.` : "No teams are in this group.", confirmLabel: "Delete group", tone: "danger" }))) return
    const ok = await run(`Group ${g} deleted`, async () => {
      if (inGroup.length) { const r = await supabase!.from("teams").update({ group_name: null }).in("id", inGroup.map(t => t.id)); if (r.error) return r }
      return supabase!.from("tournaments").update({ group_names: groupList.filter(x => x !== g) }).eq("id", tournamentId!)
    })
    if (ok) await onGroupsChanged()
  }
  /** "Q" on the points table and bracket appears only after the admin marks the team. */
  const setQualified = async (t: Team, q: boolean) => {
    const ok = await run(q ? `${t.name} marked as qualified (Q)` : `${t.name} is no longer marked qualified`, async () => {
      const r = await supabase!.from("teams").update({ qualified: q }).eq("id", t.id)
      return r.error && /qualified/.test(r.error.message) ? { error: { message: "Run the latest supabase/automation.sql in Supabase first — it adds the qualified mark." } } : r
    })
    if (ok) await onGroupsChanged()
  }
  /** A team is in at most one group: changing it moves the team. */
  const setTeamGroup = async (t: Team, g: string) => {
    if (await run(g ? `${t.name} is now in Group ${g}` : `${t.name} removed from its group`, () => supabase!.from("teams").update({ group_name: g || null }).eq("id", t.id))) await onGroupsChanged()
  }
  const [name, setName] = useState("")
  const [short, setShort] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const [editTeam, setEditTeam] = useState<{ id: string; name: string; short: string } | null>(null)
  const [newPlayer, setNewPlayer] = useState("")
  const [editPlayer, setEditPlayer] = useState<{ id: string; name: string } | null>(null)

  const addTeam = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await run(`Team “${name.trim()}” added`, () => supabase!.from("teams").insert({ name: name.trim(), short_name: short.trim().toUpperCase(), ...(tournamentId ? { tournament_id: tournamentId } : {}), ...(newTeamGroup ? { group_name: newTeamGroup } : {}) }))
    if (ok) { setName(""); setShort(""); if (newTeamGroup) await onGroupsChanged() }
  }
  const setRole = (p: Player, role: "captain" | "vice" | "none") => run(`${p.name} updated`, async () => {
    // Only one captain and one vice-captain per team.
    if (role === "captain") { const r = await supabase!.from("players").update({ is_captain: false }).eq("team_id", p.team_id).neq("id", p.id); if (r.error) return r }
    if (role === "vice") { const r = await supabase!.from("players").update({ is_vice_captain: false }).eq("team_id", p.team_id).neq("id", p.id); if (r.error) return r }
    return supabase!.from("players").update({ is_captain: role === "captain", is_vice_captain: role === "vice" }).eq("id", p.id)
  })

  return <>
    <form className="admin-card admin-form" onSubmit={addTeam}>
      <h3><Plus size={16}/> Add team</h3>
      <div className="form-grid">
        <label className="span-2">Team name<input required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Finance"/></label>
        <label>Short name<input required maxLength={4} value={short} onChange={e => setShort(e.target.value)} placeholder="FIN"/></label>
        {groupList.length > 0 && <label>Group <span className="optional">(optional)</span><Select value={newTeamGroup} onChange={e => setNewTeamGroup(e.target.value)}><option value="">No group</option>{groupList.map(g => <option key={g} value={g}>Group {g}</option>)}</Select></label>}
      </div>
      <button className="btn-primary" disabled={busy}>Add team</button>
    </form>

    {groups !== null && tournamentId && <section className="admin-card groups-card">
      <h3><Users size={16}/> Groups <span className="optional">(optional)</span></h3>
      <p className="muted">Split the teams into groups, e.g. Group A and Group B. Each team plays in one group only. When a team qualifies for the semi-finals, tap its <b>Q</b> button — viewers see the Q only after you mark it.</p>
      <div className="group-chips">
        {groupList.length === 0 && <span className="muted">No groups yet — all teams are in one table.</span>}
        {groupList.map(g => <span className="group-chip" key={g}><b>Group {g}</b><small>{teams.filter(t => t.group_name === g).length} teams</small>
          <button type="button" className="icon-btn danger" disabled={busy} onClick={() => removeGroup(g)} aria-label={`Delete Group ${g}`}><X size={14}/></button></span>)}
      </div>
      <form className="inline-edit add-group" onSubmit={addGroup}>
        <input value={newGroup} maxLength={20} onChange={e => setNewGroup(e.target.value)} placeholder={`New group name, e.g. ${String.fromCharCode(65 + groupList.length)}`} aria-label="New group name"/>
        <button className="btn-primary" disabled={busy || !newGroup.trim()}><Plus size={15}/> Add group</button>
      </form>
    </section>}

    <div className="admin-list">
      {teams.map((t, i) => {
        const squad = players.filter(p => p.team_id === t.id)
        const isOpen = open === t.id
        return <section className="admin-card" key={t.id}>
          {editTeam?.id === t.id
            ? <form className="inline-edit" onSubmit={async e => { e.preventDefault(); if (await run("Team updated", () => supabase!.from("teams").update({ name: editTeam.name.trim(), short_name: editTeam.short.trim().toUpperCase() }).eq("id", t.id))) setEditTeam(null) }}>
                <input required value={editTeam.name} onChange={e => setEditTeam({ ...editTeam, name: e.target.value })} aria-label="Team name"/>
                <input required maxLength={4} className="short-input" value={editTeam.short} onChange={e => setEditTeam({ ...editTeam, short: e.target.value })} aria-label="Short name"/>
                <button className="icon-btn ok" disabled={busy} aria-label="Save"><Check size={16}/></button>
                <button type="button" className="icon-btn" onClick={() => setEditTeam(null)} aria-label="Cancel"><X size={16}/></button>
              </form>
            : <div className="admin-row-head">
                <button className="expand-btn" onClick={() => setOpen(isOpen ? null : t.id)} aria-expanded={isOpen}>
                  <span className="team-mark mark-md" style={{ backgroundColor: `${teamColor(t.short_name, i)}18`, color: teamColor(t.short_name, i) }}>{t.short_name}</span>
                  <span className="grow"><b>{t.name}</b><small>{t.group_name ? `Group ${t.group_name} · ` : ""}{t.qualified ? "Qualified · " : ""}{squad.length} players · Captain: {squad.find(p => p.is_captain)?.name ?? "not set"}</small></span>
                  <ChevronDown size={18} className={isOpen ? "rot" : ""}/>
                </button>
                {groupList.length > 0 && <Select className="team-group" aria-label={`Group of ${t.name}`} value={t.group_name ?? ""} disabled={busy} onChange={e => setTeamGroup(t, e.target.value)}>
                  <option value="">No group</option>{groupList.map(g => <option key={g} value={g}>Group {g}</option>)}
                </Select>}
                {groups !== null && <button type="button" className={`q-btn ${t.qualified ? "on" : ""}`} disabled={busy} onClick={() => setQualified(t, !t.qualified)}
                  title={t.qualified ? "Qualified — shows Q. Tap to remove." : "Mark as qualified for the knockouts (shows Q)"} aria-pressed={!!t.qualified}>Q</button>}
                <button className="icon-btn" onClick={() => setEditTeam({ id: t.id, name: t.name, short: t.short_name })} aria-label={`Edit ${t.name}`}><Pencil size={16}/></button>
                <button className="icon-btn danger" disabled={busy} onClick={async () => { if (await dlg.confirm({ title: `Delete ${t.name}?`, message: "The team and all its players are removed. Teams that already have matches cannot be deleted.", confirmLabel: "Delete team", tone: "danger" })) run(`${t.name} deleted`, () => supabase!.from("teams").delete().eq("id", t.id)) }} aria-label={`Delete ${t.name}`}><Trash2 size={16}/></button>
              </div>}

          {isOpen && <div className="squad">
            {squad.length === 0 && <p className="muted">No players yet.</p>}
            {squad.map(p => <div className="player-row" key={p.id}>
              {editPlayer?.id === p.id
                ? <form className="inline-edit grow" onSubmit={async e => { e.preventDefault(); if (await run("Player renamed", () => supabase!.from("players").update({ name: editPlayer.name.trim() }).eq("id", p.id))) setEditPlayer(null) }}>
                    <input required value={editPlayer.name} onChange={e => setEditPlayer({ ...editPlayer, name: e.target.value })} aria-label="Player name" autoFocus/>
                    <button className="icon-btn ok" disabled={busy} aria-label="Save"><Check size={16}/></button>
                    <button type="button" className="icon-btn" onClick={() => setEditPlayer(null)} aria-label="Cancel"><X size={16}/></button>
                  </form>
                : <>
                    <span className="grow player-name">{p.name}{p.is_captain && <em className="tag">C</em>}{p.is_vice_captain && <em className="tag vc">VC</em>}</span>
                    <Select aria-label={`Role of ${p.name}`} value={p.is_captain ? "captain" : p.is_vice_captain ? "vice" : "none"} disabled={busy} onChange={e => setRole(p, e.target.value as "captain" | "vice" | "none")}>
                      <option value="none">Player</option><option value="captain">Captain</option><option value="vice">Vice-captain</option>
                    </Select>
                    <button className="icon-btn" onClick={() => setEditPlayer({ id: p.id, name: p.name })} aria-label={`Rename ${p.name}`}><Pencil size={15}/></button>
                    <button className="icon-btn danger" disabled={busy} onClick={async () => { if (await dlg.confirm({ title: `Remove ${p.name}?`, message: "Players who have already batted, bowled or fielded in a match cannot be removed.", confirmLabel: "Remove player", tone: "danger" })) run(`${p.name} removed`, () => supabase!.from("players").delete().eq("id", p.id)) }} aria-label={`Remove ${p.name}`}><Trash2 size={15}/></button>
                  </>}
            </div>)}
            <form className="inline-edit add-player" onSubmit={async e => { e.preventDefault(); if (await run(`${newPlayer.trim()} added to ${t.name}`, () => supabase!.from("players").insert({ team_id: t.id, name: newPlayer.trim() }))) setNewPlayer("") }}>
              <input required value={newPlayer} onChange={e => setNewPlayer(e.target.value)} placeholder="New player name" aria-label="New player name"/>
              <button className="btn-primary" disabled={busy}><UserPlus size={15}/> Add</button>
            </form>
          </div>}
        </section>
      })}
    </div>
  </>
}

/* ---------------- Matches ---------------- */
type MatchForm = { id?: string; umpire: string; team_a: string; team_b: string; when: string; overs: number; max_overs_per_bowler: number; stage: Match["stage"]; status: Match["status"]; toss_winner: string; batting_first: string; winner_team_id: string; result_note: string; referees: string[]; potm: string; bestBat: string; bestBowl: string }
const emptyMatch = (): MatchForm => ({ umpire: "", team_a: "", team_b: "", when: "", overs: 8, max_overs_per_bowler: 2, stage: "league", status: "upcoming", toss_winner: "", batting_first: "", winner_team_id: "", result_note: "", referees: [], potm: "", bestBat: "", bestBowl: "" })

function MatchesSection({ bracket, knockout, onKnockout, tournamentId, teams, players, matches, referees, assignments, teamName, busy, run }: { bracket: Bracket | { unsupported: string } | null; knockout?: string; onKnockout: (v: string) => void; tournamentId: string | null; teams: Team[]; players: Player[]; matches: Match[]; referees: Profile[]; assignments: { match_id: string; referee_id: string }[]; teamName: (id: string | null) => string; busy: boolean; run: RunFn }) {
  const dlg = useDialog()
  const [form, setForm] = useState<MatchForm | null>(null)
  const set = <K extends keyof MatchForm>(k: K, v: MatchForm[K]) => setForm(f => f ? { ...f, [k]: v } : f)
  // balls of the match being edited, to rank players for the awards
  const [awardLines, setAwardLines] = useState<PlayerLine[]>([])
  useEffect(() => {
    if (!form?.id || form.status !== "completed") { setAwardLines([]); return }
    let cancelled = false
    supabase!.from("balls").select("innings,striker_id,bowler_id,runs_off_bat,extra_type,extra_runs,wicket_type,player_out_id,fielder_id").eq("match_id", form.id).order("id")
      .then(({ data }) => { if (!cancelled) setAwardLines(playerLines((data ?? []) as AwardBall[], players)) })
    return () => { cancelled = true }
  }, [form?.id, form?.status, players])
  const matchTeams = useMemo(() => teams.filter(t => form && (t.id === form.team_a || t.id === form.team_b)), [teams, form])

  const edit = (m: Match) => setForm({
    id: m.id, umpire: m.umpire ?? "", team_a: m.team_a, team_b: m.team_b, when: toLocalInput(m.scheduled_at), overs: m.overs, max_overs_per_bowler: m.max_overs_per_bowler,
    stage: m.stage, status: m.status, toss_winner: m.toss_winner ?? "", batting_first: m.batting_first ?? "", winner_team_id: m.winner_team_id ?? "",
    result_note: m.result_note ?? "", potm: m.player_of_match ?? "", bestBat: m.best_batter ?? "", bestBowl: m.best_bowler ?? "", referees: assignments.filter(a => a.match_id === m.id).map(a => a.referee_id),
  })

  // a quick double tap on "Schedule match" must not create the match twice
  const saving = useRef(false)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!form || saving.current) return
    saving.current = true
    try { await saveNow() } finally { saving.current = false }
  }
  const saveNow = async () => {
    if (!form) return
    if (form.team_a === form.team_b) return run("", async () => ({ error: { message: "Pick two different teams" } }))
    const row = {
      team_a: form.team_a, team_b: form.team_b, scheduled_at: new Date(form.when).toISOString(), overs: form.overs,
      max_overs_per_bowler: form.max_overs_per_bowler, stage: form.stage, status: form.status,
      toss_winner: form.toss_winner || null, batting_first: form.batting_first || null,
      winner_team_id: form.status === "completed" ? (form.winner_team_id || null) : null, result_note: form.result_note.trim() || null,
      ...(form.umpire.trim() || form.id ? { umpire: form.umpire.trim() || null } : {}),
      ...(tournamentId && !form.id ? { tournament_id: tournamentId } : {}),
      // player of the match only once the database has the column (automation.sql run)
      ...(form.id && matches.some(x => "player_of_match" in x) ? { player_of_match: form.status === "completed" ? (form.potm || null) : null } : {}),
      ...(form.id && matches.some(x => "best_batter" in x) ? { best_batter: form.status === "completed" ? (form.bestBat || null) : null, best_bowler: form.status === "completed" ? (form.bestBowl || null) : null } : {}),
    }
    const ok = await run(form.id ? "Match updated" : "Match scheduled", async () => {
      const res = form.id ? await supabase!.from("matches").update(row).eq("id", form.id).select("id").single() : await supabase!.from("matches").insert(row).select("id").single()
      if (res.error) return res
      const matchId = res.data.id as string
      const del = await supabase!.from("match_referees").delete().eq("match_id", matchId)
      if (del.error) return del
      if (form.referees.length) return supabase!.from("match_referees").insert(form.referees.map(referee_id => ({ match_id: matchId, referee_id })))
    })
    if (ok) setForm(null)
  }

  return <>
    {!form && <button className="btn-primary wide" onClick={() => setForm(emptyMatch())} disabled={teams.length < 2}><CalendarPlus size={16}/> Schedule a match</button>}

    {!form && bracket && !("unsupported" in bracket) && (() => {
      const idOf = (name: string | null) => teams.find(t => t.name === name)?.id ?? ""
      const ties = [...bracket.semis.map(t => ({ tie: t, stage: "semi" as const })), { tie: bracket.final, stage: "final" as const }]
      return <section className="admin-card ko-shortcuts">
        <div className="ko-head">
          <h3><Network size={16}/> Knockout shortcuts</h3>
          <label className="ko-format">Format<Select value={knockout ?? "auto"} disabled={busy || knockout === undefined} onChange={e => onKnockout(e.target.value)}
            title={knockout === undefined ? "Run the latest supabase/automation.sql to choose the format" : undefined}>
            <option value="auto">Automatic — {bracket.format === "final" ? "final only (fewer than 4 teams)" : "semi-finals + final"}</option>
            <option value="semis">Semi-finals, then final (top 4)</option>
            <option value="final">Final only (top 2)</option>
          </Select></label>
        </div>
        <p className="muted">{bracket.groupStageDone ? "All scheduled league matches are finished — schedule the knockouts with the qualified teams." : `${bracket.leagueLeft} league match${bracket.leagueLeft === 1 ? "" : "es"} left: teams shown are the current standings and may still change.`}</p>
        <div className="ko-list">{ties.map(({ tie, stage }) => {
          const a = idOf(tie.a.teamName), b = idOf(tie.b.teamName)
          return <div className="ko-row" key={tie.title}>
            <span className="grow"><b>{tie.title}</b><small>{tie.a.seed} {tie.a.teamName ?? "TBD"} vs {tie.b.seed} {tie.b.teamName ?? "TBD"}</small></span>
            {tie.fixture
              ? <span className="tag">Scheduled</span>
              : <button className="btn-ghost" disabled={!a || !b} title={!a || !b ? "Both teams are not known yet" : undefined}
                  onClick={() => { setForm({ ...emptyMatch(), team_a: a, team_b: b, stage }); window.scrollTo({ top: 0, behavior: "smooth" }) }}><CalendarPlus size={15}/> Schedule</button>}
          </div>
        })}</div>
      </section>
    })()}

    {form && <form className="admin-card admin-form" onSubmit={save}>
      <h3><CalendarPlus size={16}/> {form.id ? "Edit match" : "Schedule a match"}</h3>
      <div className="form-grid">
        <label>Team A<Select required value={form.team_a} onChange={e => set("team_a", e.target.value)}><option value="">Select team</option>{teams.map(t => <option key={t.id} value={t.id} disabled={t.id === form.team_b}>{t.name}</option>)}</Select></label>
        <label>Team B<Select required value={form.team_b} onChange={e => set("team_b", e.target.value)}><option value="">Select team</option>{teams.map(t => <option key={t.id} value={t.id} disabled={t.id === form.team_a}>{t.name}</option>)}</Select></label>
        <label>Date & time<input required type="datetime-local" value={form.when} onChange={e => set("when", e.target.value)}/></label>
        <label>Stage<Select value={form.stage} onChange={e => set("stage", e.target.value as Match["stage"])}>{STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        <label>Overs per side<input required type="number" min={1} max={50} value={form.overs} onChange={e => set("overs", Number(e.target.value))}/></label>
        <label>Max overs per bowler<input required type="number" min={1} max={form.overs || 50} value={form.max_overs_per_bowler} onChange={e => set("max_overs_per_bowler", Number(e.target.value))}/></label>
        <label className="span-2">Umpire <span className="optional">(optional)</span><input value={form.umpire} maxLength={120} onChange={e => set("umpire", e.target.value)} placeholder="e.g. Rahul Patil, Sameer K"/></label>
      </div>

      <fieldset><legend>Referees (can score this match while it is live)</legend>
        {referees.length === 0 ? <p className="muted">No referee accounts yet. Add one in the Users tab.</p>
          : <div className="check-grid">{referees.map(r => <label key={r.id} className="check"><input type="checkbox" checked={form.referees.includes(r.id)} onChange={e => set("referees", e.target.checked ? [...form.referees, r.id] : form.referees.filter(x => x !== r.id))}/>{r.name}</label>)}</div>}
      </fieldset>

      {form.id && <fieldset><legend>Match day</legend><div className="form-grid">
        <label>Status<Select value={form.status} onChange={e => set("status", e.target.value as Match["status"])}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        <label>Toss won by<Select value={form.toss_winner} onChange={e => set("toss_winner", e.target.value)}><option value="">Not yet</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>
        <label>Batting first<Select value={form.batting_first} onChange={e => set("batting_first", e.target.value)}><option value="">Not yet</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>
        {form.status === "completed" && <label>Winner<Select value={form.winner_team_id} onChange={e => set("winner_team_id", e.target.value)}><option value="">Tie / no result (1 point each)</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>}
        {form.status === "completed" && matches.some(x => "player_of_match" in x) && <>
          <p className="span-3 muted awards-note" id="match-awards">Match awards — viewers see them only after you choose. Players are listed <b>most deserving first</b> (★ = suggested).</p>
          {([["potm", "Player of the match"], ["bestBat", "Best batter"], ["bestBowl", "Best bowler"]] as const)
            .filter(([k]) => k === "potm" || matches.some(x => "best_batter" in x))
            .map(([k, label]) => {
              const ranked = k === "potm" ? rankForPotm(awardLines, form.winner_team_id || null) : k === "bestBat" ? rankBatters(awardLines) : rankBowlers(awardLines)
              const short = (teamId: string) => matchTeams.find(t => t.id === teamId)?.short_name ?? ""
              const detail = (l: PlayerLine) => k === "potm" ? `${performance(l)} · ${l.points} pts` : k === "bestBat" ? battingText(l) : bowlingText(l)
              const rest = matchTeams.flatMap(t => players.filter(p => p.team_id === t.id && !ranked.some(r => r.id === p.id)))
              return <label key={k}>{label}<Select value={form[k]} onChange={e => set(k, e.target.value)}>
                <option value="">Not chosen — hidden from viewers</option>
                {ranked.map((l, i) => <option key={l.id} value={l.id}>{i === 0 ? "★ " : ""}{l.name} ({short(l.team_id)}) — {detail(l)}</option>)}
                {rest.map(p => <option key={p.id} value={p.id}>{p.name} ({short(p.team_id)}) — {k === "bestBowl" ? "did not bowl" : k === "bestBat" ? "did not bat" : "no runs or wickets"}</option>)}
              </Select></label>
            })}
        </>}
        <label className="span-2">Result note<input value={form.result_note} onChange={e => set("result_note", e.target.value)} placeholder="e.g. Sales won by 17 runs"/></label>
      </div>{form.status === "live" && !form.batting_first && <p className="muted warn">Set “Batting first” before going live so scores are credited to the right team.</p>}</fieldset>}

      <div className="form-actions"><button type="button" className="btn-ghost" onClick={() => setForm(null)}>Cancel</button><button className="btn-primary" disabled={busy}>{form.id ? "Save changes" : "Schedule match"}</button></div>
    </form>}

    <div className="admin-list">
      {matches.length === 0 && !form && <p className="muted">No matches scheduled yet.</p>}
      {matches.map(m => {
        const refs = assignments.filter(a => a.match_id === m.id).map(a => referees.find(r => r.id === a.referee_id)?.name).filter(Boolean)
        return <section className="admin-card match-item" key={m.id}>
          <div className="grow">
            <div className="match-meta">{(() => { const d = isDelayed(m.status, m.scheduled_at); return <span className={`status ${m.status === "completed" ? "result" : d ? "delayed" : m.status}`}>{m.status === "live" && <i/>}{m.status === "completed" ? "RESULT" : d ? "DELAYED" : m.status.toUpperCase()}</span> })()}<span>{formatWhen(m.scheduled_at)}</span><span>{STAGES.find(s => s[0] === m.stage)?.[1]} · {m.overs} ov</span></div>
            <b className="match-title">{teamName(m.team_a)} <span>vs</span> {teamName(m.team_b)}</b>
            <small className="muted">Referees: {refs.length ? refs.join(", ") : "none assigned"}{m.umpire ? ` · Umpire: ${m.umpire}` : ""}{m.tie_resolution === "super_over" ? " · Super over" : m.tie_resolution === "shared" ? " · Points shared" : ""}{m.result_note ? ` · ${m.result_note}` : ""}</small>
            {m.status === "completed" && "player_of_match" in m && <small className={`award-status ${m.player_of_match || m.best_batter || m.best_bowler ? "done" : ""}`}>{(() => {
              const name = (id?: string | null) => players.find(p => p.id === id)?.name
              const chosen = [m.player_of_match && `POTM ${name(m.player_of_match)}`, m.best_batter && `Bat ${name(m.best_batter)}`, m.best_bowler && `Bowl ${name(m.best_bowler)}`].filter(Boolean)
              return chosen.length ? `🏆 ${chosen.join(" · ")}` : "🏆 Awards not chosen yet — hidden from viewers"
            })()}</small>}
          </div>
          <div className="row-actions">
            {m.status === "completed" && "player_of_match" in m && <button className={`icon-btn award-btn ${m.player_of_match || m.best_batter || m.best_bowler ? "on" : ""}`} title="Choose player of the match, best batter and best bowler"
              onClick={() => { edit(m); setTimeout(() => document.getElementById("match-awards")?.scrollIntoView({ behavior: "smooth", block: "center" }), 150) }} aria-label="Match awards"><Award size={16}/></button>}
            <button className="icon-btn" onClick={() => { edit(m); window.scrollTo({ top: 0, behavior: "smooth" }) }} aria-label="Edit match"><Pencil size={16}/></button>
            <button className="icon-btn danger" disabled={busy} onClick={async () => { if (await dlg.confirm({ title: `Delete ${teamName(m.team_a)} vs ${teamName(m.team_b)}?`, message: "The match and every ball scored in it are deleted, and the points table is recalculated. This cannot be undone.", confirmLabel: "Delete match", tone: "danger" })) run("Match deleted", async () => {
              const r = await supabase!.from("matches").delete().eq("id", m.id).select("id")
              if (r.error) return r
              return r.data?.length ? r : { error: { message: "The match was not deleted (no permission or it was already removed). Refresh and try again." } }
            }) }} aria-label="Delete match"><Trash2 size={16}/></button>
          </div>
        </section>
      })}
    </div>
  </>
}

/* ---------------- Users ---------------- */
function UsersSection({ profiles, busy, run }: { profiles: Profile[]; busy: boolean; run: RunFn }) {
  const dlg = useDialog()
  const [users, setUsers] = useState<UserRow[] | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "referee" })
  const [me, setMe] = useState<string | null>(null)

  const api = useCallback(async (method: string, body?: object, query = "") => {
    const res = await fetch(`/api/admin/users${query}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${await accessToken()}` }, body: body ? JSON.stringify(body) : undefined })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`)
    return json
  }, [])
  const loadUsers = useCallback(async () => {
    try { setUsers((await api("GET")).users); setServerError(null) }
    catch (e) {
      setServerError(e instanceof Error ? e.message : String(e))
      // No secret key: list logins through the admin-only database function (supabase/user-roles.sql),
      // so accounts created in the Supabase dashboard can still be given a role here.
      const { data, error } = await supabase!.rpc("admin_list_users")
      setUsers(error ? null : (data as UserRow[]))
    }
  }, [api])
  useEffect(() => { loadUsers(); supabase!.auth.getUser().then(({ data }) => setMe(data.user?.id ?? null)) }, [loadUsers, profiles])

  // Without the server key, fall back to profile names (no emails, no create/delete).
  const rows: UserRow[] = users ?? profiles.map(p => ({ id: p.id, email: null, name: p.name, role: p.role }))
  const call = (label: string, fn: () => Promise<unknown>) => run(label, async () => { await fn(); await loadUsers() })

  const create = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await call(`${form.role === "admin" ? "Admin" : "Referee"} ${form.name.trim()} can now sign in with ${form.email.trim()}`, () => api("POST", form))
    if (ok) setForm({ name: "", email: "", password: "", role: "referee" })
  }

  return <>
    {serverError && <div className="admin-msg error"><span><b>Creating logins here is off</b> (no <code>SUPABASE_SECRET_KEY</code> in .env.local). Create the login in Supabase → Authentication → Add user, then {users ? "give it a role below." : <>run <code>supabase/user-roles.sql</code> once so new logins appear below for a role.</>}</span></div>}
    {rows.some(u => !u.role) && <div className="admin-msg ok"><span><b>{rows.filter(u => !u.role).length} login(s) without a role.</b> Pick Referee or Admin in the dropdown — they can’t score until you do.</span></div>}

    <form className="admin-card admin-form" onSubmit={create}>
      <h3><UserPlus size={16}/> Add user</h3>
      <div className="form-grid">
        <label>Name<input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Full name"/></label>
        <label>Role<Select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}><option value="referee">Referee — scores assigned matches</option><option value="admin">Admin — full control</option></Select></label>
        <label>Email<input required type="email" autoComplete="off" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="name@company.com"/></label>
        <label>Password<input required type="text" minLength={6} autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder="At least 6 characters"/></label>
      </div>
      <button className="btn-primary" disabled={busy || !!serverError}>Create login</button>
    </form>

    <div className="admin-list">
      {rows.map(u => <section className="admin-card user-item" key={u.id}>
        <span className="avatar">{(u.name ?? u.email ?? "?").split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(s => s[0]!.toUpperCase()).join("")}</span>
        <span className="grow"><b>{u.name ?? "No profile"}{u.id === me && <em className="tag">You</em>}</b><small className="muted">{u.email ?? "Email hidden"}</small></span>
        <Select aria-label="Role" value={u.role ?? ""} disabled={busy || u.id === me} onChange={async e => {
          const role = e.target.value
          if (!role) return
          if (u.role) { run(`${u.name ?? u.email} is now ${role}`, () => supabase!.from("profiles").update({ role }).eq("id", u.id)); return }
          // First role for a dashboard-created login: ask for the name shown in the app.
          const suggested = u.name ?? (u.email ?? "").split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase())
          const name = await dlg.prompt({ title: `Give ${u.email ?? "this user"} a role`, message: `They will become ${role === "admin" ? "an admin" : "a referee"}. Enter the name shown in the app.`, label: "Display name", defaultValue: suggested, maxLength: 60, confirmLabel: `Make ${role}` })
          if (!name) return
          run(`${name} is now ${role}`, () => supabase!.from("profiles").insert({ id: u.id, name, role }))
        }}>
          {!u.role && <option value="">No role</option>}<option value="referee">Referee</option><option value="admin">Admin</option>
        </Select>
        {!serverError && <button className="icon-btn" disabled={busy} aria-label="Reset password" title="Reset password" onClick={async () => {
          const pw = await dlg.prompt({ title: `Reset password for ${u.name ?? u.email}`, message: "They will use this new password the next time they sign in. Share it with them privately.", label: "New password", inputType: "password", minLength: 6, confirmLabel: "Set password" })
          if (pw) call("Password changed", () => api("PATCH", { id: u.id, password: pw }))
        }}><KeyRound size={16}/></button>}
        {!serverError && u.id !== me && <button className="icon-btn danger" disabled={busy} aria-label="Delete user" onClick={async () => { if (await dlg.confirm({ title: `Delete the login for ${u.name ?? u.email}?`, message: "They will no longer be able to sign in. Matches they scored are kept.", confirmLabel: "Delete login", tone: "danger" })) call("User deleted", () => api("DELETE", undefined, `?id=${u.id}`)) }}><Trash2 size={16}/></button>}
      </section>)}
      {rows.length === 0 && <p className="muted"><Users size={14}/> No users yet.</p>}
    </div>
  </>
}
