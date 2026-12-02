"use client"

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react"
import { CalendarPlus, Check, ChevronDown, KeyRound, Pencil, Plus, Trash2, UserPlus, Users, X } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { teamColor } from "@/lib/tournament-data"

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string; is_captain: boolean; is_vice_captain: boolean }
type Match = {
  id: string; team_a: string; team_b: string; scheduled_at: string; overs: number; max_overs_per_bowler: number
  stage: "league" | "semi" | "final"; status: "upcoming" | "live" | "completed"
  toss_winner: string | null; batting_first: string | null; winner_team_id: string | null; result_note: string | null
  umpire?: string | null; tie_resolution?: "shared" | "super_over" | null
}
type Profile = { id: string; name: string; role: "admin" | "referee" }
type UserRow = { id: string; email: string | null; name: string | null; role: string | null }
type Section = "Teams" | "Matches" | "Users"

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

export default function AdminPanel({ onChanged }: { onChanged: () => void }) {
  const [section, setSection] = useState<Section>("Teams")
  const [teams, setTeams] = useState<Team[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [matches, setMatches] = useState<Match[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [assignments, setAssignments] = useState<{ match_id: string; referee_id: string }[]>([])
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!supabase) return
    const [t, p, m, pr, mr] = await Promise.all([
      supabase.from("teams").select("id,name,short_name").order("name"),
      supabase.from("players").select("id,team_id,name,is_captain,is_vice_captain").order("name"),
      supabase.from("matches").select("*").order("scheduled_at"),
      supabase.from("profiles").select("id,name,role").order("name"),
      supabase.from("match_referees").select("match_id,referee_id"),
    ])
    const err = [t, p, m, pr, mr].find(r => r.error)?.error
    if (err) setMessage({ kind: "error", text: err.message })
    setTeams((t.data ?? []) as Team[]); setPlayers((p.data ?? []) as Player[]); setMatches((m.data ?? []) as Match[])
    setProfiles((pr.data ?? []) as Profile[]); setAssignments(mr.data ?? [])
  }, [])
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
    <div className="admin-tabs" role="tablist">
      {(["Teams", "Matches", "Users"] as Section[]).map(s => <button key={s} role="tab" aria-selected={section === s} className={section === s ? "active" : ""} onClick={() => { setSection(s); setMessage(null) }}>{s}</button>)}
    </div>
    {message && <div className={`admin-msg ${message.kind}`}><span>{message.text}</span><button onClick={() => setMessage(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    {section === "Teams" && <TeamsSection teams={teams} players={players} busy={busy} run={run}/>}
    {section === "Matches" && <MatchesSection teams={teams} matches={matches} referees={referees} assignments={assignments} teamName={teamName} busy={busy} run={run}/>}
    {section === "Users" && <UsersSection profiles={profiles} busy={busy} run={run}/>}
  </div>
}

type RunFn = (label: string, action: () => PromiseLike<{ error: { message: string } | null } | void>) => Promise<boolean>

/* ---------------- Teams & players ---------------- */
function TeamsSection({ teams, players, busy, run }: { teams: Team[]; players: Player[]; busy: boolean; run: RunFn }) {
  const [name, setName] = useState("")
  const [short, setShort] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const [editTeam, setEditTeam] = useState<{ id: string; name: string; short: string } | null>(null)
  const [newPlayer, setNewPlayer] = useState("")
  const [editPlayer, setEditPlayer] = useState<{ id: string; name: string } | null>(null)

  const addTeam = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await run(`Team “${name.trim()}” added`, () => supabase!.from("teams").insert({ name: name.trim(), short_name: short.trim().toUpperCase() }))
    if (ok) { setName(""); setShort("") }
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
      </div>
      <button className="btn-primary" disabled={busy}>Add team</button>
    </form>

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
                  <span className="grow"><b>{t.name}</b><small>{squad.length} players · Captain: {squad.find(p => p.is_captain)?.name ?? "not set"}</small></span>
                  <ChevronDown size={18} className={isOpen ? "rot" : ""}/>
                </button>
                <button className="icon-btn" onClick={() => setEditTeam({ id: t.id, name: t.name, short: t.short_name })} aria-label={`Edit ${t.name}`}><Pencil size={16}/></button>
                <button className="icon-btn danger" disabled={busy} onClick={() => confirm(`Delete ${t.name} and all its players? Teams that have matches cannot be deleted.`) && run(`${t.name} deleted`, () => supabase!.from("teams").delete().eq("id", t.id))} aria-label={`Delete ${t.name}`}><Trash2 size={16}/></button>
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
                    <select aria-label={`Role of ${p.name}`} value={p.is_captain ? "captain" : p.is_vice_captain ? "vice" : "none"} disabled={busy} onChange={e => setRole(p, e.target.value as "captain" | "vice" | "none")}>
                      <option value="none">Player</option><option value="captain">Captain</option><option value="vice">Vice-captain</option>
                    </select>
                    <button className="icon-btn" onClick={() => setEditPlayer({ id: p.id, name: p.name })} aria-label={`Rename ${p.name}`}><Pencil size={15}/></button>
                    <button className="icon-btn danger" disabled={busy} onClick={() => confirm(`Remove ${p.name}? Players who have batted or bowled cannot be removed.`) && run(`${p.name} removed`, () => supabase!.from("players").delete().eq("id", p.id))} aria-label={`Remove ${p.name}`}><Trash2 size={15}/></button>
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
type MatchForm = { id?: string; umpire: string; team_a: string; team_b: string; when: string; overs: number; max_overs_per_bowler: number; stage: Match["stage"]; status: Match["status"]; toss_winner: string; batting_first: string; winner_team_id: string; result_note: string; referees: string[] }
const emptyMatch = (): MatchForm => ({ umpire: "", team_a: "", team_b: "", when: "", overs: 16, max_overs_per_bowler: 4, stage: "league", status: "upcoming", toss_winner: "", batting_first: "", winner_team_id: "", result_note: "", referees: [] })

function MatchesSection({ teams, matches, referees, assignments, teamName, busy, run }: { teams: Team[]; matches: Match[]; referees: Profile[]; assignments: { match_id: string; referee_id: string }[]; teamName: (id: string | null) => string; busy: boolean; run: RunFn }) {
  const [form, setForm] = useState<MatchForm | null>(null)
  const set = <K extends keyof MatchForm>(k: K, v: MatchForm[K]) => setForm(f => f ? { ...f, [k]: v } : f)
  const matchTeams = useMemo(() => teams.filter(t => form && (t.id === form.team_a || t.id === form.team_b)), [teams, form])

  const edit = (m: Match) => setForm({
    id: m.id, umpire: m.umpire ?? "", team_a: m.team_a, team_b: m.team_b, when: toLocalInput(m.scheduled_at), overs: m.overs, max_overs_per_bowler: m.max_overs_per_bowler,
    stage: m.stage, status: m.status, toss_winner: m.toss_winner ?? "", batting_first: m.batting_first ?? "", winner_team_id: m.winner_team_id ?? "",
    result_note: m.result_note ?? "", referees: assignments.filter(a => a.match_id === m.id).map(a => a.referee_id),
  })

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!form) return
    if (form.team_a === form.team_b) return run("", async () => ({ error: { message: "Pick two different teams" } }))
    const row = {
      team_a: form.team_a, team_b: form.team_b, scheduled_at: new Date(form.when).toISOString(), overs: form.overs,
      max_overs_per_bowler: form.max_overs_per_bowler, stage: form.stage, status: form.status,
      toss_winner: form.toss_winner || null, batting_first: form.batting_first || null,
      winner_team_id: form.status === "completed" ? (form.winner_team_id || null) : null, result_note: form.result_note.trim() || null,
      ...(form.umpire.trim() || form.id ? { umpire: form.umpire.trim() || null } : {}),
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

    {form && <form className="admin-card admin-form" onSubmit={save}>
      <h3><CalendarPlus size={16}/> {form.id ? "Edit match" : "Schedule a match"}</h3>
      <div className="form-grid">
        <label>Team A<select required value={form.team_a} onChange={e => set("team_a", e.target.value)}><option value="">Select team</option>{teams.map(t => <option key={t.id} value={t.id} disabled={t.id === form.team_b}>{t.name}</option>)}</select></label>
        <label>Team B<select required value={form.team_b} onChange={e => set("team_b", e.target.value)}><option value="">Select team</option>{teams.map(t => <option key={t.id} value={t.id} disabled={t.id === form.team_a}>{t.name}</option>)}</select></label>
        <label>Date & time<input required type="datetime-local" value={form.when} onChange={e => set("when", e.target.value)}/></label>
        <label>Stage<select value={form.stage} onChange={e => set("stage", e.target.value as Match["stage"])}>{STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Overs per side<input required type="number" min={1} max={50} value={form.overs} onChange={e => set("overs", Number(e.target.value))}/></label>
        <label>Max overs per bowler<input required type="number" min={1} max={form.overs || 50} value={form.max_overs_per_bowler} onChange={e => set("max_overs_per_bowler", Number(e.target.value))}/></label>
        <label className="span-2">Umpire <span className="optional">(optional)</span><input value={form.umpire} maxLength={120} onChange={e => set("umpire", e.target.value)} placeholder="e.g. Rahul Patil, Sameer K"/></label>
      </div>

      <fieldset><legend>Referees (can score this match while it is live)</legend>
        {referees.length === 0 ? <p className="muted">No referee accounts yet. Add one in the Users tab.</p>
          : <div className="check-grid">{referees.map(r => <label key={r.id} className="check"><input type="checkbox" checked={form.referees.includes(r.id)} onChange={e => set("referees", e.target.checked ? [...form.referees, r.id] : form.referees.filter(x => x !== r.id))}/>{r.name}</label>)}</div>}
      </fieldset>

      {form.id && <fieldset><legend>Match day</legend><div className="form-grid">
        <label>Status<select value={form.status} onChange={e => set("status", e.target.value as Match["status"])}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Toss won by<select value={form.toss_winner} onChange={e => set("toss_winner", e.target.value)}><option value="">Not yet</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label>Batting first<select value={form.batting_first} onChange={e => set("batting_first", e.target.value)}><option value="">Not yet</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        {form.status === "completed" && <label>Winner<select value={form.winner_team_id} onChange={e => set("winner_team_id", e.target.value)}><option value="">Tie / no result (1 point each)</option>{matchTeams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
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
            <div className="match-meta"><span className={`status ${m.status === "completed" ? "result" : m.status}`}>{m.status === "live" && <i/>}{m.status === "completed" ? "RESULT" : m.status.toUpperCase()}</span><span>{formatWhen(m.scheduled_at)}</span><span>{STAGES.find(s => s[0] === m.stage)?.[1]} · {m.overs} ov</span></div>
            <b className="match-title">{teamName(m.team_a)} <span>vs</span> {teamName(m.team_b)}</b>
            <small className="muted">Referees: {refs.length ? refs.join(", ") : "none assigned"}{m.umpire ? ` · Umpire: ${m.umpire}` : ""}{m.tie_resolution === "super_over" ? " · Super over" : m.tie_resolution === "shared" ? " · Points shared" : ""}{m.result_note ? ` · ${m.result_note}` : ""}</small>
          </div>
          <div className="row-actions">
            <button className="icon-btn" onClick={() => { edit(m); window.scrollTo({ top: 0, behavior: "smooth" }) }} aria-label="Edit match"><Pencil size={16}/></button>
            <button className="icon-btn danger" disabled={busy} onClick={() => confirm(`Delete ${teamName(m.team_a)} vs ${teamName(m.team_b)}? All its scoring is deleted too.`) && run("Match deleted", () => supabase!.from("matches").delete().eq("id", m.id))} aria-label="Delete match"><Trash2 size={16}/></button>
          </div>
        </section>
      })}
    </div>
  </>
}

/* ---------------- Users ---------------- */
function UsersSection({ profiles, busy, run }: { profiles: Profile[]; busy: boolean; run: RunFn }) {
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
        <label>Role<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}><option value="referee">Referee — scores assigned matches</option><option value="admin">Admin — full control</option></select></label>
        <label>Email<input required type="email" autoComplete="off" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="name@company.com"/></label>
        <label>Password<input required type="text" minLength={6} autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder="At least 6 characters"/></label>
      </div>
      <button className="btn-primary" disabled={busy || !!serverError}>Create login</button>
    </form>

    <div className="admin-list">
      {rows.map(u => <section className="admin-card user-item" key={u.id}>
        <span className="avatar">{(u.name ?? u.email ?? "?").split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(s => s[0]!.toUpperCase()).join("")}</span>
        <span className="grow"><b>{u.name ?? "No profile"}{u.id === me && <em className="tag">You</em>}</b><small className="muted">{u.email ?? "Email hidden"}</small></span>
        <select aria-label="Role" value={u.role ?? ""} disabled={busy || u.id === me} onChange={e => {
          const role = e.target.value
          if (!role) return
          if (u.role) { run(`${u.name ?? u.email} is now ${role}`, () => supabase!.from("profiles").update({ role }).eq("id", u.id)); return }
          // First role for a dashboard-created login: ask for the name shown in the app.
          const suggested = u.name ?? (u.email ?? "").split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase())
          const name = prompt(`Display name for ${u.email ?? "this user"}:`, suggested)?.trim()
          if (!name) return
          run(`${name} is now ${role}`, () => supabase!.from("profiles").insert({ id: u.id, name, role }))
        }}>
          {!u.role && <option value="">No role</option>}<option value="referee">Referee</option><option value="admin">Admin</option>
        </select>
        {!serverError && <button className="icon-btn" disabled={busy} aria-label="Reset password" title="Reset password" onClick={() => {
          const pw = prompt(`New password for ${u.name ?? u.email} (min 6 characters):`)
          if (pw) call("Password changed", () => api("PATCH", { id: u.id, password: pw }))
        }}><KeyRound size={16}/></button>}
        {!serverError && u.id !== me && <button className="icon-btn danger" disabled={busy} aria-label="Delete user" onClick={() => confirm(`Delete the login for ${u.name ?? u.email}? They will no longer be able to sign in.`) && call("User deleted", () => api("DELETE", undefined, `?id=${u.id}`))}><Trash2 size={16}/></button>}
      </section>)}
      {rows.length === 0 && <p className="muted"><Users size={14}/> No users yet.</p>}
    </div>
  </>
}
