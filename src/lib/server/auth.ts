import "server-only";
import crypto from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { asUser, one, q } from "./db";

/**
 * Authentication.
 *  - Supabase Auth (Google OAuth) when NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY are set.
 *    The user is verified server-side with supabase.auth.getUser() (never trusted from the client).
 *  - Local mode (no Supabase, not on Vercel): email + password stored in local_credentials (scrypt),
 *    for self-hosted single-machine use.
 * Every private query then runs through asUser(user.id) so RLS applies.
 */
export type User = { id: string; email: string | null; name: string; last_seen_at: string | null; prev_seen_at: string | null };

export const supabaseConfigured = () => !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
export const localAuthAllowed = () => !supabaseConfigured() && !process.env.VERCEL && process.env.MONA_LOCAL_AUTH !== "off";
export const authMode = (): "supabase" | "local" | "none" => (supabaseConfigured() ? "supabase" : localAuthAllowed() ? "local" : "none");

export const LOCAL_SESSION_COOKIE = "mona_session";
const SESSION_DAYS = 30;
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export async function supabaseServer() {
  const { createServerClient } = await import("@supabase/ssr");
  const store = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const c of list) store.set(c.name, c.value, c.options);
        } catch {
          // called from a Server Component: the middleware refreshes the session cookies instead
        }
      },
    },
  });
}

async function ensureProfile(id: string, email: string | null, name: string | null) {
  await q(
    `insert into profiles (id, email, display_name) values ($1,$2,$3)
     on conflict (id) do update set email = coalesce(excluded.email, profiles.email),
       display_name = coalesce(profiles.display_name, excluded.display_name)`,
    [id, email, name],
  );
}

/** Verified current user (memoised per request). */
export const currentUser = cache(async (): Promise<User | null> => {
  const mode = authMode();
  if (mode === "supabase") {
    const sb = await supabaseServer();
    const { data } = await sb.auth.getUser();
    const u = data.user;
    if (!u) return null;
    const name = (u.user_metadata?.full_name as string | undefined) ?? (u.user_metadata?.name as string | undefined) ?? null;
    await ensureProfile(u.id, u.email ?? null, name);
    const p = await one<User & { display_name: string | null }>("select id, email, display_name, last_seen_at, prev_seen_at from profiles where id = $1", [u.id]);
    return p ? { ...p, name: p.display_name ?? name ?? (u.email?.split("@")[0] ?? "") } : null;
  }
  if (mode === "local") {
    const v = (await cookies()).get(LOCAL_SESSION_COOKIE)?.value;
    if (!v) return null;
    const row = await one<User & { display_name: string | null; expires_at: string }>(
      `select p.id, p.email, p.display_name, p.last_seen_at, p.prev_seen_at, s.expires_at
       from local_sessions s join profiles p on p.id = s.user_id where s.id = $1`,
      [sha(v)],
    );
    if (!row || row.expires_at < new Date().toISOString()) return null;
    return { ...row, name: row.display_name ?? "" };
  }
  return null;
});

/** Records the visit; returns the previous-visit timestamp used by "Since your last visit". */
export async function touchVisit(u: User) {
  const now = Date.now();
  const last = u.last_seen_at ? Date.parse(u.last_seen_at) : 0;
  await asUser(u.id, (t) =>
    now - last > 30 * 60e3
      ? t.query("update profiles set prev_seen_at = last_seen_at, last_seen_at = now() where id = $1", [u.id])
      : t.query("update profiles set last_seen_at = now() where id = $1", [u.id]),
  );
  return now - last > 30 * 60e3 ? u.last_seen_at : u.prev_seen_at;
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) {
    const h = await headers();
    const next = h.get("x-mona-path") ?? "/";
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }
  return u;
}

export const apiUser = currentUser;

// ───────────────────────── local mode (self-hosted, no Supabase) ─────────────────────────
export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, s, h] = stored.split("$");
  if (alg !== "scrypt" || !s || !h) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(s, "base64"), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(h, "base64");
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}
export async function localUserCount() {
  return (await one<{ n: number }>("select count(*)::int n from local_credentials"))?.n ?? 0;
}
export async function createLocalUser(email: string, name: string, password: string): Promise<string> {
  const id = crypto.randomUUID();
  await q("insert into profiles (id, email, display_name) values ($1,$2,$3)", [id, email.toLowerCase().trim(), name.trim()]);
  await q("insert into local_credentials (user_id, email, password_hash) values ($1,$2,$3)", [id, email.toLowerCase().trim(), hashPassword(password)]);
  return id;
}
export async function findLocalCredentials(email: string) {
  return one<{ user_id: string; password_hash: string }>("select user_id, password_hash from local_credentials where email = $1", [email.toLowerCase().trim()]);
}
export async function startLocalSession(userId: string) {
  const id = crypto.randomBytes(32).toString("base64url");
  const exp = new Date(Date.now() + SESSION_DAYS * 86400e3);
  await q("insert into local_sessions (id, user_id, expires_at) values ($1,$2,$3)", [sha(id), userId, exp.toISOString()]);
  (await cookies()).set(LOCAL_SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && process.env.MONA_INSECURE_COOKIE !== "1",
    path: "/",
    expires: exp,
  });
}

export async function signOut() {
  if (authMode() === "supabase") {
    const sb = await supabaseServer();
    await sb.auth.signOut();
  }
  const c = await cookies();
  const v = c.get(LOCAL_SESSION_COOKIE)?.value;
  if (v) await q("delete from local_sessions where id = $1", [sha(v)]);
  c.delete(LOCAL_SESSION_COOKIE);
}

// ───────────────────────── user settings (private, RLS) ─────────────────────────
export async function getSetting<T>(userId: string, key: string, fallback: T): Promise<T> {
  const r = await asUser(userId, (t) => t.query<{ value: T }>("select value from user_settings where user_id = $1 and key = $2", [userId, key]));
  return r[0]?.value ?? fallback;
}
export async function setSetting(userId: string, key: string, value: unknown) {
  await asUser(userId, (t) =>
    t.query(
      "insert into user_settings (user_id, key, value) values ($1,$2,$3::jsonb) on conflict (user_id, key) do update set value = excluded.value",
      [userId, key, JSON.stringify(value)],
    ),
  );
}
