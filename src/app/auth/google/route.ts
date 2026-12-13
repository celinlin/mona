import { NextResponse } from "next/server";
import { supabaseConfigured, supabaseServer } from "@/lib/server/auth";
import { rateLimit } from "@/lib/server/ratelimit";

/**
 * Starts Google sign-in on the server, so the browser never receives a Supabase key.
 * Scopes: identity only (openid, email, profile). Anti-abuse: POST only, honeypot field, per-IP rate limit.
 */
export async function POST(req: Request) {
  const origin = new URL(req.url).origin;
  const back = (msg: string) => NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(msg)}`, origin), 303);
  if (!supabaseConfigured()) return back("Connexion indisponible");
  const form = await req.formData().catch(() => null);
  if (!form || String(form.get("website") ?? "") !== "") return back("Requête refusée");
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!rateLimit(`oauth:${ip}`, 10, 10 * 60_000)) return back("Trop de tentatives. Réessayez dans quelques minutes.");
  const next = String(form.get("next") ?? "/");
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  const sb = await supabaseServer();
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(safe)}`, scopes: "openid email profile", skipBrowserRedirect: true },
  });
  if (error || !data.url) return back(error?.message ?? "Connexion impossible");
  return NextResponse.redirect(data.url, 303);
}

export function GET(req: Request) {
  return NextResponse.redirect(new URL("/login", req.url), 303);
}
