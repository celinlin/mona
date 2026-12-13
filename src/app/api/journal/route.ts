import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";

const Entry = z.object({
  id: z.number().int().optional(),
  companyId: z.number().int().nullable().optional(),
  kind: z.enum(["thesis", "pro", "risk", "question", "watch", "note", "review"]),
  title: z.string().min(1).max(300),
  body: z.string().max(20000).default(""),
  status: z.enum(["open", "confirmed", "invalidated", "closed"]).default("open"),
  reviewAt: z.string().max(10).nullable().optional(),
  attachments: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
  delete: z.boolean().optional(),
});

export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const p = Entry.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  const e = p.data;
  if (e.id && e.delete) {
    await asUser(u.id, (t) => t.query("delete from journal_entries where id = $1 and user_id = $2", [e.id, u.id]));
    return NextResponse.json({ ok: true });
  }
  if (e.id) {
    await asUser(u.id, (t) =>
      t.query("update journal_entries set kind = $1, title = $2, body = $3, status = $4, review_at = $5, updated_at = now() where id = $6 and user_id = $7", [e.kind, e.title, e.body, e.status, e.reviewAt || null, e.id, u.id]),
    );
    return NextResponse.json({ ok: true, id: e.id });
  }
  const rows = await asUser(u.id, (t) =>
    t.query<{ id: number }>(
      "insert into journal_entries (user_id, company_id, kind, title, body, status, review_at, attachments) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) returning id",
      [u.id, e.companyId ?? null, e.kind, e.title, e.body, e.status, e.reviewAt || null, JSON.stringify(e.attachments ?? [])],
    ),
  );
  return NextResponse.json({ ok: true, id: rows[0].id });
}
