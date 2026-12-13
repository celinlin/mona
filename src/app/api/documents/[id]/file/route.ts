import { apiUser } from "@/lib/server/auth";
import { getDocumentFile } from "@/lib/server/documents/store";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await apiUser();
  if (!u) return new Response("Non authentifié", { status: 401 });
  const f = await getDocumentFile(u.id, Number((await params).id));
  if (!f) return new Response("Introuvable", { status: 404 });
  const safe = f.filename.replace(/[^\w.\- ]+/g, "_");
  // Always served as an attachment, never rendered inline (uploaded content is untrusted).
  return new Response(new Uint8Array(f.data), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${safe}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "private, no-store" },
  });
}
