/**
 * Match awards worked out from the balls of one match (main innings only — super overs do not count,
 * the same rule as the stats tables).
 *
 * Player of the match: most impact points, picked from the winning side when there is a winner.
 *   1 point per run, 25 per wicket (bowled / caught / lbw / stumped / hit wicket),
 *   10 per catch or stumping, 5 per run out as the fielder.
 *   Ties: more wickets, then more runs, then fewer balls faced.
 * An admin can override any of the three (matches.player_of_match / best_batter / best_bowler).
 */

export type AwardBall = {
  innings: number; striker_id: string; bowler_id: string; runs_off_bat: number; extra_type: string; extra_runs: number
  wicket_type: string | null; player_out_id: string | null; fielder_id: string | null
}
export type AwardPlayer = { id: string; name: string; team_id: string }

export type PlayerLine = {
  id: string; name: string; team_id: string
  runs: number; balls: number; fours: number; sixes: number; out: boolean
  wickets: number; legal: number; conceded: number; catches: number; runOuts: number
  points: number
}

const BOWLER_WICKETS = ["bowled", "caught", "lbw", "stumped", "hit_wicket"]
const isLegal = (b: AwardBall) => b.extra_type !== "wide" && b.extra_type !== "noball" && b.extra_type !== "retired"
export const oversText = (legal: number) => `${Math.floor(legal / 6)}${legal % 6 ? `.${legal % 6}` : ""}`

/** Everyone's batting, bowling and fielding in the match. */
export function playerLines(balls: AwardBall[], players: AwardPlayer[]): PlayerLine[] {
  const main = balls.filter(b => b.innings <= 2)
  const lines = new Map<string, PlayerLine>()
  const get = (id: string) => {
    let l = lines.get(id)
    if (!l) { const p = players.find(x => x.id === id); l = { id, name: p?.name ?? "—", team_id: p?.team_id ?? "", runs: 0, balls: 0, fours: 0, sixes: 0, out: false, wickets: 0, legal: 0, conceded: 0, catches: 0, runOuts: 0, points: 0 }; lines.set(id, l) }
    return l
  }
  for (const b of main) {
    const bat = get(b.striker_id)
    bat.runs += b.runs_off_bat
    if (b.extra_type !== "wide" && b.extra_type !== "retired") bat.balls++
    if (b.runs_off_bat === 4) bat.fours++
    if (b.runs_off_bat === 6) bat.sixes++
    if (b.extra_type !== "retired") {
      const bowl = get(b.bowler_id)
      if (isLegal(b)) bowl.legal++
      bowl.conceded += b.runs_off_bat + (b.extra_type === "bye" || b.extra_type === "legbye" ? 0 : b.extra_runs)
      if (b.wicket_type && BOWLER_WICKETS.includes(b.wicket_type)) bowl.wickets++
    }
    if (b.player_out_id && b.wicket_type !== "retired_out") get(b.player_out_id).out = true
    if (b.fielder_id && (b.wicket_type === "caught" || b.wicket_type === "stumped")) get(b.fielder_id).catches++
    if (b.fielder_id && b.wicket_type === "run_out") get(b.fielder_id).runOuts++
  }
  for (const l of lines.values()) l.points = l.runs + 25 * l.wickets + 10 * l.catches + 5 * l.runOuts
  return [...lines.values()]
}

/** Short summary of what a player did: "70 (33) · 1/4". */
export function performance(l: PlayerLine) {
  const parts: string[] = []
  if (l.balls > 0 || l.runs > 0) parts.push(`${l.runs}${l.out ? "" : "*"} (${l.balls})`)
  if (l.legal > 0) parts.push(`${l.wickets}/${l.conceded}`)
  if (l.catches > 0) parts.push(`${l.catches} catch${l.catches === 1 ? "" : "es"}`)
  if (l.runOuts > 0) parts.push(`${l.runOuts} run out${l.runOuts === 1 ? "" : "s"}`)
  return parts.join(" · ")
}

