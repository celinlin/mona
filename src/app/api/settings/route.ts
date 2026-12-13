import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser, setSetting } from "@/lib/server/auth";

/** Whitelisted per-user preferences (stored in user_settings, protected by RLS). */
const Schema = z.object({
  ai_send_documents: z.boolean().optional(),
  ai_enabled: z.boolean().optional(),
});

export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Connexion requise" }, { status: 401 });
  const r = Schema.safeParse(await req.json().catch(() => null));
  if (!r.success) return NextResponse.json({ error: "Réglage inconnu" }, { status: 400 });
  for (const [k, v] of Object.entries(r.data)) if (v !== undefined) await setSetting(u.id, k, v);
  return NextResponse.json({ ok: true });
}
