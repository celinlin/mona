import { NextResponse, after } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/server/auth";
import { deleteObject, getObject } from "@/lib/server/storage";
import { createDocument, processQueue } from "@/lib/server/documents/store";
import { DocumentParseError } from "@/lib/server/documents/parse";

const Body = z.object({ key: z.string().max(300), filename: z.string().min(1).max(255), mime: z.string().max(120).optional(), folder: z.string().max(120).optional() });

/** Registers an object uploaded with a signed URL: re-validated server-side, then stored under its content hash. */
export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  // the object must live in the caller's own folder
  if (!/^[0-9a-f-]{36}\/incoming-[0-9a-f-]{36}\.[a-z0-9]{1,8}$/.test(p.data.key) || !p.data.key.startsWith(`${u.id}/`))
    return NextResponse.json({ error: "Objet non autorisé" }, { status: 403 });
  const data = await getObject(p.data.key);
  if (!data) return NextResponse.json({ error: "Fichier introuvable dans le stockage privé" }, { status: 404 });
  try {
    const r = await createDocument(u.id, { filename: p.data.filename, mime: p.data.mime || "application/octet-stream", buffer: data, folder: p.data.folder });
    after(() => processQueue(5).catch(() => undefined));
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: e instanceof DocumentParseError ? e.message : (e as Error).message }, { status: 400 });
  } finally {
    await deleteObject(p.data.key);
  }
}
