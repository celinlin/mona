import { NextResponse } from "next/server";
import { getCompany, seriesFor, type Granularity } from "@/lib/server/fundamentals/service";

export async function GET(req: Request) {
    const sp = new URL(req.url).searchParams;
  const c = await getCompany(sp.get("ticker") ?? "");
  if (!c) return NextResponse.json({ error: "Société inconnue" }, { status: 404 });
  const g = (["annual", "quarterly", "ttm"].includes(sp.get("g") ?? "") ? sp.get("g") : "annual") as Granularity;
  const s = await seriesFor(c, g);
  const p = s[sp.get("metric") ?? ""]?.find((x) => x.period === sp.get("period"));
  if (!p) return NextResponse.json({ error: "Valeur introuvable" }, { status: 404 });
  return NextResponse.json({ point: p, company: { ticker: c.ticker, name: c.name, currency: c.reporting_currency, retrievedAt: c.facts_retrieved_at } });
}
