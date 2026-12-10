"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { computeBracket, knockoutFormat } from "@/lib/knockout"
import KnockoutBracket from "@/components/knockout-bracket"
import AdminPanel from "@/components/admin-panel"
import ScorePanel from "@/components/score-panel"
import MatchCentre from "@/components/match-centre"
import { Activity, ArrowRight, Award, Network, ArrowUpRight, BarChart3, CalendarDays, Check, ChevronDown, ChevronRight, CircleHelp, ClipboardPen, EyeOff, Crown, Flag, House, LogOut, Menu, Search, Settings, Shield, ShieldCheck, Sparkles, Trophy, Users, X } from "lucide-react"
import { isSupabaseConfigured } from "@/lib/supabase"
import { signOut, useAuth } from "@/lib/auth"
import SignInDialog from "@/components/sign-in-dialog"
import { useDialog } from "@/components/dialog"
import { fetchTournamentData, fetchTournaments, isDelayed, subscribeToTournament, useNow, teamColor, type FixtureRow, type TeamRow, type Tournament, type TournamentData } from "@/lib/tournament-data"

type Tab = "Home" | "Fixtures" | "Points table" | "Knockouts" | "Stats" | "Teams" | "Score" | "Admin"
type FixtureFilter = "All" | "UPCOMING" | "LIVE" | "RESULT"

// Demo data, shown only when Supabase is not configured or cannot be reached.
const demoTeams: TeamRow[] = [
  { name: "eLab Development", short: "ELD", color: "#377c60", captain: "Sagar M", players: 8, played: 3, won: 3, lost: 0, tied: 0, nrr: "+1.82", pts: 6 },
  { name: "BPHT (Pathkind)", short: "BPH", color: "#bd7748", captain: "Sagar Dahe", players: 8, played: 3, won: 2, lost: 1, tied: 0, nrr: "+0.64", pts: 4 },
  { name: "Sales", short: "SAL", color: "#7770aa", captain: "Shubham", players: 8, played: 3, won: 2, lost: 1, tied: 0, nrr: "+0.12", pts: 4 },
  { name: "Interfacing", short: "INT", color: "#468a9a", captain: "Digu", players: 8, played: 3, won: 1, lost: 2, tied: 0, nrr: "−0.31", pts: 2 },
  { name: "Onboarding/Support", short: "OBS", color: "#ae6571", captain: "Akash R", players: 8, played: 4, won: 1, lost: 3, tied: 0, nrr: "−1.24", pts: 2 },
]
const demoFixtures: FixtureRow[] = [
  { id: "d1", a: "eLab Development", b: "Sales", score: "142/4", chase: "108/7", over: "12.4 / 16 ov", status: "LIVE", note: "Sales need 35 runs from 20 balls", date: "TODAY · 2:30 PM", day: "TODAY", time: "2:30 PM", stage: "League", aOvers: "16.0", bOvers: "12.4", aBatting: false },
  { id: "d2", a: "BPHT (Pathkind)", b: "Interfacing", score: "—", chase: "—", over: "League · 16 overs", status: "UPCOMING", note: "League · 16 overs", date: "TODAY · 4:00 PM", day: "TODAY", time: "4:00 PM", stage: "League", aOvers: "0.0", bOvers: "0.0", aBatting: true },
  { id: "d3", a: "Interfacing", b: "eLab Development", score: "—", chase: "—", over: "League · 16 overs", status: "UPCOMING", note: "League · 16 overs", date: "FRI, 19 DEC · 2:00 PM", day: "19", time: "DEC", stage: "League", aOvers: "0.0", bOvers: "0.0", aBatting: true },
  { id: "d4", a: "Sales", b: "Onboarding/Support", score: "126/6", chase: "109/8", over: "16 / 16 ov", status: "RESULT", note: "Sales won by 17 runs", date: "YESTERDAY", day: "", time: "", stage: "League", aOvers: "16.0", bOvers: "16.0", aBatting: false },
]
const demoData: TournamentData = {
  teams: demoTeams, fixtures: demoFixtures, totalPlayers: 40, squads: {},
  fielders: [{ name: "Kalyan", team: "eLab Development", value: "4", sub: "40 fielding pts", trend: "Impact 88" }],
  batters: [{ name: "Sagar M", team: "eLab Development", value: "216", sub: "128 balls · HS 94", trend: "SR 168.7" }, { name: "Shubham", team: "BPHT (Pathkind)", value: "184", sub: "120 balls · HS 71", trend: "SR 153.3" }, { name: "Aditya", team: "Sales", value: "169", sub: "115 balls · HS 63", trend: "SR 147.0" }],
  bowlers: [{ name: "Bhushan", team: "eLab Development", value: "8", sub: "12.0 overs · Econ 5.20", trend: "62 runs" }, { name: "Akshay M", team: "Interfacing", value: "7", sub: "12.0 overs · Econ 5.80", trend: "70 runs" }, { name: "Amol", team: "Sales", value: "6", sub: "10.0 overs · Econ 6.10", trend: "61 runs" }],
  awards: {
    batter: { name: "Sagar M", team: "eLab Development", runs: 216, hs: 94, sr: 168.7, balls: 128 },
    bowler: { name: "Bhushan", team: "eLab Development", wickets: 8, overs: "12.0", economy: 5.2, runs: 62 },
    allRounder: { name: "Sagar M", team: "eLab Development", impact: 286, runs: 216, wickets: 2 },
  },
}

