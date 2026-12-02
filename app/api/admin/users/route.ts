import { createClient } from "@supabase/supabase-js"
import { NextResponse, type NextRequest } from "next/server"

// Server-only: the secret key never reaches the browser (no NEXT_PUBLIC_ prefix).
const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY

function adminClient() {
  if (!secret) return null
  return createClient(url, secret, { auth: { autoRefreshToken: false, persistSession: false } })
}

/** Verifies the caller's access token belongs to a profile with role = admin. */
async function requireAdmin(req: NextRequest) {
  const db = adminClient()
  if (!db) return { error: NextResponse.json({ error: "Server is missing SUPABASE_SECRET_KEY in .env.local" }, { status: 500 }) }
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "")
  if (!token) return { error: NextResponse.json({ error: "Not signed in" }, { status: 401 }) }
  const { data: userData, error: userError } = await db.auth.getUser(token)
  if (userError || !userData.user) return { error: NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 }) }
  const { data: profile } = await db.from("profiles").select("role").eq("id", userData.user.id).maybeSingle()
  if (profile?.role !== "admin") return { error: NextResponse.json({ error: "Only admins can manage users" }, { status: 403 }) }
  return { db, callerId: userData.user.id }
}

/** Lists every login with its profile, so admins can see emails. */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ("error" in auth) return auth.error
  const { data, error } = await auth.db.auth.admin.listUsers({ perPage: 1000 })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const { data: profiles } = await auth.db.from("profiles").select("id,name,role")
  const byId = new Map((profiles ?? []).map(p => [p.id, p]))
  return NextResponse.json({
    users: data.users.map(u => ({ id: u.id, email: u.email, name: byId.get(u.id)?.name ?? null, role: byId.get(u.id)?.role ?? null, lastSignIn: u.last_sign_in_at })),
  })
}

/** Creates a confirmed login and its profile row. Body: { email, password, name, role } */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ("error" in auth) return auth.error
  const body = await req.json().catch(() => ({}))
  const email = String(body.email ?? "").trim().toLowerCase()
  const password = String(body.password ?? "")
  const name = String(body.name ?? "").trim()
  const role = body.role === "admin" ? "admin" : "referee"
  if (!email || !name) return NextResponse.json({ error: "Name and email are required" }, { status: 400 })
  if (password.length < 6) return NextResponse.json({ error: "Password must be at least 6 characters" }, { status: 400 })

  const { data, error } = await auth.db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } })
  if (error || !data.user) return NextResponse.json({ error: error?.message ?? "Could not create user" }, { status: 400 })
  const { error: profileError } = await auth.db.from("profiles").upsert({ id: data.user.id, name, role })
  if (profileError) {
    await auth.db.auth.admin.deleteUser(data.user.id)
    return NextResponse.json({ error: profileError.message }, { status: 500 })
  }
  return NextResponse.json({ id: data.user.id })
}

/** Resets a user's password. Body: { id, password } */
export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ("error" in auth) return auth.error
  const body = await req.json().catch(() => ({}))
  const password = String(body.password ?? "")
  if (!body.id || password.length < 6) return NextResponse.json({ error: "Password must be at least 6 characters" }, { status: 400 })
  const { error } = await auth.db.auth.admin.updateUserById(String(body.id), { password })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}

/** Deletes a login (its profile is removed by the cascade). Query: ?id=<uuid> */
export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ("error" in auth) return auth.error
  const id = req.nextUrl.searchParams.get("id")
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 })
  if (id === auth.callerId) return NextResponse.json({ error: "You cannot delete your own account" }, { status: 400 })
  const { error } = await auth.db.auth.admin.deleteUser(id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ ok: true })
}
