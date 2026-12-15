"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { AlertTriangle, CircleHelp, Info, X } from "lucide-react"

type Tone = "default" | "danger" | "info"
type BaseOptions = { title: string; message?: ReactNode; confirmLabel?: string; cancelLabel?: string; tone?: Tone }
export type ConfirmOptions = BaseOptions
export type PromptOptions = BaseOptions & {
  label?: string; defaultValue?: string; placeholder?: string
  inputType?: "text" | "password"; minLength?: number; maxLength?: number
}
export type NoticeOptions = { title: string; message?: ReactNode; tone?: Tone; okLabel?: string }
export type ChoiceOption = { value: string; label: string; note?: string; disabled?: boolean }
export type ChooseOptions = BaseOptions & { label?: string; options: ChoiceOption[]; emptyText?: string }

type Request =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: "prompt"; opts: PromptOptions; resolve: (v: string | null) => void }
  | { kind: "notice"; opts: NoticeOptions; resolve: () => void }
  | { kind: "choose"; opts: ChooseOptions; resolve: (v: string | null) => void }

type DialogApi = {
  /** Yes / no question. Resolves true when confirmed. */
  confirm: (opts: ConfirmOptions) => Promise<boolean>
  /** Asks for a value. Resolves the text, or null when cancelled. */
  prompt: (opts: PromptOptions) => Promise<string | null>
  /** Information the user only needs to acknowledge. */
  notice: (opts: NoticeOptions) => Promise<void>
  /** Pick one item from a list (tap to select, then confirm). Resolves the value, or null when cancelled. */
  choose: (opts: ChooseOptions) => Promise<string | null>
}

const DialogContext = createContext<DialogApi | null>(null)

/** In-app replacement for window.alert / confirm / prompt, consistent with the rest of the UI. */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Request[]>([])
  const push = useCallback((r: Request) => setQueue(q => [...q, r]), [])
  const api: DialogApi = {
    confirm: opts => new Promise<boolean>(resolve => push({ kind: "confirm", opts, resolve })),
    prompt: opts => new Promise<string | null>(resolve => push({ kind: "prompt", opts, resolve })),
    notice: opts => new Promise<void>(resolve => push({ kind: "notice", opts, resolve })),
    choose: opts => new Promise<string | null>(resolve => push({ kind: "choose", opts, resolve })),
  }
  const current = queue[0]
  const close = () => setQueue(q => q.slice(1))
  return <DialogContext.Provider value={api}>
    {children}
    {current && <DialogView key={queue.length + current.opts.title} request={current} onDone={close}/>}
  </DialogContext.Provider>
}

export function useDialog(): DialogApi {
  const ctx = useContext(DialogContext)
  if (ctx) return ctx
  // Fallback outside the provider (should not happen in the app)
  return {
    confirm: async o => window.confirm(`${o.title}${typeof o.message === "string" ? `\n\n${o.message}` : ""}`),
    prompt: async o => window.prompt(o.title, o.defaultValue ?? ""),
    notice: async o => { window.alert(`${o.title}${typeof o.message === "string" ? `\n\n${o.message}` : ""}`) },
    choose: async () => null,
  }
}

function DialogView({ request, onDone }: { request: Request; onDone: () => void }) {
  const opts = request.opts
  const tone: Tone = opts.tone ?? (request.kind === "notice" ? "info" : "default")
  const [value, setValue] = useState(request.kind === "prompt" ? request.opts.defaultValue ?? "" : "")
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const okRef = useRef<HTMLButtonElement>(null)

  const cancel = () => {
    if (request.kind === "confirm") request.resolve(false)
    else if (request.kind === "prompt" || request.kind === "choose") request.resolve(null)
    else request.resolve()
    onDone()
  }
  const ok = () => {
    if (request.kind === "prompt") {
      const v = value.trim()
      const min = request.opts.minLength ?? 1
      if (v.length < min) { setError(min > 1 ? `Enter at least ${min} characters.` : "This field is required."); inputRef.current?.focus(); return }
      request.resolve(v)
    } else if (request.kind === "choose") {
      if (!value) { setError(request.opts.options.some(o => !o.disabled) ? "Tap a name to select it." : "Nobody can be selected."); return }
      request.resolve(value)
    } else if (request.kind === "confirm") request.resolve(true)
    else request.resolve()
    onDone()
  }

  useEffect(() => {
    (request.kind === "prompt" ? inputRef.current : okRef.current)?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); cancel() } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const Icon = tone === "danger" ? AlertTriangle : tone === "info" ? Info : CircleHelp
  const okLabel = request.kind === "notice" ? (request.opts.okLabel ?? "OK") : (opts as BaseOptions).confirmLabel ?? (request.kind === "prompt" ? "Save" : request.kind === "choose" ? "Select" : "Confirm")
  const cancelLabel = request.kind === "notice" ? null : (opts as BaseOptions).cancelLabel ?? "Cancel"

  return <div className="dlg-backdrop" onClick={cancel}>
    <form className={`dlg dlg-${tone}`} role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); ok() }}>
      <div className="dlg-head">
        <span className="dlg-icon"><Icon size={18}/></span>
        <h2 id="dlg-title">{opts.title}</h2>
        <button type="button" className="dlg-x" onClick={cancel} aria-label="Close"><X size={16}/></button>
      </div>
      {opts.message && <div className="dlg-body">{opts.message}</div>}
      {request.kind === "choose" && <div className="dlg-field">{request.opts.label && <span>{request.opts.label}</span>}
        {request.opts.options.length === 0
          ? <span className="dlg-empty">{request.opts.emptyText ?? "No one to choose."}</span>
          : <div className="dlg-choices" role="radiogroup" aria-label={request.opts.label ?? opts.title}>
              {request.opts.options.map(o => <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled}
                className={`dlg-choice ${value === o.value ? "on" : ""}`} onClick={() => { setValue(o.value); setError(null) }}>
                <b>{o.label}</b>{o.note && <small>{o.note}</small>}
              </button>)}
            </div>}
        {error && <span className="dlg-error">{error}</span>}
      </div>}
      {request.kind === "prompt" && <label className="dlg-field">{request.opts.label ?? "Value"}
        <input ref={inputRef} type={request.opts.inputType ?? "text"} value={value} placeholder={request.opts.placeholder}
          maxLength={request.opts.maxLength} onChange={e => { setValue(e.target.value); setError(null) }} autoComplete="off"/>
        {error && <span className="dlg-error">{error}</span>}
      </label>}
      <div className="dlg-actions">
        {cancelLabel && <button type="button" className="btn-ghost" onClick={cancel}>{cancelLabel}</button>}
        <button ref={okRef} type="submit" className={tone === "danger" ? "btn-danger" : "btn-primary"}>{okLabel}</button>
      </div>
    </form>
  </div>
}