function TeamMark({ short, color, size = "md" }: { short: string; color: string; size?: "sm" | "md" | "lg" }) {
  return <span className={`team-mark mark-${size}`} style={{ backgroundColor: `${color}18`, color }}>{short.slice(0, 3)}</span>
}
function Status({ status, delayed }: { status: string; delayed?: boolean }) {
  const label = delayed ? "DELAYED" : status
  return <span className={`status ${label.toLowerCase()}`} title={delayed ? "Start time has passed — waiting for the toss" : undefined}>{label === "LIVE" && <i />}{label}</span>
}
const nrrClass = (nrr: string) => (nrr.startsWith("−") ? "negative" : nrr === "0.00" ? "" : "positive") // 0.00 stays neutral
const pad = (n: number) => String(n).padStart(2, "0")

export default function TournamentDashboard() {
  const [tab, setTab] = useState<Tab>("Home")
  const [mobileMenu, setMobileMenu] = useState(false)
  const [statTab, setStatTab] = useState("Batting")
  const [fixtureFilter, setFixtureFilter] = useState<FixtureFilter>("All")
  const [data, setData] = useState<TournamentData>(demoData)
  const [source, setSource] = useState<"loading" | "live" | "demo">(isSupabaseConfigured ? "loading" : "demo")
  const [loadError, setLoadError] = useState<string | null>(null)
  const dlg = useDialog()
  const [showSignIn, setShowSignIn] = useState(false)
  const [openMatch, setOpenMatch] = useState<string | null>(null)
  const [scoringMatch, setScoringMatch] = useState<string | null>(null) // match open on the Score page
  const [openSquad, setOpenSquad] = useState<string | null>(null)
  const viewMatch = (id: string) => { if (source === "live") setOpenMatch(id) }
  const { session, profile, loading: authLoading } = useAuth()
  const now = useNow()
  const displayName = profile?.name ?? session?.user.email ?? "Guest"
  const roleLabel = !session ? "Viewer account" : profile ? (profile.role === "admin" ? "Admin" : "Referee") : "No role assigned"
  const initials = displayName.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(s => s[0]!.toUpperCase()).join("")
  const isAdmin = profile?.role === "admin"
  // Leave the admin screen when the admin signs out.
  const isStaff = !!profile // admin or referee
  useEffect(() => { if (authLoading) return; if ((!isAdmin && tab === "Admin") || (!isStaff && tab === "Score")) setTab("Home") }, [authLoading, isAdmin, isStaff, tab])

  // ----- keep the open page and match in the address (#tab=Fixtures&match=…) so a refresh comes back to it -----
  const [urlRead, setUrlRead] = useState(false)
  useEffect(() => {
    const h = new URLSearchParams(window.location.hash.slice(1))
    const t = h.get("tab") as Tab | null
    if (t && (["Home", "Fixtures", "Points table", "Knockouts", "Stats", "Teams", "Score", "Admin"] as Tab[]).includes(t)) setTab(t)
    const m = h.get("match")
    if (m && /^[0-9a-f-]{36}$/i.test(m)) setOpenMatch(m)
    const sc = h.get("score")
    if (sc && /^[0-9a-f-]{36}$/i.test(sc)) setScoringMatch(sc)
    setUrlRead(true)
  }, [])
  useEffect(() => {
    if (!urlRead) return
    const h = new URLSearchParams()
    if (tab !== "Home") h.set("tab", tab)
    if (openMatch) h.set("match", openMatch)
    if (tab === "Score" && scoringMatch) h.set("score", scoringMatch)
    const next = h.toString()
    if (window.location.hash.slice(1) !== next) history.replaceState(null, "", next ? `#${next}` : window.location.pathname + window.location.search)
  }, [tab, openMatch, scoringMatch, urlRead])

  // ----- tournaments: the selected one is remembered on this device -----
  const [tournaments, setTournaments] = useState<Tournament[]>([])
  const [tournamentId, setTournamentId] = useState<string | null>(null)
  // data is only loaded once we know which tournament to show (never "everything" by accident)
  const [tournamentsReady, setTournamentsReady] = useState(false)
  const current = tournaments.find(t => t.id === tournamentId) ?? null
  const chooseTournament = (id: string) => { setTournamentId(id); try { localStorage.setItem("tournamentId", id) } catch {} }
  const loadTournaments = useCallback(async () => {
    const list = await fetchTournaments()
    setTournaments(list)
    setTournamentId(prev => {
      const saved = prev ?? (typeof window !== "undefined" ? localStorage.getItem("tournamentId") : null)
      if (saved && list.some(t => t.id === saved)) return saved
      // first visit: the tournament the admin set as default, else the active one
      return (list.find(t => t.is_featured) ?? list.find(t => t.status === "active" && t.is_public !== false) ?? list[0])?.id ?? null
    })
    setTournamentsReady(true)
  }, [])
  // reload on sign-in / sign-out: admins also see hidden tournaments
  useEffect(() => { loadTournaments() }, [loadTournaments, session?.user.id])
  // leave the bracket page if this tournament has no bracket (switched off, or another tournament chosen)
  useEffect(() => { if (tab === "Knockouts" && tournamentsReady && !current?.show_bracket) setTab("Home") }, [tab, tournamentsReady, current?.show_bracket])
  useEffect(() => { document.title = current ? `${current.name} · Cricket` : "Cricket Tournament" }, [current])

  // Only the newest request may update the screen: an older, slower one must not overwrite it.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    if (!isSupabaseConfigured || !tournamentsReady) return
    const seq = ++loadSeq.current
    try {
      const next = await fetchTournamentData(tournamentId)
      if (seq !== loadSeq.current) return
      setData(next)
      setSource("live")
      setLoadError(null)
    } catch (e) {
      if (seq !== loadSeq.current) return
      console.error("Supabase load failed:", e)
      setLoadError(e instanceof Error ? e.message : String(e))
      setSource(s => (s === "live" ? s : "demo"))
    }
  }, [tournamentId, tournamentsReady])
  // one coalesced refresh for data + the tournaments list (names, visibility, groups, bracket switch)
  useEffect(() => { load(); return subscribeToTournament(() => { load(); loadTournaments() }, tournamentId) }, [load, loadTournaments, tournamentId])

  const { teams, fixtures, batters, bowlers, fielders, squads, awards, totalPlayers } = data
  const teamOf = (name: string) => teams.find(t => t.name === name)
  const markFor = (name: string, size: "sm" | "md" | "lg") => { const t = teamOf(name); return <TeamMark short={t?.short ?? name.slice(0, 3).toUpperCase()} color={t?.color ?? teamColor("")} size={size}/> }
  const live = fixtures.find(f => f.status === "LIVE")
  const upcoming = fixtures.filter(f => f.status === "UPCOMING")
  const completed = fixtures.filter(f => f.status === "RESULT")
  const counts = { All: fixtures.length, UPCOMING: upcoming.length, LIVE: fixtures.filter(f => f.status === "LIVE").length, RESULT: completed.length }
  const shownFixtures = fixtureFilter === "All" ? fixtures : fixtures.filter(f => f.status === fixtureFilter)
  const leader = teams[0]
  const playedPct = fixtures.length ? Math.round((completed.length / fixtures.length) * 100) : 0
  const nav: { label: Tab; icon: typeof House }[] = [{ label: "Home", icon: House }, { label: "Fixtures", icon: CalendarDays }, { label: "Points table", icon: BarChart3 }, { label: "Knockouts", icon: Network }, { label: "Stats", icon: Trophy }, { label: "Teams", icon: Users }]
  // Phones: staff swap "Teams" (still in the menu) for their tools so the bar stays readable.
  // the bracket page exists only for tournaments where the admin switched it on
  const bracketOn = !!current?.show_bracket
  const navShown = bracketOn ? nav : nav.filter(n => n.label !== "Knockouts")
  // phones: the bracket is reached from Fixtures / Points table, so the bar keeps 5 items
  const bottomNav = isStaff
    ? [...nav.filter(n => n.label !== "Teams" && n.label !== "Knockouts"), { label: "Score" as Tab, icon: ClipboardPen }, ...(isAdmin ? [{ label: "Admin" as Tab, icon: Settings }] : [])]
    : nav.filter(n => n.label !== "Knockouts")
  const currentLeaders = statTab === "Batting" ? batters : statTab === "Bowling" ? bowlers : fielders
  const leaderUnit = statTab === "Batting" ? "runs" : statTab === "Bowling" ? "wkts" : "catches"
  const sourceLabel = source === "live" ? "Live data" : source === "loading" ? "Connecting…" : "Demo data"

  return <div className="app-shell">
    <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`}>
      <div className="brand"><div className="brand-lockup"><span className="brand-icon"><CricketBallIcon/></span><span className="brand-text"><b>Cricket Tournaments</b><small>LIVE SCORES &amp; STATS</small></span></div><button className="mobile-close" onClick={() => setMobileMenu(false)} aria-label="Close navigation"><X size={18}/></button></div>
      <div className="season-label">TOURNAMENT</div>{tournaments.length > 0
        ? <TournamentPicker tournaments={tournaments} current={current} onChoose={id => { chooseTournament(id); setMobileMenu(false) }}/>
        : <div className="season-select"><span className="season-icon"><Trophy size={16}/></span><span><b>Cricket Tournament</b><small>{isAdmin ? "Create one in Manage tournament" : "No tournament yet"}</small></span></div>}
      <div className="nav-caption">MENU</div><nav className="main-nav" aria-label="Main navigation">{navShown.map(({ label, icon: Icon }) => <button key={label} className={`nav-item ${tab === label ? "active" : ""}`} onClick={() => { setTab(label); setMobileMenu(false) }}><Icon size={17}/>{label}{label === "Fixtures" && <span className="nav-count">{fixtures.length}</span>}</button>)}</nav>
      <div className="sidebar-bottom">{isStaff && <><div className="season-label">{isAdmin ? "ADMIN" : "REFEREE"}</div><button className={`nav-item ${tab === "Score" ? "active" : ""}`} onClick={() => { setTab("Score"); setMobileMenu(false) }}><ClipboardPen size={17}/>Score matches</button>{isAdmin && <button className={`nav-item ${tab === "Admin" ? "active" : ""}`} onClick={() => { setTab("Admin"); setMobileMenu(false) }}><Settings size={17}/>Manage tournament</button>}</>}<div className="help-card"><div className="help-icon"><CircleHelp size={17}/></div><b>Need a hand?</b><span>Get help with the tournament</span><button onClick={() => dlg.notice({ title: "Need help?", message: "Contact your tournament admin for team changes, match schedules, scores or a login. Admins and referees can sign in from the top-right button.", okLabel: "Got it" })}>Contact admin <ArrowRight size={13}/></button></div><div className="profile-row"><span className="avatar">{initials || "G"}</span><span className="profile-copy"><b>{displayName}</b><small>{roleLabel}</small></span>{session ? <button aria-label="Sign out" title="Sign out" onClick={() => signOut()}><LogOut size={15}/></button> : <button aria-label="Sign in" title="Sign in" onClick={() => setShowSignIn(true)}><ChevronDown size={15}/></button>}</div></div>
    </aside>
    {showSignIn && <SignInDialog onClose={() => setShowSignIn(false)}/>}
    {openMatch && <MatchCentre matchId={openMatch} onClose={() => setOpenMatch(null)}/>}
    {mobileMenu && <button className="mobile-scrim" onClick={() => setMobileMenu(false)} aria-label="Close menu"/>}
    <main className="main-area">
      <header className="topbar"><div className="topbar-start"><button className="mobile-menu-btn" onClick={() => setMobileMenu(true)} aria-label="Open navigation"><Menu size={20}/></button><div className="crumb">Tournament <ChevronRight size={14}/> <b>{tab}</b></div></div><div className="top-actions"><span className="season-chip" title={loadError ?? undefined}><span/> {sourceLabel}</span><button className="icon-button" aria-label="Search" onClick={() => setTab("Fixtures")}><Search size={17}/></button>{session ? <button className="login-button" onClick={() => signOut()} title={`${roleLabel} · Sign out`}><span className="login-role">{roleLabel} · </span>Sign out <LogOut size={14}/></button> : <button className="login-button" onClick={() => setShowSignIn(true)}>Sign in <ArrowRight size={14}/></button>}</div></header>
      <div className="content-wrap">
        {source === "demo" && <div className="demo-warning"><CircleHelp size={16}/><span>{isSupabaseConfigured ? `Could not load from Supabase (${loadError ?? "unknown error"}). Showing demo data.` : "Supabase is not configured. Showing demo data — add keys to .env.local."}</span></div>}
        {isAdmin && current?.is_public === false && <div className="demo-warning"><EyeOff size={16}/><span><b>{current.name}</b> is hidden — only admins can see it. Make it visible in Manage tournament → Tournaments.</span></div>}
        {tab === "Home" && <>
          <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line"/> {current?.status === "completed" ? "FINAL STANDINGS" : "TOURNAMENT"}</div><h1 className="home-title">{current?.logo_url && <img src={current.logo_url} alt="" className="home-logo"/>}<span className="home-name">{current?.name ?? "Cricket Tournament"}</span></h1><p>{current ? `${current.season ? `Season ${current.season} · ` : ""}${current.status === "completed" ? "Completed" : current.status === "upcoming" ? "Starting soon" : "Fixtures, live scores, points table and player stats."}` : "Fixtures, live scores, points table and player stats."}</p></div><button className="outline-button" onClick={() => setTab("Fixtures")}><CalendarDays size={15}/> View fixtures</button></div>
          <div className="stat-strip"><div className="mini-stat"><span className="mini-icon live-icon"><Activity size={17}/></span><span><b>{pad(counts.LIVE)}</b><small>Live match</small></span>{counts.LIVE > 0 && <span className="mini-delta live-text"><i/> LIVE</span>}</div><div className="mini-stat"><span className="mini-icon"><Users size={17}/></span><span><b>{pad(teams.length)}</b><small>Teams</small></span><span className="mini-delta">{totalPlayers} players</span></div><div className="mini-stat"><span className="mini-icon"><Flag size={17}/></span><span><b>{pad(completed.length)}<span className="stat-muted"> / {fixtures.length}</span></b><small>Matches played</small></span><span className="mini-delta"><ArrowUpRight size={14}/> {playedPct}%</span></div><div className="mini-stat"><span className="mini-icon"><Trophy size={17}/></span><span><b>{leader && leader.played > 0 ? leader.short : "—"}</b><small>Table leaders</small></span><span className="mini-delta">{leader?.pts ?? 0} pts</span></div></div>
          <div className="section-row"><div><div className="section-kicker"><Activity size={14}/> IN PLAY</div><h2>Live from the ground</h2></div><button className="text-link" onClick={() => setTab("Fixtures")}>All fixtures <ArrowRight size={14}/></button></div>
          {live ? <div className="live-card"><div className="live-card-top"><div className="live-heading"><Status status="LIVE"/><span>{live.stage.toUpperCase()}</span></div><span className="live-ground"><span/> {live.over}</span></div><div className="live-card-main"><div className="live-team">{markFor(live.a, "lg")}<div><b>{live.a}</b><small>{live.aBatting ? "Batting" : "Fielding"}</small></div></div><div className="live-score"><strong>{live.score.split("/")[0]}{live.score.includes("/") && <span>/{live.score.split("/")[1]}</span>}</strong><small>{live.aOvers} overs</small></div><div className="live-versus">VS</div><div className="live-score chase-score"><strong>{live.chase.split("/")[0]}{live.chase.includes("/") && <span>/{live.chase.split("/")[1]}</span>}</strong><small>{live.bOvers} overs</small></div><div className="live-team right-team"><div><b>{live.b}</b><small>{live.aBatting ? "Fielding" : "Batting"}</small></div>{markFor(live.b, "lg")}</div></div>{live.crease && <div className="live-crease"><span className="live-crease-bat"><span aria-hidden="true">🏏</span>{live.crease.striker ? <b>{live.crease.striker}*</b> : <em>new batter</em>}<span className="dot-sep">&amp;</span>{live.crease.nonStriker ?? <em>new batter</em>}</span>{live.crease.bowler && <span><small>Bowling</small> {live.crease.bowler}</span>}<span className="live-crease-left">{live.crease.overDone ? "New over next" : `${live.crease.ballsLeftInOver} ball${live.crease.ballsLeftInOver === 1 ? "" : "s"} left in over`}</span></div>}<div className="live-card-bottom"><div className="batting-now"><span className="ball-icon">●</span><span>{live.note}</span></div><div className="live-card-actions"><button onClick={() => viewMatch(live.id)}>Follow live <ArrowRight size={14}/></button></div></div></div>
            : <div className="info-callout"><CircleHelp size={17}/><span><b>No match in play right now.</b> {upcoming[0] ? `Next up: ${upcoming[0].a} vs ${upcoming[0].b}, ${upcoming[0].date}.` : "Check back when the next match starts."}</span></div>}
          <div className="home-grid"><section className="panel fixtures-panel"><div className="panel-head"><div><div className="section-kicker">UP NEXT</div><h2>Upcoming fixtures</h2></div><button className="round-link" onClick={() => setTab("Fixtures")} aria-label="View all fixtures"><ArrowRight size={16}/></button></div>{upcoming.length === 0 && <p className="over-copy">No upcoming fixtures scheduled.</p>}{upcoming.slice(0, 4).map(m => <div className="fixture-row clickable" key={m.id} role="button" tabIndex={0} onClick={() => viewMatch(m.id)} onKeyDown={e => e.key === "Enter" && viewMatch(m.id)}><div className="fixture-date"><b>{m.day}</b><small>{m.time}</small></div><div className="fixture-detail"><div className="fixture-sides"><span>{markFor(m.a, "sm")}{m.a}</span><span className="vs-small">vs</span><span>{markFor(m.b, "sm")}{m.b}</span></div><small>{isDelayed(m.status, m.scheduledAt, now) ? <><span className="delayed-tag">Delayed</span> waiting for the toss</> : m.note}</small></div><ChevronRight size={15} className="fixture-chevron"/></div>)}<button className="panel-footer-link" onClick={() => setTab("Fixtures")}>See all {fixtures.length} fixtures <ArrowRight size={14}/></button></section>
          <section className="panel standings-panel"><div className="panel-head"><div><div className="section-kicker">THE RACE</div><h2>Points table</h2></div><button className="round-link" onClick={() => setTab("Points table")} aria-label="View full table"><ArrowRight size={16}/></button></div><div className="table-header"><span>TEAM</span><span>P</span><span>W</span><span>NRR</span><span>PTS</span></div>{teams.slice(0, 4).map((team, index) => <div className={`standing-row ${index === 0 ? "leader-row" : ""}`} key={team.short}><span className="standing-team"><b className={`rank rank-${index + 1}`}>{pad(index + 1)}</b><TeamMark short={team.short} color={team.color} size="sm"/><b>{team.name}</b></span><span>{team.played}</span><span>{team.won}</span><span className={nrrClass(team.nrr)}>{team.nrr}</span><strong>{team.pts}</strong></div>)}<button className="panel-footer-link" onClick={() => setTab("Points table")}>Full standings <ArrowRight size={14}/></button></section></div>
          {awards.batter && <section className="bottom-highlight"><div className="highlight-icon"><Sparkles size={17}/></div><div><b>Player of the tournament race</b><span>{awards.batter.name} leads with {awards.batter.runs} runs.</span></div><button onClick={() => setTab("Stats")}>Explore player stats <ArrowRight size={14}/></button></section>}
        </>}
        {tab === "Fixtures" && <><PageTitle kicker="THE SCHEDULE" title="Fixtures & results" subtitle="Every match, from the first ball to the final."/>{bracketOn && <button className="text-link kb-link" onClick={() => setTab("Knockouts")}><Network size={15}/> Tournament bracket <ArrowRight size={14}/></button>}<div className="filter-row">{([["All", "All matches"], ["UPCOMING", "Upcoming"], ["LIVE", "Live"], ["RESULT", "Results"]] as [FixtureFilter, string][]).map(([key, label]) => <button key={key} className={fixtureFilter === key ? "filter-active" : ""} onClick={() => setFixtureFilter(key)}>{label} <span>{counts[key]}</span></button>)}</div><div className="fixture-list">{shownFixtures.length === 0 && <p className="over-copy">No matches here yet.</p>}{shownFixtures.map(m => <article className="fixture-card" key={m.id}><div className="fixture-card-meta"><Status status={m.status} delayed={isDelayed(m.status, m.scheduledAt, now)}/><span>{m.date}</span><span>{m.over}</span></div><div className="fixture-card-teams"><div>{markFor(m.a, "md")}<b>{m.a}</b><strong>{m.score}</strong></div><span className="vs-pill">VS</span><div>{markFor(m.b, "md")}<b>{m.b}</b><strong>{m.chase}</strong></div></div>{(m.potm || m.bestBat || m.bestBowl) && <div className="fx-awards">
            {m.potm && <div className="potm-line"><Award size={15}/><span><small>Player of the match</small><b>{m.potm.name}</b><em>{m.potm.team}{m.potm.line ? ` · ${m.potm.line}` : ""}</em></span></div>}
            <div className="fx-award-pair">
              {m.bestBat && <span><small>🏏 Best batter</small><b>{m.bestBat.name}</b><em>{m.bestBat.line}</em></span>}
              {m.bestBowl && <span><small>🎯 Best bowler</small><b>{m.bestBowl.name}</b><em>{m.bestBowl.line}</em></span>}
            </div>
          </div>}<div className="fixture-card-foot"><span>{m.note}</span><button onClick={() => viewMatch(m.id)}>{m.status === "UPCOMING" ? "View squads" : m.status === "LIVE" ? "Live scorecard" : "Scorecard"} <ArrowRight size={14}/></button></div></article>)}</div></>}
        {tab === "Knockouts" && bracketOn && <><PageTitle kicker="ROAD TO THE FINAL" title="Tournament bracket" subtitle="Group standings, then the semi-finals, the final and the champion."/><KnockoutBracket teams={teams} fixtures={fixtures} groups={current?.group_names ?? []} onOpen={viewMatch} format={knockoutFormat(current?.knockout, teams, current?.group_names ?? [])}/></>}
        {tab === "Points table" && <><PageTitle kicker="THE RACE FOR THE FINAL" title="Points table" subtitle="League standings, calculated from every completed match."/>{(() => {
          const groups = (current?.group_names ?? []).filter(g => teams.some(t => t.group === g))
          const sections: [string | null, typeof teams][] = groups.length
            ? [...groups.map(g => [`Group ${g}`, teams.filter(t => t.group === g)] as [string, typeof teams]), ...(teams.some(t => !t.group || !groups.includes(t.group)) ? [["Not in a group", teams.filter(t => !t.group || !groups.includes(t.group))] as [string, typeof teams]] : [])]
            : [[null, teams]]
          return sections.map(([title, list]) => <div className="panel full-table" key={title ?? "all"}>
            {title && <h3 className="group-title">{title}</h3>}
            <div className="table-header full-table-head"><span>POS · TEAM</span><span>P</span><span>W</span><span>L</span><span>T</span><span>NRR</span><span>PTS</span></div>
            {list.map((team, index) => <div className={`standing-row full-standing ${team.qualified ? "qualifies" : ""}`} key={team.short}><span className="standing-team"><b className={`rank rank-${index + 1}`}>{pad(index + 1)}</b><TeamMark short={team.short} color={team.color} size="md"/><span><b>{team.name}{team.qualified && <em className="q-tag" title="Qualified for the knockouts">Q</em>}</b><small>{team.captain} · Captain</small></span></span><span>{team.played}</span><span>{team.won}</span><span>{team.lost}</span><span>{team.tied}</span><span className={nrrClass(team.nrr)}>{team.nrr}</span><strong>{team.pts}</strong></div>)}
            <div className="table-footnote"><span>NRR</span> Net run rate · Rankings update after each completed match</div>
          </div>)
        })()}{bracketOn && <button className="text-link kb-link" onClick={() => setTab("Knockouts")}><Network size={15}/> Tournament bracket — semi-finals and final <ArrowRight size={14}/></button>}<div className="info-callout"><CircleHelp size={17}/><span><b>How are points calculated?</b> A win earns 2 points, a tie earns 1 point. Teams are ranked by points, then net run rate.</span></div></>}
        {tab === "Stats" && <><PageTitle kicker="NUMBERS THAT MATTER" title="Tournament stats" subtitle="The standout performances of the season so far."/><div className="award-grid">
          <article className="award-card award-green"><div className="award-top"><span><Trophy size={16}/> TOP BATTER</span></div>{awards.batter ? <><div className="award-number">{awards.batter.runs}<span> runs</span></div><h3>{awards.batter.name}</h3><p>{awards.batter.team} · {awards.batter.balls} balls</p><div className="award-bottom"><span>Highest score</span><b>{awards.batter.hs}</b><span>Strike rate</span><b>{awards.batter.sr.toFixed(1)}</b></div></> : <p>No runs scored yet.</p>}</article>
          <article className="award-card award-orange"><div className="award-top"><span><Shield size={16}/> TOP BOWLER</span></div>{awards.bowler ? <><div className="award-number">{awards.bowler.wickets}<span> wickets</span></div><h3>{awards.bowler.name}</h3><p>{awards.bowler.team} · {awards.bowler.overs} overs</p><div className="award-bottom"><span>Runs conceded</span><b>{awards.bowler.runs}</b><span>Economy</span><b>{awards.bowler.economy.toFixed(2)}</b></div></> : <p>No overs bowled yet.</p>}</article>
          <article className="award-card award-purple"><div className="award-top"><span><Sparkles size={16}/> ALL-ROUNDER</span></div>{awards.allRounder ? <><div className="award-number">{awards.allRounder.impact}<span> points</span></div><h3>{awards.allRounder.name}</h3><p>{awards.allRounder.team} · impact score</p><div className="award-bottom"><span>Runs</span><b>{awards.allRounder.runs}</b><span>Wickets</span><b>{awards.allRounder.wickets}</b></div></> : <p>No performances yet.</p>}</article>
        </div><div className="panel leaderboard"><div className="panel-head"><div><div className="section-kicker">LEADERBOARD</div><h2>{statTab === "Batting" ? "Most runs" : statTab === "Bowling" ? "Most wickets" : "Most catches"}</h2></div><div className="segmented"><button className={statTab === "Batting" ? "selected" : ""} onClick={() => setStatTab("Batting")}>Batting</button><button className={statTab === "Bowling" ? "selected" : ""} onClick={() => setStatTab("Bowling")}>Bowling</button><button className={statTab === "Fielding" ? "selected" : ""} onClick={() => setStatTab("Fielding")}>Fielding</button></div></div>{currentLeaders.length === 0 && <p className="over-copy">No stats yet — they appear once deliveries are recorded.</p>}{currentLeaders.map((player, i) => { const c = teamOf(player.team)?.color ?? teamColor("", i); return <div className="leader-row" key={player.name + player.team}><span className="leader-pos">0{i + 1}</span><span className="leader-avatar" style={{ backgroundColor: c + "20", color: c }}>{player.name.split(" ").map(s => s[0]).join("")}</span><span className="leader-name"><b>{player.name}</b><small>{player.team}</small></span><span className="leader-sub">{player.sub}</span><strong className="leader-total">{player.value}<small>{leaderUnit}</small></strong><span className="trend"><ArrowUpRight size={14}/>{player.trend}</span></div> })}</div></>}
        {tab === "Teams" && <><PageTitle kicker="MEET THE SQUADS" title={`${teams.length} teams. One trophy.`} subtitle="Get to know the squads competing in this season’s league."/><div className="team-grid">{teams.map((t, i) => <article className="team-card" key={t.short}><div className="team-card-top"><TeamMark short={t.short} color={t.color} size="lg"/><span className="team-position">{i === 0 && t.played > 0 ? <><Crown size={13}/> LEAGUE LEADERS</> : `TEAM ${pad(i + 1)}`}</span></div><h3>{t.name}</h3><span className="team-captain">Captain: {t.captain}</span><div className="team-card-stats"><span><b>{t.players}</b><small>Players</small></span><span><b>{t.played}</b><small>Played</small></span><span><b>{t.pts}</b><small>Points</small></span></div>{(squads[t.name]?.length ?? 0) > 0 && <><button onClick={() => setOpenSquad(openSquad === t.name ? null : t.name)}>{openSquad === t.name ? "Hide squad" : "View squad"} <ChevronDown size={14} style={{ transform: openSquad === t.name ? "rotate(180deg)" : undefined }}/></button>{openSquad === t.name && <ul className="squad-list">{squads[t.name].map(p => <li key={p.name}>{p.name}{p.captain && <em className="tag">C</em>}{p.vice && <em className="tag vc">VC</em>}</li>)}</ul>}</>}</article>)}</div></>}
        {tab === "Score" && profile && <><PageTitle kicker={isAdmin ? "ADMIN · SCORING" : "REFEREE DESK"} title="Score matches" subtitle={isAdmin ? "Start matches, record every ball, fix mistakes and save results." : "Start your matches, then record every ball of the matches you referee."}/><ScorePanel profile={profile} onChanged={load} selectedId={scoringMatch} onSelect={setScoringMatch} tournamentId={tournamentId} tournamentName={current?.name ?? null}/></>}
        {tab === "Admin" && (isAdmin
          ? <><PageTitle kicker="ADMIN" title="Manage tournament" subtitle="Add teams and players, schedule matches, and give people logins."/><AdminPanel onChanged={load} tournamentId={tournamentId} tournaments={tournaments} onTournamentsChanged={loadTournaments} onSelectTournament={chooseTournament} bracket={source === "live" ? computeBracket(teams, fixtures, current?.group_names ?? [], current?.knockout) : null}/></>
          : <div className="info-callout"><ShieldCheck size={17}/><span><b>Admins only.</b> Sign in with an admin account to manage the tournament.</span></div>)}
        <footer className="page-footer"><span>© {new Date().getFullYear()} {current?.name ?? "Cricket Tournament"}</span><span>Made for the love of the game <span className="footer-dot">●</span></span><span>{sourceLabel}</span></footer>
      </div>
    </main>
    <nav className="bottom-nav" aria-label="Quick navigation" style={{ gridTemplateColumns: `repeat(${bottomNav.length}, 1fr)` }}>{bottomNav.map(({ label, icon: Icon }) => <button key={label} className={tab === label ? "active" : ""} onClick={() => { setTab(label); window.scrollTo({ top: 0 }) }} aria-current={tab === label ? "page" : undefined}><Icon size={20}/><span>{label === "Points table" ? "Table" : label}</span></button>)}</nav>
  </div>
}
/** App mark: a cricket ball with its seam. */
function CricketBallIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="9" fill="currentColor" opacity=".18"/>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.8"/>
    <path d="M8.2 4.2c2.4 2.2 3.6 4.9 3.6 7.8s-1.2 5.6-3.6 7.8M15.8 4.2c-2.4 2.2-3.6 4.9-3.6 7.8s1.2 5.6 3.6 7.8" stroke="currentColor" strokeWidth="1.4" strokeDasharray="1.6 1.8" strokeLinecap="round"/>
  </svg>
}

/** Sidebar tournament switcher: a styled menu instead of the browser's plain list. */
function TournamentPicker({ tournaments, current, onChoose }: { tournaments: Tournament[]; current: Tournament | null; onChoose: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0) // keyboard highlight
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, tournaments.findIndex(t => t.id === current?.id)))
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string) => { setOpen(false); if (id !== current?.id) onChoose(id) }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { setOpen(false); return }
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(true); return }
    if (!open) return
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(i => Math.min(tournaments.length - 1, i + 1)) }
    if (e.key === "ArrowUp") { e.preventDefault(); setActive(i => Math.max(0, i - 1)) }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(tournaments[active].id) }
  }
  const statusLabel = (t: Tournament) => t.status === "completed" ? "Completed" : t.status === "upcoming" ? "Upcoming" : "Active"
  return <div className={`t-picker ${open ? "open" : ""}`} ref={box} onKeyDown={onKey}>
    <button type="button" className="season-select t-picker-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(o => !o)}>
      <TournamentLogo t={current}/>
      <span className="season-pick"><b>{current?.name ?? "Choose tournament"}</b><small>{tournaments.length > 1 ? "Tap to switch" : current?.season ? `Season ${current.season}` : "Tournament"}</small></span>
      <ChevronDown size={15} className="t-picker-chev"/>
    </button>
    {open && <ul className="t-picker-menu" role="listbox" aria-label="Choose tournament">
      {tournaments.map((t, i) => <li key={t.id} role="option" aria-selected={t.id === current?.id}
        className={`${t.id === current?.id ? "selected" : ""} ${i === active ? "active" : ""}`}
        onPointerEnter={() => setActive(i)} onClick={() => pick(t.id)}>
        <TournamentLogo t={t}/>
        <span className="t-picker-text"><b>{t.name}</b><small>{t.season ? `Season ${t.season} · ` : ""}{statusLabel(t)}{t.is_public === false ? " · Hidden" : ""}</small></span>
        {t.id === current?.id && <Check size={16} className="t-picker-check"/>}
      </li>)}
    </ul>}
  </div>
}

/** Tournament logo if it has one, otherwise a trophy. */
function TournamentLogo({ t }: { t: Tournament | null }) {
  return t?.logo_url
    ? <span className="season-icon has-logo"><img src={t.logo_url} alt={`${t.name} logo`}/></span>
    : <span className="season-icon"><Trophy size={16}/></span>
}

function PageTitle({ kicker, title, subtitle }: { kicker: string; title: string; subtitle: string }) { return <div className="page-heading subpage-heading"><div><div className="eyebrow"><span className="eyebrow-line"/> {kicker}</div><h1>{title}</h1><p>{subtitle}</p></div></div> }
