type BallLike = { runs_off_bat: number; extra_type: string; extra_runs: number; wicket_type: string | null }

const SUFFIX: Record<string, string> = { wide: "wd", noball: "nb", bye: "b", legbye: "lb" }
const HOW: Record<string, string> = {
  bowled: "bowled", caught: "caught", lbw: "lbw", run_out: "run out", stumped: "stumped",
  hit_wicket: "hit wicket", retired_out: "retired out", obstructing_field: "obstructing the field",
}

/**
 * Short label for a delivery, like a scorebook:
 * "4", "1wd", "2nb", "W", and when a wicket falls on a ball that also scored, both: "1nb+W", "1+W".
 */
export function ballLabel(b: BallLike) {
  if (b.extra_type === "retired") return "Ret"
  const runs = b.runs_off_bat + b.extra_runs
  const base = `${runs}${SUFFIX[b.extra_type] ?? ""}`
  if (!b.wicket_type) return base
  return runs === 0 && b.extra_type === "none" ? "W" : `${base}+W`
}

/** Longer description for tooltips: "No-ball + 1 run, run out". */
export function ballDescription(b: BallLike) {
  if (b.extra_type === "retired") return "Retired out (between deliveries, not a ball)"
  const parts: string[] = []
  if (b.extra_type === "wide") parts.push(b.extra_runs > 1 ? `Wide + ${b.extra_runs - 1} run${b.extra_runs - 1 === 1 ? "" : "s"}` : "Wide")
  else if (b.extra_type === "noball") parts.push(b.runs_off_bat ? `No-ball + ${b.runs_off_bat} off the bat` : "No-ball")
  else if (b.extra_type === "bye" || b.extra_type === "legbye") parts.push(`${b.extra_runs} ${b.extra_type === "bye" ? "bye" : "leg-bye"}${b.extra_runs === 1 ? "" : "s"}`)
  else parts.push(`${b.runs_off_bat} run${b.runs_off_bat === 1 ? "" : "s"}`)
  if (b.wicket_type) parts.push(`wicket (${HOW[b.wicket_type] ?? b.wicket_type})`)
  return parts.join(", ")
}

type CreaseBall = BallLike & { striker_id: string; non_striker_id: string; player_out_id: string | null }

/**
 * The two batters at the crease after `last`, given how many legal balls the innings has had (including `last`).
 * null = a new batter is still to come in (the previous one was out or retired).
 */
export function creaseAfter(last: CreaseBall | undefined, legalBalls: number): { striker: string | null; nonStriker: string | null } {
  if (!last) return { striker: null, nonStriker: null }
  let s: string | null = last.striker_id, ns: string | null = last.non_striker_id
  if (last.extra_type !== "retired") {
    // runs the batters ran: off the bat, byes / leg-byes, and extra runs on top of the wide / no-ball penalty
    const ran = last.runs_off_bat + (last.extra_type === "bye" || last.extra_type === "legbye" ? last.extra_runs : last.extra_type === "wide" || last.extra_type === "noball" ? last.extra_runs - 1 : 0)
    const boundary = last.runs_off_bat === 4 || last.runs_off_bat === 6 // not run: no change of ends
    if (!boundary && ran % 2 === 1) [s, ns] = [ns, s]
    const legalBall = last.extra_type !== "wide" && last.extra_type !== "noball"
    if (legalBall && legalBalls > 0 && legalBalls % 6 === 0) [s, ns] = [ns, s] // over finished: ends swap
  }
  if (last.player_out_id === s) s = null
  if (last.player_out_id === ns) ns = null
  return { striker: s, nonStriker: ns }
}
