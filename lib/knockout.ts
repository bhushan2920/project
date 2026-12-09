import type { FixtureRow, TeamRow } from "@/lib/tournament-data"

/**
 * Knockout bracket worked out from the standings:
 *   two groups  → Semi-final 1: A1 v B2, Semi-final 2: B1 v A2
 *   no / one group → Semi-final 1: #1 v #4, Semi-final 2: #2 v #3
 *   final → winners of the two semi-finals.
 * Until every league match is finished the places are "projected" (current standings).
 * Scheduled semi-final / final matches (stage "semi" / "final") are matched to the slots and show their scores.
 */

export type Slot = { seed: string; team: TeamRow | null; teamName: string | null; projected: boolean; score?: string; won?: boolean }
export type Tie = { title: string; a: Slot; b: Slot; fixture: FixtureRow | null }
export type Bracket = { format: "semis" | "final"; semis: Tie[]; final: Tie; champion: string | null; groupStageDone: boolean; leagueLeft: number; groups: string[] }
export type KnockoutSetting = "auto" | "semis" | "final"

/**
 * Which knockouts this tournament plays.
 * auto: two groups, or 4+ teams in one table → semi-finals then final; fewer teams → top 2 straight to the final.
 */
export function knockoutFormat(setting: KnockoutSetting | undefined, teams: TeamRow[], groupNames: string[]): "semis" | "final" {
  if (setting === "semis" || setting === "final") return setting
  const groups = groupNames.filter(g => teams.some(t => t.group === g))
  if (groups.length === 2) return "semis"
  const pool = groups.length === 1 ? teams.filter(t => t.group === groups[0]) : teams
  return pool.length >= 4 ? "semis" : "final"
}

export function computeBracket(teams: TeamRow[], fixtures: FixtureRow[], groupNames: string[], setting?: KnockoutSetting): Bracket | { unsupported: string } {
  const format = knockoutFormat(setting, teams, groupNames)
  const league = fixtures.filter(f => (f.stageKey ?? "league") === "league")
  const leagueLeft = league.filter(f => f.status !== "RESULT").length
  const groupStageDone = league.length > 0 && leagueLeft === 0
  // teams arrive sorted by points then net run rate
  const groups = groupNames.filter(g => teams.some(t => t.group === g))
  let pairs: [[string, TeamRow | undefined], [string, TeamRow | undefined]][]
  if (groups.length === 2) {
    const [ga, gb] = groups
    const A = teams.filter(t => t.group === ga), B = teams.filter(t => t.group === gb)
    pairs = [[[`${ga}1`, A[0]], [`${gb}2`, B[1]]], [[`${gb}1`, B[0]], [`${ga}2`, A[1]]]]
  } else if (groups.length <= 1) {
    const pool = groups.length === 1 ? teams.filter(t => t.group === groups[0]) : teams
    pairs = [[["#1", pool[0]], ["#4", pool[3]]], [["#2", pool[1]], ["#3", pool[2]]]]
  } else {
    return { unsupported: `The bracket supports 2 groups (top 2 of each reach the semi-finals). This tournament has ${groups.length} groups.` }
  }

  const slot = (seed: string, team: TeamRow | undefined): Slot =>
    ({ seed, team: team ?? null, teamName: team?.name ?? null, projected: !groupStageDone && !!team })
  const sameTie = (f: FixtureRow, x: string | null, y: string | null) => !!x && !!y && ((f.a === x && f.b === y) || (f.a === y && f.b === x))
  /** Puts a played / scheduled match into a tie: its real teams, scores and winner. */
  const fill = (tie: Tie, f: FixtureRow | null): Tie => {
    if (!f) return tie
    const side = (s: Slot, name: string, score: string): Slot => ({ ...s, teamName: name, projected: false, score: score !== "—" ? score : undefined, won: !!f.winner && f.winner === name })
    // keep each team on the side it was seeded on when possible
    const flip = tie.a.teamName === f.b || tie.b.teamName === f.a
    return { ...tie, fixture: f, a: flip ? side(tie.a, f.b, f.chase) : side(tie.a, f.a, f.score), b: flip ? side(tie.b, f.a, f.score) : side(tie.b, f.b, f.chase) }
  }

  // semi-finals: match scheduled "semi" fixtures to the ties (by teams, else in date order)
  const semiFixtures = fixtures.filter(f => f.stageKey === "semi")
  const used = new Set<string>()
  let semis: Tie[] = pairs.map(([[sa, ta], [sb, tb]], i) => ({ title: `Semi-final ${i + 1}`, a: slot(sa, ta), b: slot(sb, tb), fixture: null }))
  semis = semis.map(t => { const f = semiFixtures.find(x => !used.has(x.id) && sameTie(x, t.a.teamName, t.b.teamName)); if (f) used.add(f.id); return f ? fill(t, f) : t })
  semis = semis.map(t => { if (t.fixture) return t; const f = semiFixtures.find(x => !used.has(x.id)); if (f) used.add(f.id); return f ? fill(t, f) : t })

  // final: the two semi-final winners — or, without semi-finals, the top 2 of the table (A1 v B1 with groups)
  const winnerOf = (t: Tie) => t.fixture?.winner ?? null
  const pool = groups.length === 1 ? teams.filter(t => t.group === groups[0]) : teams
  let final: Tie = format === "final"
    ? groups.length === 2
      ? { title: "Final", a: slot(`${groups[0]}1`, teams.filter(t => t.group === groups[0])[0]), b: slot(`${groups[1]}1`, teams.filter(t => t.group === groups[1])[0]), fixture: null }
      : { title: "Final", a: slot("#1", pool[0]), b: slot("#2", pool[1]), fixture: null }
    : {
        title: "Final",
        a: { seed: "W SF1", team: null, teamName: winnerOf(semis[0]), projected: false },
        b: { seed: "W SF2", team: null, teamName: winnerOf(semis[1]), projected: false },
        fixture: null,
      }
  if (format === "final") semis = []
  const finalFixture = fixtures.find(f => f.stageKey === "final") ?? null
  final = fill(final, finalFixture)
  return { format, semis, final, champion: final.fixture?.winner ?? null, groupStageDone, leagueLeft, groups }
}
