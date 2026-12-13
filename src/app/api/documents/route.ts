import { NextResponse, after } from "next/server";
import { apiUser } from "@/lib/server/auth";
import { createDocument, listDocuments, processQueue } from "@/lib/server/documents/store";
import { DocumentParseError } from "@/lib/server/documents/parse";
import { rateLimit } from "@/lib/server/ratelimit";

export const maxDuration = 60;

export async function GET(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  return NextResponse.json(await listDocuments(u.id, { limit: Math.min(Number(sp.get("limit") ?? 500), 2000) }));
}

/** Multipart upload (local storage, or files small enough for the serverless body limit). */
export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  if (!rateLimit(`upload:${u.id}`, 30, 60_000)) return NextResponse.json({ error: "Trop d'envois en une minute" }, { status: 429 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Formulaire invalide" }, { status: 400 });
  const folder = String(form.get("folder") ?? "").slice(0, 120) || undefined;
  const files = form.getAll("files").filter((f): f is File => typeof f === "object" && "arrayBuffer" in f);
  if (!files.length) return NextResponse.json({ error: "Aucun fichier" }, { status: 400 });
  if (files.length > 50) return NextResponse.json({ error: "50 fichiers maximum par envoi" }, { status: 400 });
  const results = [];
  for (const f of files) {
    try {
      const buffer = Buffer.from(await f.arrayBuffer());
      results.push({ filename: f.name, ...(await createDocument(u.id, { filename: f.name.slice(0, 200), mime: f.type || "application/octet-stream", buffer, folder })) });
    } catch (e) {
      results.push({ filename: f.name, error: e instanceof DocumentParseError ? e.message : `Échec : ${(e as Error).message}` });
    }
  }
  after(() => processQueue(10).catch(() => undefined));
  return NextResponse.json({ results });
}
