import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { asUser, one } from "@/lib/server/db";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read_all") }),
  z.object({ action: z.literal("rule"), ticker: z.string().max(12), metric: z.string().max(40), op: z.enum([">=", "<="]), value: z.number().finite(), label: z.string().max(120).optional() }),
  z.object({ action: z.literal("delete_rule"), id: z.number().int() }),
]);

export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  const b = p.data;
  if (b.action === "read_all") await asUser(u.id, (t) => t.query("update alert_events set read_at = now() where user_id = $1 and read_at is null", [u.id]));
  if (b.action === "delete_rule") await asUser(u.id, (t) => t.query("delete from alert_rules where id = $1 and user_id = $2", [b.id, u.id]));
  if (b.action === "rule") {
    const c = await one<{ id: number }>("select id from companies where ticker = $1", [b.ticker.toUpperCase()]);
    if (!c) return NextResponse.json({ error: "Société inconnue" }, { status: 404 });
    await asUser(u.id, (t) =>
      t.query("insert into alert_rules (user_id, company_id, kind, params) values ($1,$2,'threshold',$3::jsonb)", [u.id, c.id, JSON.stringify({ metric: b.metric, op: b.op, value: b.value, label: b.label })]),
    );
  }
  return NextResponse.json({ ok: true });
}
