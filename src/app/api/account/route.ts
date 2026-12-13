import { NextResponse } from "next/server";
import { apiUser, signOut, supabaseConfigured } from "@/lib/server/auth";
import { asUser, q } from "@/lib/server/db";
import { deleteObject } from "@/lib/server/storage";

/** GDPR export of every private table (read through RLS). */
export async function GET() {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const data = await asUser(u.id, async (t) => {
    const all = (sql: string) => t.query(sql, [u.id]);
    return {
      exportedAt: new Date().toISOString(),
      profile: (await all("select id, email, display_name, created_at, last_seen_at from profiles where id = $1"))[0],
      settings: await all("select key, value from user_settings where user_id = $1"),
      watchlist: await all("select c.ticker, w.thesis_group, w.note, w.added_at from watchlist_items w join companies c on c.id = w.company_id where w.user_id = $1"),
      portfolioTransactions: await all("select ticker, type, date, quantity, price, currency, fees, note, created_at from portfolio_transactions where user_id = $1 order by date"),
      journal: await all("select * from journal_entries where user_id = $1"),
      alertRules: await all("select * from alert_rules where user_id = $1"),
      alerts: await all("select * from alert_events where user_id = $1"),
      aiAnswers: await all("select id, question, scope, mode, answer, created_at from ai_answers where user_id = $1"),
      savedArticles: await all("select article_id, note, saved_at from saved_articles where user_id = $1"),
      simulations: await all("select * from simulations where user_id = $1"),
      documents: await all("select id, filename, doc_type, issuer, fiscal_year, folder, tags, size, sha256, created_at from documents where user_id = $1"),
    };
  });
  return new Response(JSON.stringify(data, null, 2), {
    headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="mona-export.json"`, "Cache-Control": "no-store" },
  });
}

/** Account deletion: files in the private bucket, every private row (cascade), then the auth identity. */
export async function DELETE() {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const files = await asUser(u.id, (t) => t.query<{ storage_path: string }>("select distinct storage_path from documents where user_id = $1", [u.id]));
  for (const f of files) await deleteObject(f.storage_path);
  await q("delete from profiles where id = $1", [u.id]); // cascades to all private tables
  if (supabaseConfigured() && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const { createClient } = await import("@supabase/supabase-js");
    const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    await admin.auth.admin.deleteUser(u.id);
  }
  await signOut();
  return NextResponse.json({ ok: true });
}
