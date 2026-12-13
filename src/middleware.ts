import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/**
 * - Refreshes the Supabase session cookies (when Supabase is configured).
 * - Exposes the requested path to server components (redirect after login).
 * Authorisation itself is enforced server-side (requireUser / apiUser) and by RLS in the database:
 * the middleware never decides alone who can read private data.
 */
/** Anti-abuse: per-IP sliding window on every write (API calls, sign-in). Per instance; routes add their own finer limits. */
const WRITE_LIMIT = 120;
const WINDOW_MS = 60_000;
const writes = new Map<string, number[]>();
function allowWrite(ip: string) {
  const now = Date.now();
  const arr = (writes.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  const ok = arr.length < WRITE_LIMIT;
  if (ok) arr.push(now);
  writes.set(ip, arr);
  if (writes.size > 10_000) writes.clear();
  return ok;
}

export async function middleware(req: NextRequest) {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
    if (!allowWrite(ip)) {
      return NextResponse.json({ error: "Trop de requêtes. Réessayez dans une minute." }, { status: 429, headers: { "Retry-After": "60" } });
    }
  }
  const reqHeaders = new Headers(req.headers);
  reqHeaders.set("x-mona-path", req.nextUrl.pathname + req.nextUrl.search);
  let res = NextResponse.next({ request: { headers: reqHeaders } });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url && key) {
    const sb = createServerClient(url, key, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => {
          for (const c of list) req.cookies.set(c.name, c.value);
          res = NextResponse.next({ request: { headers: reqHeaders } });
          for (const c of list) res.cookies.set(c.name, c.value, c.options);
        },
      },
    });
    await sb.auth.getUser();
  }

  // security headers (CSP, HSTS, …) are set for every route in next.config.ts
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|icon-192.png|icon-512.png|apple-icon.png|opengraph-image|robots.txt|sitemap.xml|manifest.webmanifest|duckdb/).*)"] };
