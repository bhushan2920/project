"use client"

import { useState, type FormEvent } from "react"
import { ArrowRight, X } from "lucide-react"
import { signIn } from "@/lib/auth"

export default function SignInDialog({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await signIn(email.trim(), password)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="auth-backdrop" onClick={onClose}>
    <form className="auth-dialog" onClick={e => e.stopPropagation()} onSubmit={submit} aria-labelledby="auth-title">
      <div className="auth-head">
        <div><div className="section-kicker">ADMIN & REFEREE</div><h2 id="auth-title">Sign in</h2></div>
        <button type="button" className="auth-close" onClick={onClose} aria-label="Close"><X size={16}/></button>
      </div>
      <label>Email<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} autoFocus/></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}/></label>
      {error && <p className="auth-error">{error}</p>}
      <button type="submit" className="auth-submit" disabled={busy}>{busy ? "Signing in…" : <>Sign in <ArrowRight size={14}/></>}</button>
      <p className="auth-note">Viewers don’t need an account. Accounts are created by the tournament admin.</p>
    </form>
  </div>
}
