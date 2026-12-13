import { NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { rateLimit } from "@/lib/server/ratelimit";

const Tx = z.object({
  ticker: z.string().trim().toUpperCase().max(15).regex(/^[A-Z0-9.^=\-]*$/),
  type: z.enum(["buy", "sell", "dividend", "split", "deposit", "withdrawal", "fee"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  quantity: z.number().finite().nonnegative(),
  price: z.number().finite().nonnegative(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$|^GBp$/i),
  fees: z.number().finite().nonnegative().default(0),
  note: z.string().max(500).optional().nullable(),
});

export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Connexion requise" }, { status: 401 });
  if (!rateLimit(`ptx:${u.id}`, 120, 60_000)) return NextResponse.json({ error: "Trop de requêtes" }, { status: 429 });
  const body = await req.json().catch(() => null);
  const items = Array.isArray(body?.transactions) ? body.transactions : [body];
  if (items.length > 2000) return NextResponse.json({ error: "2 000 transactions maximum par import" }, { status: 400 });
  const parsed: z.infer<typeof Tx>[] = [];
  for (const [i, it] of items.entries()) {
    const r = Tx.safeParse(it);
    if (!r.success) return NextResponse.json({ error: `Ligne ${i + 1} : ${r.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join(", ")}` }, { status: 400 });
    if (r.data.date > new Date().toISOString().slice(0, 10)) return NextResponse.json({ error: `Ligne ${i + 1} : date future` }, { status: 400 });
    if (!["deposit", "withdrawal", "fee"].includes(r.data.type) && !r.data.ticker) return NextResponse.json({ error: `Ligne ${i + 1} : symbole requis` }, { status: 400 });
    parsed.push(r.data);
  }
  await asUser(u.id, async (t) => {
    for (const x of parsed)
      await t.query("insert into portfolio_transactions (user_id, ticker, type, date, quantity, price, currency, fees, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
        u.id, x.ticker, x.type, x.date, x.quantity, x.price, x.currency, x.fees, x.note ?? null,
      ]);
  });
  return NextResponse.json({ ok: true, inserted: parsed.length });
}

export async function DELETE(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Connexion requise" }, { status: 401 });
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Identifiant invalide" }, { status: 400 });
  const n = await asUser(u.id, (t) => t.query("delete from portfolio_transactions where id = $1 and user_id = $2 returning id", [id, u.id]));
  return NextResponse.json({ ok: n.length === 1 });
}
