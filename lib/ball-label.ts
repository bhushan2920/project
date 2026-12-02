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
