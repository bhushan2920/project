/**
 * Draws a shareable match-summary image (PNG): result, chosen awards, top 3 batters and bowlers per innings.
 * Pure canvas drawing — no extra libraries.
 */

type Team = { id: string; name: string; short_name: string }
type Player = { id: string; team_id: string; name: string }
type Ball = {
  id: number; innings: number; striker_id: string; non_striker_id: string; bowler_id: string
  runs_off_bat: number; extra_type: string; extra_runs: number; wicket_type: string | null; player_out_id: string | null; fielder_id: string | null
}
export type ScorecardInput = {
  title: string            // "Friday Turf"
  when: string             // "Fri, 4 Dec · 8:00 pm · 10 overs"
  umpire?: string | null
  result: string           // "Savage Squad won by 11 runs"
  teams: Team[]
  players: Player[]
  balls: Ball[]
  battingIn: (innings: number) => string | null
  superOvers: number
  awards: { label: string; name: string; detail: string }[]
}

const W = 1080, PAD = 48
const C = { bg: "#f4f6f8", card: "#ffffff", ink: "#1d271e", muted: "#6d736c", line: "#e8eae5", brand: "#155b84", soft: "#eaf3f8", gold: "#8a5a00", goldBg: "#fff7e6", red: "#a8343f" }
const legal = (b: Ball) => b.extra_type !== "wide" && b.extra_type !== "noball" && b.extra_type !== "retired"
const ov = (n: number) => `${Math.floor(n / 6)}.${n % 6}`

function inningsData(balls: Ball[], innings: number, name: (id: string | null) => string) {
  const list = balls.filter(b => b.innings === innings)
  const order: string[] = []
  for (const b of list) for (const id of [b.striker_id, b.non_striker_id]) if (!order.includes(id)) order.push(id)
  const last = list[list.length - 1]
  const atCrease = last ? [last.striker_id, last.non_striker_id].filter(id => id !== last.player_out_id) : []
  const batting = order.map(id => {
    const faced = list.filter(b => b.striker_id === id)
    const out = list.find(b => b.player_out_id === id)
    const runs = faced.reduce((s, b) => s + b.runs_off_bat, 0)
    const bf = faced.filter(b => b.extra_type !== "wide" && b.extra_type !== "retired").length
    let how = "not out"
    if (out) {
      const bw = name(out.bowler_id), f = name(out.fielder_id)
      how = ({ bowled: `b ${bw}`, caught: out.fielder_id === out.bowler_id ? `c & b ${bw}` : `c ${f} b ${bw}`, lbw: `lbw b ${bw}`, run_out: out.fielder_id ? `run out (${f})` : "run out", stumped: `st ${f} b ${bw}`, hit_wicket: `hit wicket b ${bw}`, retired_out: "retired out", obstructing_field: "obstructing the field" } as Record<string, string>)[out.wicket_type!] ?? out.wicket_type!
    } else if (!atCrease.includes(id)) how = "retired hurt"
    return { name: name(id), how, runs, bf, fours: faced.filter(b => b.runs_off_bat === 4).length, sixes: faced.filter(b => b.runs_off_bat === 6).length, out: !!out }
  })
  const bowlerIds: string[] = []
  for (const b of list) if (b.extra_type !== "retired" && !bowlerIds.includes(b.bowler_id)) bowlerIds.push(b.bowler_id)
  const bowling = bowlerIds.map(id => {
    const l = list.filter(b => b.bowler_id === id && b.extra_type !== "retired")
    const lg = l.filter(legal).length
    const runs = l.reduce((s, b) => s + b.runs_off_bat + (b.extra_type === "bye" || b.extra_type === "legbye" ? 0 : b.extra_runs), 0)
    const wk = l.filter(b => b.wicket_type && !["run_out", "retired_out", "obstructing_field"].includes(b.wicket_type)).length
    return { name: name(id), overs: ov(lg), runs, wk, econ: lg ? (runs / (lg / 6)).toFixed(2) : "0.00" }
  })
  const sum = (t: string) => list.filter(b => b.extra_type === t).reduce((s, b) => s + b.extra_runs, 0)
  const extras = { wd: sum("wide"), nb: sum("noball"), b: sum("bye"), lb: sum("legbye") }
  const total = { runs: list.reduce((s, b) => s + b.runs_off_bat + b.extra_runs, 0), wkts: list.filter(b => b.wicket_type).length, legal: list.filter(legal).length }
  return { batting, bowling, extras, total, any: list.length > 0 }
}

