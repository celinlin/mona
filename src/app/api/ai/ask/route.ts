import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { ask } from "@/lib/server/ai/assistant";
import { rateLimit } from "@/lib/server/ratelimit";

export const maxDuration = 300;
const Body = z.object({
  question: z.string().min(2).max(2000),
  mode: z.enum(["auto", "explain", "compare", "investigate", "model", "challenge"]).optional(),
  ticker: z.string().max(12).optional(),
  documentIds: z.array(z.number().int()).max(200).optional(),
});

export async function POST(req: Request) {
  const u = await apiUser();
  const who = u?.id ?? `ip:${req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local"}`;
  // anonymous visitors: public data only, stricter limit
  if (!rateLimit(`ask:${who}`, u ? 60 : 15, 3600_000)) return NextResponse.json({ error: "Limite de questions atteinte pour l'heure en cours." }, { status: 429 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  try {
    const answer = await ask({ userId: u?.id ?? null, ...parsed.data, documentIds: u ? parsed.data.documentIds : undefined });
    return NextResponse.json(answer);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
