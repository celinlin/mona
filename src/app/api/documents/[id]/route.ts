import { NextResponse, after } from "next/server";
import { apiUser } from "@/lib/server/auth";
import { deleteDocument, getDocument, getPage, requeueDocument, processQueue, updateDocumentMeta } from "@/lib/server/documents/store";

type P = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: P) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const id = Number((await params).id);
  const page = new URL(req.url).searchParams.get("page");
  if (page) {
    const p = await getPage(u.id, id, Number(page));
    return p ? NextResponse.json(p) : NextResponse.json({ error: "Page introuvable" }, { status: 404 });
  }
  const d = await getDocument(u.id, id);
  if (!d) return NextResponse.json({ error: "Document introuvable" }, { status: 404 });
  return NextResponse.json({ id: d.id, status: d.status, stage: d.stage, error: d.error });
}

export async function PATCH(req: Request, { params }: P) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const id = Number((await params).id);
  const body = (await req.json().catch(() => ({}))) as { folder?: string; tags?: string[]; reprocess?: boolean };
  if (body.reprocess) {
    await requeueDocument(u.id, id);
    after(() => processQueue(5).catch(() => undefined));
  } else await updateDocumentMeta(u.id, id, { folder: body.folder?.slice(0, 80), tags: body.tags?.slice(0, 30).map((t) => t.slice(0, 40)) });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_: Request, { params }: P) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  return NextResponse.json({ ok: await deleteDocument(u.id, Number((await params).id)) });
}