/**
 * Returns a PNG blob of the match summary: result, chosen awards and, for each innings,
 * the top 3 batters and top 3 bowlers. Fixed, compact size whatever the number of overs or players.
 */
export async function renderScorecard(input: ScorecardInput): Promise<Blob> {
  const name = (id: string | null) => input.players.find(p => p.id === id)?.name ?? "—"
  const team = (id: string | null) => input.teams.find(t => t.id === id)
  const inns = [1, 2].map(i => {
    const d = inningsData(input.balls, i, name)
    const bat = [...d.batting].filter(b => b.bf > 0 || b.runs > 0).sort((a, b) => b.runs - a.runs || a.bf - b.bf).slice(0, 3)
    const bowl = [...d.bowling].sort((a, b) => b.wk - a.wk || a.runs - b.runs).slice(0, 3)
    return { i, team: team(input.battingIn(i)), bowlingTeam: team(input.battingIn(i === 1 ? 2 : 1)), total: d.total, any: d.any, bat, bowl }
  }).filter(x => x.any)
  const so = Array.from({ length: input.superOvers }, (_, k) => k + 1).map(k => ({ k, a: inningsData(input.balls, 2 * k + 1, name), b: inningsData(input.balls, 2 * k + 2, name), ta: team(input.battingIn(2 * k + 1)), tb: team(input.battingIn(2 * k + 2)) })).filter(s => s.a.any)

  const LINE = 54, INN = 96 + 3 * LINE + 24      // innings card: title + header row + 3 lines
  let H = PAD + 150 + 24 + 150 + 24               // header, scores + result
  if (input.awards.length) H += 128 + 24
  H += inns.length * (INN + 24)
  if (so.length) H += 60 + so.length * 40 + 24
  H += 40 + PAD

  const canvas = document.createElement("canvas")
  const scale = 2 // the summary is small enough to always be sharp
  canvas.width = W * scale; canvas.height = H * scale
  const g = canvas.getContext("2d")!
  g.scale(scale, scale)
  const font = (size: number, weight = 400) => `${weight} ${size}px Arial, Helvetica, sans-serif`
  const text = (str: string, x: number, y: number, size: number, color = C.ink, weight = 400, align: CanvasTextAlign = "left", maxW?: number) => {
    g.font = font(size, weight); g.fillStyle = color; g.textAlign = align; g.textBaseline = "alphabetic"
    if (maxW && g.measureText(str).width > maxW) { while (str.length > 1 && g.measureText(str + "…").width > maxW) str = str.slice(0, -1); str += "…" }
    g.fillText(str, x, y)
  }
  const box = (x: number, y: number, w: number, h: number, fill: string, r = 18, stroke?: string) => {
    g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = fill; g.fill(); if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke() }
  }
  const hr = (y: number, x1: number, x2: number) => { g.strokeStyle = C.line; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x1, y); g.lineTo(x2, y); g.stroke() }

  g.fillStyle = C.bg; g.fillRect(0, 0, W, H)
  let y = PAD

  // header band
  box(PAD, y, W - 2 * PAD, 150, C.brand, 24)
  text("🏏  MATCH SUMMARY", PAD + 32, y + 50, 22, "#cfe3ef", 700)
  text(input.title, PAD + 32, y + 96, 40, "#ffffff", 700, "left", W - 2 * PAD - 64)
  text(`${input.when}${input.umpire ? ` · Umpire: ${input.umpire}` : ""}`, PAD + 32, y + 130, 20, "#cfe3ef", 400, "left", W - 2 * PAD - 64)
  y += 150 + 24

  // scores + result
  box(PAD, y, W - 2 * PAD, 150, C.card, 20, C.line)
  inns.forEach((x, k) => {
    const yy = y + 52 + k * 46
    text(x.team?.name ?? "—", PAD + 28, yy, 28, C.ink, 700, "left", 560)
    text(`${x.total.runs}/${x.total.wkts}`, W - PAD - 160, yy, 34, C.ink, 800, "right")
    text(`(${ov(x.total.legal)} ov)`, W - PAD - 28, yy, 20, C.muted, 400, "right")
  })
  text(input.result, PAD + 28, y + 132, 22, C.brand, 800, "left", W - 2 * PAD - 56)
  y += 150 + 24

  // awards
  if (input.awards.length) {
    const n = input.awards.length, gap = 16, w = (W - 2 * PAD - gap * (n - 1)) / n
    input.awards.forEach((a, i) => {
      const x = PAD + i * (w + gap)
      box(x, y, w, 128, i === 0 ? C.goldBg : C.card, 18, i === 0 ? "#f3e3bf" : C.line)
      text(a.label.toUpperCase(), x + 20, y + 36, 15, i === 0 ? C.gold : a.label.includes("bowler") ? C.red : C.brand, 800, "left", w - 40)
      text(a.name, x + 20, y + 74, 24, C.ink, 700, "left", w - 40)
      text(a.detail, x + 20, y + 106, 18, C.muted, 400, "left", w - 40)
    })
    y += 128 + 24
  }

  // each innings: top 3 batters | top 3 bowlers
  const half = (W - 2 * PAD - 56 - 24) / 2
  const leftX = PAD + 28, rightX = leftX + half + 24
  for (const x of inns) {
    box(PAD, y, W - 2 * PAD, INN, C.card, 20, C.line)
    text(`${x.team?.name ?? "—"} innings`, leftX, y + 46, 24, C.brand, 800, "left", 620)
    text(`${x.total.runs}/${x.total.wkts} (${ov(x.total.legal)} ov)`, W - PAD - 28, y + 46, 22, C.ink, 800, "right")
    const top = y + 70
    box(leftX - 12, top, half + 12, 34, C.soft, 9); box(rightX - 12, top, half + 24, 34, "#fbeef0", 9)
    text(`TOP BATTERS · ${x.team?.short_name ?? ""}`, leftX, top + 23, 14, C.brand, 800)
    text("R (B)", leftX + half - 12, top + 23, 14, C.brand, 800, "right")
    text(`TOP BOWLERS · ${x.bowlingTeam?.short_name ?? ""}`, rightX, top + 23, 14, C.red, 800)
    text("W-R (O)", rightX + half, top + 23, 14, C.red, 800, "right")
    for (let r = 0; r < 3; r++) {
      const yy = top + 34 + r * LINE
      const b = x.bat[r], w = x.bowl[r]
      if (b) {
        text(b.name, leftX, yy + 28, 21, C.ink, 700, "left", half - 150)
        text(b.how === "not out" ? "not out" : b.how, leftX, yy + 47, 14, C.muted, 400, "left", half - 150)
        text(`${b.runs}${b.how === "not out" ? "*" : ""}`, leftX + half - 62, yy + 36, 24, C.ink, 800, "right")
        text(`(${b.bf})`, leftX + half - 12, yy + 36, 18, C.muted, 400, "right")
      }
      if (w) {
        text(w.name, rightX, yy + 36, 21, C.ink, 700, "left", half - 150)
        text(`${w.wk}-${w.runs}`, rightX + half - 58, yy + 36, 24, w.wk ? C.red : C.ink, 800, "right")
        text(`(${w.overs})`, rightX + half, yy + 36, 18, C.muted, 400, "right")
      }
      if (r < 2) { hr(yy + LINE, leftX, leftX + half - 12); hr(yy + LINE, rightX, rightX + half) }
    }
    y += INN + 24
  }

  // super overs
  if (so.length) {
    const h = 60 + so.length * 40
    box(PAD, y, W - 2 * PAD, h, C.card, 20, C.line)
    text("Super over" + (so.length > 1 ? "s" : ""), PAD + 28, y + 42, 22, C.brand, 800)
    so.forEach((s2, i) => text(`${so.length > 1 ? `SO ${s2.k}: ` : ""}${s2.ta?.short_name} ${s2.a.total.runs}/${s2.a.total.wkts} (${ov(s2.a.total.legal)}) · ${s2.tb?.short_name} ${s2.b.any ? `${s2.b.total.runs}/${s2.b.total.wkts} (${ov(s2.b.total.legal)})` : "yet to bat"}`, PAD + 28, y + 80 + i * 40, 20, C.ink))
    y += h + 24
  }

  text("Cricket Tournaments · live scores & stats", W / 2, y + 26, 18, C.muted, 400, "center")
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("Could not create the image")), "image/png"))
}

/** Shares the image (phone share sheet) or, where that is not possible, downloads it. */
export async function shareOrDownload(blob: Blob, fileName: string, title: string, preferShare: boolean) {
  const file = new File([blob], fileName, { type: "image/png" })
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
  if (preferShare && nav.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return "shared" } catch (e) { if ((e as Error).name === "AbortError") return "cancelled" }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a"); a.href = url; a.download = fileName
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  return "downloaded"
}
