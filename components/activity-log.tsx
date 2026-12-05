"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import Select from "@/components/ui-select"
import { ChevronDown, RefreshCw, Search } from "lucide-react"
import { supabase } from "@/lib/supabase"
import type { Tournament } from "@/lib/tournament-data"

type Entry = {
  id: number; at: string; actor_id: string | null; actor_name: string | null; actor_email: string | null
  action: "create" | "update" | "delete"; entity: string; record_id: string | null
  tournament_id: string | null; match_id: string | null; summary: string; changes: Record<string, unknown> | null
}

const ENTITIES: [string, string][] = [["", "Everything"], ["ball", "Scoring (balls)"], ["match", "Matches"], ["referee", "Referees"], ["team", "Teams"], ["player", "Players"], ["tournament", "Tournaments"], ["user", "Users"]]
const ACTIONS: [string, string][] = [["", "Any action"], ["create", "Created / scored"], ["update", "Changed"], ["delete", "Deleted"]]
const LIMIT = 1000

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return isoDay(d) }

/** Admin-only activity log: who created, changed or deleted what, and when. Filled by database triggers. */
export default function ActivityLog({ tournaments, currentTournamentId }: { tournaments: Tournament[]; currentTournamentId: string | null }) {
  const [from, setFrom] = useState(daysAgo(6))
  const [to, setTo] = useState(isoDay(new Date()))
  const [tournament, setTournament] = useState<string>(currentTournamentId ?? "")
  const [match, setMatch] = useState("")
  const [actor, setActor] = useState("")
  const [action, setAction] = useState("")
  const [entity, setEntity] = useState("")
  const [text, setText] = useState("")
  const [rows, setRows] = useState<Entry[]>([])
  const [matchNames, setMatchNames] = useState<Map<string, string>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)

  const load = useCallback(async () => {
    if (!supabase) return
    setLoading(true); setError(null)
    const start = new Date(`${from}T00:00:00`), end = new Date(`${to}T00:00:00`); end.setDate(end.getDate() + 1)
    let q = supabase.from("audit_log").select("*").gte("at", start.toISOString()).lt("at", end.toISOString()).order("at", { ascending: false }).limit(LIMIT)
    if (tournament) q = q.eq("tournament_id", tournament)
    if (match) q = q.eq("match_id", match)
    const { data, error } = await q
    setLoading(false)
    if (error) { setError(/audit_log/.test(error.message) ? "The activity log is not set up yet. Run supabase/automation.sql in the Supabase SQL editor." : error.message); setRows([]); return }
    setRows((data ?? []) as Entry[])
  }, [from, to, tournament, match])
  useEffect(() => { load() }, [load])

  // match names for the match filter: live matches from the database, deleted ones from their log entry
  useEffect(() => {
    if (!supabase) return
    let q = supabase.from("matches").select("id,scheduled_at,team_a,team_b").order("scheduled_at", { ascending: false })
    if (tournament) q = q.eq("tournament_id", tournament)
    Promise.all([q, supabase.from("teams").select("id,name")]).then(([m, t]) => {
      const team = new Map((t.data ?? []).map((x: { id: string; name: string }) => [x.id, x.name]))
      const names = new Map<string, string>()
      for (const x of (m.data ?? []) as { id: string; scheduled_at: string; team_a: string; team_b: string }[])
        names.set(x.id, `${team.get(x.team_a) ?? "?"} vs ${team.get(x.team_b) ?? "?"} · ${new Date(x.scheduled_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`)
      setMatchNames(names)
    })
  }, [tournament])
  const matchOptions = useMemo(() => {
    const opts = new Map(matchNames)
    for (const r of rows) if (r.match_id && !opts.has(r.match_id) && r.entity === "match") opts.set(r.match_id, `${r.summary.replace(/^(Created|Changed|Deleted) match /, "").replace(/ — .*$/, "")} (deleted)`)
    return [...opts.entries()]
  }, [matchNames, rows])

  const actors = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of rows) m.set(r.actor_id ?? "system", r.actor_name ?? r.actor_email ?? "Unknown")
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [rows])

  const shown = rows.filter(r =>
    (!actor || (r.actor_id ?? "system") === actor) && (!action || r.action === action) && (!entity || r.entity === entity)
    && (!text.trim() || `${r.summary} ${r.actor_name ?? ""} ${r.actor_email ?? ""}`.toLowerCase().includes(text.trim().toLowerCase())))
  const byDay = shown.reduce<[string, Entry[]][]>((acc, r) => {
    const day = new Date(r.at).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
    const last = acc[acc.length - 1]
    if (last && last[0] === day) last[1].push(r); else acc.push([day, [r]])
    return acc
  }, [])
  const tName = (id: string | null) => tournaments.find(t => t.id === id)?.name

  return <div className="log">
    <section className="admin-card log-filters">
      <div className="form-grid">
        <label>From<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)}/></label>
        <label>To<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)}/></label>
        <label>Tournament<Select value={tournament} onChange={e => { setTournament(e.target.value); setMatch("") }}><option value="">All tournaments</option>{tournaments.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></label>
        <label className="span-2">Match<Select value={match} onChange={e => setMatch(e.target.value)}><option value="">All matches</option>{matchOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Select></label>
        <label>Done by<Select value={actor} onChange={e => setActor(e.target.value)}><option value="">Everyone</option>{actors.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</Select></label>
        <label>Type<Select value={entity} onChange={e => setEntity(e.target.value)}>{ENTITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        <label>Action<Select value={action} onChange={e => setAction(e.target.value)}>{ACTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
        <label>Search<span className="log-search"><Search size={14}/><input value={text} onChange={e => setText(e.target.value)} placeholder="Player, team, user…"/></span></label>
      </div>
      <div className="log-quick">
        {([["Today", 0], ["7 days", 6], ["30 days", 29]] as [string, number][]).map(([l, n]) => <button key={l} type="button" className="chip" onClick={() => { setFrom(daysAgo(n)); setTo(isoDay(new Date())) }}>{l}</button>)}
        <button type="button" className="btn-ghost" onClick={load} disabled={loading}><RefreshCw size={14}/> Refresh</button>
        <span className="muted">{loading ? "Loading…" : `${shown.length} of ${rows.length} entries${rows.length === LIMIT ? " (latest 1000 — narrow the dates to see older)" : ""}`}</span>
      </div>
    </section>

    {error && <div className="admin-msg error"><span>{error}</span></div>}
    {!error && !loading && shown.length === 0 && <p className="muted">Nothing recorded for these filters.</p>}

    {byDay.map(([day, list]) => <section className="admin-card log-day" key={day}>
      <h3>{day}<small>{list.length} action{list.length === 1 ? "" : "s"}</small></h3>
      {list.map(r => <div className={`log-row ${open === r.id ? "open" : ""}`} key={r.id}>
        <button type="button" className="log-main" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
          <span className="log-time">{new Date(r.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
          <span className={`log-badge ${r.action}`}>{r.action === "create" ? (r.entity === "ball" ? "Scored" : "Created") : r.action === "update" ? "Changed" : "Deleted"}</span>
          <span className="log-text"><b>{r.summary}</b><small>{r.actor_name ?? "Unknown"}{r.actor_email ? ` · ${r.actor_email}` : ""}{tName(r.tournament_id) && !tournament ? ` · ${tName(r.tournament_id)}` : ""}</small></span>
          {r.changes && <ChevronDown size={15} className="log-chev"/>}
        </button>
        {open === r.id && r.changes && <div className="log-details">
          {r.action === "update"
            ? Object.entries(r.changes).map(([k, v]) => { const [a, b] = v as [unknown, unknown]; return <div key={k}><code>{k}</code> {fmt(a)} → <b>{fmt(b)}</b></div> })
            : <pre>{JSON.stringify(r.changes, null, 2)}</pre>}
        </div>}
      </div>)}
    </section>)}
  </div>
}

const fmt = (v: unknown) => v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v)
