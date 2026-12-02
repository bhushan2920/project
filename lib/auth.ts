"use client"

import { useEffect, useState } from "react"
import type { Session } from "@supabase/supabase-js"
import { supabase } from "@/lib/supabase"

export type Role = "admin" | "referee"
export type Profile = { id: string; name: string; role: Role }
export type AuthState = { session: Session | null; profile: Profile | null; loading: boolean }

/** Tracks the signed-in Supabase user and their row in public.profiles (which holds the role). */
export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>({ session: null, profile: null, loading: !!supabase })

  useEffect(() => {
    if (!supabase) return
    let cancelled = false
    const loadProfile = async (session: Session | null) => {
      if (!session) { if (!cancelled) setState({ session: null, profile: null, loading: false }); return }
      const { data, error } = await supabase!.from("profiles").select("id,name,role").eq("id", session.user.id).maybeSingle()
      if (error) console.error("Profile load failed:", error.message)
      if (!cancelled) setState({ session, profile: (data as Profile) ?? null, loading: false })
    }
    supabase.auth.getSession().then(({ data }) => loadProfile(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => { loadProfile(session) })
    return () => { cancelled = true; sub.subscription.unsubscribe() }
  }, [])

  return state
}

export async function signIn(email: string, password: string) {
  if (!supabase) throw new Error("Supabase is not configured. Add the anon key to .env.local.")
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) throw new Error(error.message)
}

export async function signOut() {
  await supabase?.auth.signOut()
}
