"use client"

import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Check, ChevronDown } from "lucide-react"

type Opt = { value: string; label: string; disabled: boolean }
type Props = {
  value: string
  /** Same shape as a native select's change event, so existing handlers keep working. */
  onChange?: (e: { target: { value: string } }) => unknown
  children: ReactNode
  disabled?: boolean
  required?: boolean
  className?: string
  title?: string
  "aria-label"?: string
}

const textOf = (n: ReactNode): string =>
  n === null || n === undefined || typeof n === "boolean" ? "" :
  typeof n === "string" || typeof n === "number" ? String(n) :
  Array.isArray(n) ? n.map(textOf).join("") :
  isValidElement(n) ? textOf((n.props as { children?: ReactNode }).children) : ""

/** Collects <option> children (also inside arrays / fragments). */
function readOptions(children: ReactNode): Opt[] {
  const out: Opt[] = []
  const walk = (nodes: ReactNode) => Children.forEach(nodes, ch => {
    if (!isValidElement(ch)) return
    const el = ch as ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>
    if (el.type === "option") out.push({ value: String(el.props.value ?? textOf(el.props.children)), label: textOf(el.props.children), disabled: !!el.props.disabled })
    else walk(el.props.children)
  })
  walk(children)
  return out
}

/**
 * Styled dropdown used everywhere instead of the browser's plain <select>.
 * Takes the same <option> children and onChange(e => e.target.value) as a native select.
 */
export default function Select({ value, onChange, children, disabled, required, className, title, "aria-label": ariaLabel }: Props) {
  const options = readOptions(children)
  const current = options.find(o => o.value === value)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxH: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLUListElement>(null)
  const listId = useId()

  // place the menu under the button (or above it when there is no room), inside the screen
  const place = () => {
    const r = btn.current?.getBoundingClientRect(); if (!r) return
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12
    const want = Math.min(320, options.length * 44 + 12)
    const width = Math.max(r.width, 180)
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    setPos(below >= Math.min(want, 200) || below >= above
      ? { left, width, top: r.bottom + 6, maxH: Math.min(320, below) }
      : { left, width, bottom: window.innerHeight - r.top + 6, maxH: Math.min(320, above) })
  }
  useLayoutEffect(() => { if (open) place() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, options.findIndex(o => o.value === value)))
    const away = (e: PointerEvent) => { const t = e.target as Node; if (!btn.current?.contains(t) && !menu.current?.contains(t)) setOpen(false) }
    const move = (e: Event) => { if (menu.current && e.target instanceof Node && menu.current.contains(e.target)) return; place() }
    document.addEventListener("pointerdown", away)
    window.addEventListener("resize", place); window.addEventListener("scroll", move, true)
    return () => { document.removeEventListener("pointerdown", away); window.removeEventListener("resize", place); window.removeEventListener("scroll", move, true) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // keep the highlighted option in view
  useEffect(() => { if (open) menu.current?.querySelectorAll("li")[active]?.scrollIntoView({ block: "nearest" }) }, [active, open])

  const choose = (o: Opt) => { if (o.disabled) return; setOpen(false); btn.current?.focus(); if (o.value !== value) onChange?.({ target: { value: o.value } }) }
  const step = (dir: 1 | -1) => setActive(i => { let j = i; for (let k = 0; k < options.length; k++) { j = (j + dir + options.length) % options.length; if (!options[j].disabled) return j } return i })
  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return
    if (!open) { if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); setOpen(true) } return }
    if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") e.preventDefault(); setOpen(false); return } // an open menu eats Escape (a dialog around it stays open)
    if (e.key === "ArrowDown") { e.preventDefault(); step(1) }
    else if (e.key === "ArrowUp") { e.preventDefault(); step(-1) }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const o = options[active]; if (o) choose(o) }
    else if (e.key.length === 1) { const i = options.findIndex(o => !o.disabled && o.label.toLowerCase().startsWith(e.key.toLowerCase())); if (i >= 0) setActive(i) }
  }
  // grey only for prompts like "Select team"; "All matches" / "Everything" are real choices
  const placeholder = !current || (current.value === "" && /^(select|choose)/i.test(current.label))

  return <span className={`ui-select ${open ? "open" : ""} ${disabled ? "is-disabled" : ""} ${className ?? ""}`}>
    <button ref={btn} type="button" className={`ui-select-btn ${placeholder ? "placeholder" : ""}`} disabled={disabled} title={title ?? current?.label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={ariaLabel}
      onClick={() => setOpen(o => !o)} onKeyDown={onKey}>
      <span className="ui-select-value">{current?.label ?? "Select"}</span>
      <ChevronDown size={16} className="ui-select-chev" aria-hidden="true"/>
    </button>
    {/* keeps the browser's "please choose" check for required fields */}
    {required && <select className="ui-select-native" required value={value} onChange={() => {}} tabIndex={-1} aria-hidden="true">
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>}
    {open && pos && createPortal(
      <ul ref={menu} id={listId} role="listbox" className="ui-select-menu" aria-label={ariaLabel}
        style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH }}>
        {options.length === 0 && <li className="ui-select-empty">No options</li>}
        {options.map((o, i) => <li key={`${o.value}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
          className={`${o.value === value ? "selected" : ""} ${i === active ? "active" : ""} ${o.disabled ? "disabled" : ""}`}
          onPointerEnter={() => !o.disabled && setActive(i)} onClick={() => choose(o)}>
          <span>{o.label}</span>{o.value === value && <Check size={15} aria-hidden="true"/>}
        </li>)}
      </ul>, document.body)}
  </span>
}
