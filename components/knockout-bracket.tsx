"use client"

import { useEffect, useState } from "react"
import { Trophy } from "lucide-react"
import type { FixtureRow, TeamRow } from "@/lib/tournament-data"

/**
 * Tournament bracket (classic tree):
 *   group standings first (Group A · Group B, or one league table),
 *   then Semi-finals (A1 v B2, B1 v A2) → Final → Champion → trophy, joined by bracket lines.
 * Teams appear in the bracket only once an admin has scheduled that match; until then the slot shows who
 * qualifies for it (e.g. "A1 · Group A winner"). Updates live with the fixtures.
 */
export default function KnockoutBracket({ teams, fixtures, groups, onOpen, format = "semis" }: {
  teams: TeamRow[]; fixtures: FixtureRow[]; groups: string[]; onOpen: (matchId: string) => void
  /** "final" = no semi-finals: the top 2 go straight to the final */
  format?: "semis" | "final"
}) {
  const compact = useCompact()
  const order = (a: FixtureRow, b: FixtureRow) => fixtures.indexOf(a) - fixtures.indexOf(b) // fixtures arrive in date order
  const semis = fixtures.filter(f => f.stageKey === "semi").sort(order).slice(0, 2)
  const final = fixtures.find(f => f.stageKey === "final") ?? null
  const usedGroups = groups.filter(g => teams.some(t => t.group === g))
  const twoGroups = usedGroups.length === 2
  const [ga, gb] = usedGroups
  const seedText: Record<string, string> = twoGroups
    ? { [`${ga}1`]: `Group ${ga} winner`, [`${gb}2`]: `Group ${gb} runner-up`, [`${gb}1`]: `Group ${gb} winner`, [`${ga}2`]: `Group ${ga} runner-up` }
    : { "#1": "League 1st", "#4": "League 4th", "#2": "League 2nd", "#3": "League 3rd" }
  const seeds = twoGroups ? [`${ga}1`, `${gb}2`, `${gb}1`, `${ga}2`] : ["#1", "#4", "#2", "#3"]

  // ---- slots: column 1 = semi-finalists, column 2 = finalists, column 3 = champion ----
  type S = { seed?: string; name: string | null; placeholder: string; score?: string; win?: boolean; lose?: boolean; match?: string }
  const fromMatch = (f: FixtureRow, side: "a" | "b"): Pick<S, "name" | "score" | "win" | "lose" | "match"> => {
    const name = side === "a" ? f.a : f.b
    const done = f.status === "RESULT" && !!f.winner
    return { name, score: f.status !== "UPCOMING" ? (side === "a" ? f.score : f.chase) : undefined, win: done && f.winner === name, lose: done && f.winner !== name, match: f.id }
  }
  const col1: S[] = seeds.map((seed, i) => {
    const f = semis[Math.floor(i / 2)]
    return f ? { seed, placeholder: "", ...fromMatch(f, i % 2 === 0 ? "a" : "b") } : { seed, name: null, placeholder: seedText[seed] }
  })
  const semiWinner = (i: number) => semis[i]?.status === "RESULT" ? semis[i].winner ?? null : null
  const col2: S[] = [0, 1].map(i => final
    ? { placeholder: "", ...fromMatch(final, i === 0 ? "a" : "b") }
    : { name: semiWinner(i), placeholder: compact ? `Winner SF${i + 1}` : `Winner of semi-final ${i + 1}`, match: semis[i]?.id })
  const champion = final?.status === "RESULT" ? final.winner ?? null : null
  const col3: S = { name: champion, placeholder: "Champion", win: !!champion, match: final?.id }

  // ---- geometry (px): slots are placed on a grid and joined by bracket lines ----
  const L = compact
    ? { w1: 150, w2: 138, w3: 128, wt: 54, g: 20, h: 42, pair: 10, between: 30, head: 26 }
    : { w1: 240, w2: 220, w3: 200, wt: 96, g: 44, h: 48, pair: 12, between: 48, head: 30 }
  const t1 = [0, L.h + L.pair, 2 * L.h + L.pair + L.between, 3 * L.h + 2 * L.pair + L.between].map(t => t + L.head)
  const mid = (t: number) => t + L.h / 2
  const t2 = [(mid(t1[0]) + mid(t1[1])) / 2 - L.h / 2, (mid(t1[2]) + mid(t1[3])) / 2 - L.h / 2]
  const t3 = (mid(t2[0]) + mid(t2[1])) / 2 - L.h / 2
  const x2 = L.w1 + L.g, x3 = x2 + L.w2 + L.g, xt = x3 + L.w3 + L.g
  const W = xt + L.wt, H = t1[3] + L.h
  const join = (xa: number, ya: number, yb: number, xb: number) => {
    const xm = xa + L.g / 2, ym = (ya + yb) / 2
    return `M${xa} ${ya}H${xm}V${yb}H${xa}M${xm} ${ym}H${xb}`
  }

  const Slot = ({ s, x, y, w }: { s: S; x: number; y: number; w: number }) => {
    const Tag = s.match ? "button" : "div"
    return <Tag type={s.match ? "button" : undefined} className={`br-slot ${s.win ? "win" : ""} ${s.lose ? "lose" : ""} ${!s.name ? "tbd" : ""}`}
      style={{ left: x, top: y, width: w, height: compact ? 40 : L.h }} onClick={s.match ? () => onOpen(s.match!) : undefined}>
      {s.seed && <span className="br-seed">{s.seed}</span>}
      <span className="br-name">{s.name ?? s.placeholder}</span>
      {s.score && <strong>{s.score}</strong>}
    </Tag>
  }

  // ---- final only (top 2 straight to the final): finalists → champion → trophy ----
  if (format === "final") {
    const fSeeds = twoGroups ? [`${ga}1`, `${gb}1`] : ["#1", "#2"]
    const fText: Record<string, string> = twoGroups ? { [`${ga}1`]: `Group ${ga} winner`, [`${gb}1`]: `Group ${gb} winner` } : { "#1": "League 1st", "#2": "League 2nd" }
    const fin: S[] = fSeeds.map((seed, i) => final ? { seed, placeholder: "", ...fromMatch(final, i === 0 ? "a" : "b") } : { seed, name: null, placeholder: fText[seed] })
    const hint = <p className="br-hint">{!final ? "The finalists appear when the admin schedules the final. " : ""}Tap the final to open its scorecard.</p>
    if (compact) {
      const V = { W: 320, cw: 150, gx: 20, h: 40, head: 20 }
      const xs = [0, V.cw + V.gx], cx = (i: number) => xs[i] + V.cw / 2
      const yF = V.head, yJ = yF + V.h + 18, yC = yJ + 26, champW = 200, champX = (V.W - champW) / 2, VH = yC + V.h + 64
      return <div className="br">
        <Standings teams={teams} groups={usedGroups} top={twoGroups ? 1 : 2}/>
        <div className="br-scroll"><div className="br-canvas" style={{ width: V.W, height: VH }}>
          <span className="br-head" style={{ left: 0, width: V.W }}>Final</span>
          <svg className="br-lines" width={V.W} height={VH} aria-hidden="true">
            <path d={`M${cx(0)} ${yF + V.h}V${yJ}H${cx(1)}V${yF + V.h}M${V.W / 2} ${yJ}V${yC}`}/>
            <path d={`M${V.W / 2} ${yC + V.h}V${yC + V.h + 10}`}/>
          </svg>
          {fin.map((sl, i) => <Slot key={i} s={sl} x={xs[i]} y={yF} w={V.cw}/>)}
          <Slot s={col3} x={champX} y={yC} w={champW}/>
          <span className={`br-trophy ${champion ? "won" : ""}`} style={{ left: V.W / 2 - 22, top: yC + V.h + 12, width: 44, height: 44 }}><Trophy size={34}/></span>
        </div></div>
        {hint}
      </div>
    }
    const y0 = L.head, y1 = L.head + L.h + L.pair + 20, yc = (y0 + y1) / 2
    const xC = L.w2 + L.g, xT = xC + L.w3 + L.g, FW = xT + L.wt, FH = y1 + L.h
    return <div className="br">
      <Standings teams={teams} groups={usedGroups} top={twoGroups ? 1 : 2}/>
      <div className="br-scroll"><div className="br-canvas" style={{ width: FW, height: FH }}>
        <span className="br-head" style={{ left: 0, width: L.w2 }}>Final</span>
        <span className="br-head" style={{ left: xC, width: L.w3 + L.g + L.wt }}>Champion</span>
        <svg className="br-lines" width={FW} height={FH} aria-hidden="true">
          <path d={join(L.w2, y0 + L.h / 2, y1 + L.h / 2, xC)}/>
          <path d={`M${xC + L.w3} ${yc + L.h / 2}H${xT}`}/>
        </svg>
        {fin.map((sl, i) => <Slot key={i} s={sl} x={0} y={i === 0 ? y0 : y1} w={L.w2}/>)}
        <Slot s={col3} x={xC} y={yc} w={L.w3}/>
        <span className={`br-trophy ${champion ? "won" : ""}`} style={{ left: xT, top: yc + L.h / 2 - L.wt / 2, width: L.wt, height: L.wt }}><Trophy size={44}/></span>
      </div></div>
      {hint}
    </div>
  }

  // phones: semi-finals side by side at the top → finalists → champion → trophy (top to bottom)
  if (compact) {
    const V = { W: 320, cw: 150, gx: 20, h: 40, pair: 4, head: 20 }
    const xs = [0, V.cw + V.gx], cx = (i: number) => xs[i] + V.cw / 2
    const yA = V.head, yB = yA + V.h + V.pair
    const yF = yB + V.h + 44, yJ = yF + V.h + 18, yC = yJ + 26, champW = 200, champX = (V.W - champW) / 2
    const VH = yC + V.h + 64
    return <div className="br">
      <Standings teams={teams} groups={usedGroups}/>
      <div className="br-scroll">
        <div className="br-canvas" style={{ width: V.W, height: VH }}>
          <span className="br-head" style={{ left: xs[0], width: V.cw }}>Semi-final 1</span>
          <span className="br-head" style={{ left: xs[1], width: V.cw }}>Semi-final 2</span>
          <span className="br-head" style={{ left: 0, width: V.W, top: yB + V.h + 14 }}>Final</span>
          <svg className="br-lines" width={V.W} height={VH} aria-hidden="true">
            {[0, 1].map(i => <path key={i} d={`M${cx(i)} ${yB + V.h}V${yF}`}/>)}
            <path d={`M${cx(0)} ${yF + V.h}V${yJ}H${cx(1)}V${yF + V.h}M${V.W / 2} ${yJ}V${yC}`}/>
            <path d={`M${V.W / 2} ${yC + V.h}V${yC + V.h + 10}`}/>
          </svg>
          {col1.map((sl, i) => <Slot key={`a${i}`} s={sl} x={xs[Math.floor(i / 2)]} y={i % 2 === 0 ? yA : yB} w={V.cw}/>)}
          {col2.map((sl, i) => <Slot key={`b${i}`} s={sl} x={xs[i]} y={yF} w={V.cw}/>)}
          <Slot s={col3} x={champX} y={yC} w={champW}/>
          <span className={`br-trophy ${champion ? "won" : ""}`} style={{ left: V.W / 2 - 22, top: yC + V.h + 12, width: 44, height: 44 }}><Trophy size={34}/></span>
        </div>
      </div>
      <p className="br-hint">{semis.length < 2 ? "Teams appear in the bracket when the admin schedules the semi-finals and final. " : ""}Tap a match to open its scorecard.</p>
    </div>
  }

  return <div className="br">
    <Standings teams={teams} groups={usedGroups}/>

    <div className="br-scroll">
      <div className="br-canvas" style={{ width: W, height: H }}>
        <span className="br-head" style={{ left: 0, width: L.w1 }}>Semi-finals</span>
        <span className="br-head" style={{ left: x2, width: L.w2 }}>Final</span>
        <span className="br-head" style={{ left: x3, width: L.w3 + L.g + L.wt }}>Champion</span>
        <svg className="br-lines" width={W} height={H} aria-hidden="true">
          <path d={join(L.w1, mid(t1[0]), mid(t1[1]), x2)}/>
          <path d={join(L.w1, mid(t1[2]), mid(t1[3]), x2)}/>
          <path d={join(x2 + L.w2, mid(t2[0]), mid(t2[1]), x3)}/>
          <path d={`M${x3 + L.w3} ${mid(t3)}H${xt}`}/>
        </svg>
        {col1.map((s, i) => <Slot key={`a${i}`} s={s} x={0} y={t1[i]} w={L.w1}/>)}
        {col2.map((s, i) => <Slot key={`b${i}`} s={s} x={x2} y={t2[i]} w={L.w2}/>)}
        <Slot s={col3} x={x3} y={t3} w={L.w3}/>
        <span className={`br-trophy ${champion ? "won" : ""}`} style={{ left: xt, top: mid(t3) - L.wt / 2, width: L.wt, height: L.wt }}><Trophy size={compact ? 26 : 44}/></span>
      </div>
    </div>
    <p className="br-hint">{semis.length < 2 ? "Teams appear in the bracket when the admin schedules the semi-finals and final. " : ""}Tap a match in the bracket to open its scorecard.</p>
  </div>
}