/** Player of the match: the admin's pick if set, otherwise the best performance (winning side first). */
export function playerOfMatch(lines: PlayerLine[], winnerTeamId: string | null, overrideId?: string | null): (PlayerLine & { chosen: boolean }) | null {
  if (overrideId) { const o = lines.find(l => l.id === overrideId); if (o) return { ...o, chosen: true } }
  const pool = winnerTeamId && lines.some(l => l.team_id === winnerTeamId) ? lines.filter(l => l.team_id === winnerTeamId) : lines
  const best = [...pool].sort((a, b) => b.points - a.points || b.wickets - a.wickets || b.runs - a.runs || a.balls - b.balls)[0]
  return best && best.points > 0 ? { ...best, chosen: false } : null
}

/** Best bowling (one side, or the whole match when no team is given): most wickets, then fewest runs, then fewest balls. */
export function bestBowling(lines: PlayerLine[], teamId?: string, overrideId?: string | null) {
  const o = overrideId ? lines.find(l => l.id === overrideId) : undefined
  if (o) return o
  return lines.filter(l => (!teamId || l.team_id === teamId) && l.legal > 0)
    .sort((a, b) => b.wickets - a.wickets || a.conceded - b.conceded || a.legal - b.legal)[0] ?? null
}

/** Top scorer (one side, or the whole match when no team is given): most runs, then fewest balls. */
export function topScorer(lines: PlayerLine[], teamId?: string, overrideId?: string | null) {
  const o = overrideId ? lines.find(l => l.id === overrideId) : undefined
  if (o) return o
  return lines.filter(l => (!teamId || l.team_id === teamId) && (l.balls > 0 || l.runs > 0))
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null
}

/* ---------- ranked lists for the admin's award dropdowns (most deserving first) ---------- */

/** Player of the match candidates: winning side first, then by impact points. */
export function rankForPotm(lines: PlayerLine[], winnerTeamId: string | null) {
  return lines.filter(l => l.points > 0 || l.balls > 0 || l.legal > 0)
    .sort((a, b) => Number(b.team_id === winnerTeamId) - Number(a.team_id === winnerTeamId) || b.points - a.points || b.wickets - a.wickets || b.runs - a.runs || a.balls - b.balls)
}
/** Batters by runs, then fewer balls. */
export function rankBatters(lines: PlayerLine[]) {
  return lines.filter(l => l.balls > 0 || l.runs > 0).sort((a, b) => b.runs - a.runs || a.balls - b.balls)
}
/** Bowlers by wickets, then fewer runs conceded, then fewer balls. */
export function rankBowlers(lines: PlayerLine[]) {
  return lines.filter(l => l.legal > 0).sort((a, b) => b.wickets - a.wickets || a.conceded - b.conceded || a.legal - b.legal)
}
export const battingText = (l: PlayerLine) => `${l.runs}${l.out ? "" : "*"} (${l.balls})${l.fours || l.sixes ? ` · ${l.fours}×4 ${l.sixes}×6` : ""}`
export const bowlingText = (l: PlayerLine) => `${l.wickets}/${l.conceded} (${oversText(l.legal)} ov)`

/**
 * The awards the admin has chosen for a match (viewers only see chosen ones).
 * A chosen player who did not bat or bowl still shows, without figures.
 */
export function chosenAwards(lines: PlayerLine[], players: AwardPlayer[], ids: { potm?: string | null; bat?: string | null; bowl?: string | null }) {
  const pick = (id?: string | null) => {
    if (!id) return null
    const l = lines.find(x => x.id === id)
    if (l) return l
    const p = players.find(x => x.id === id)
    return p ? { id, name: p.name, team_id: p.team_id, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, wickets: 0, legal: 0, conceded: 0, catches: 0, runOuts: 0, points: 0 } as PlayerLine : null
  }
  return { potm: pick(ids.potm), bat: pick(ids.bat), bowl: pick(ids.bowl) }
}
