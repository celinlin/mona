import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { ensureCompany } from "@/lib/server/providers/sec";

const Body = z.object({ ticker: z.string().max(12), group: z.string().max(60).optional(), note: z.string().max(4000).optional(), action: z.enum(["add", "remove", "update"]) });

export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  const id = await ensureCompany(p.data.ticker);
  if (!id) return NextResponse.json({ error: "Société introuvable" }, { status: 404 });
  const { action, group, note } = p.data;
  await asUser(u.id, (t) =>
    action === "add"
      ? t.query("insert into watchlist_items (user_id, company_id, thesis_group, note) values ($1,$2,$3,$4) on conflict (user_id, company_id) do nothing", [u.id, id, group || "Général", note ?? null])
      : action === "remove"
        ? t.query("delete from watchlist_items where user_id = $1 and company_id = $2", [u.id, id])
        : t.query("update watchlist_items set thesis_group = coalesce($1, thesis_group), note = coalesce($2, note) where user_id = $3 and company_id = $4", [group ?? null, note ?? null, u.id, id]),
  );
  return NextResponse.json({ ok: true });
}