/** Group standings shown first: Group A and Group B side by side (or one league table), top places highlighted. */
function Standings({ teams, groups, top }: { teams: TeamRow[]; groups: string[]; top?: number }) {
  const tables: [string, TeamRow[], number][] = groups.length
    ? groups.map(g => [`Group ${g}`, teams.filter(t => t.group === g), top ?? 2])
    : [["League table", teams, top ?? 4]]
  const to = top !== undefined && (groups.length ? top === 1 : top === 2) ? "final" : "semi-finals"
  return <div className={`br-groups n${Math.min(tables.length, 3)}`}>
    {tables.map(([title, list, top]) => <section className="br-group" key={title}>
      <header><b>{title}</b><small>Top {top} → {to}</small></header>
      <ol>{list.map((t, i) => <li key={t.id ?? t.name} className={t.qualified ? "q" : ""}>
        <span className="br-rank">{groups.length ? `${title.replace("Group ", "")}${i + 1}` : i + 1}</span>
        <span className="br-team">{t.name}</span>
        {t.qualified && <em className="q-tag" title="Qualified for the knockouts">Q</em>}
        <small>{t.played} P</small><b>{t.pts}</b>
      </li>)}</ol>
    </section>)}
  </div>
}

/** Smaller bracket on phones. */
function useCompact() {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const q = window.matchMedia("(max-width: 700px)")
    const set = () => setCompact(q.matches)
    set(); q.addEventListener("change", set)
    return () => q.removeEventListener("change", set)
  }, [])
  return compact
}
