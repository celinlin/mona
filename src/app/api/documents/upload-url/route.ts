import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { apiUser } from "@/lib/server/auth";
import { signedUploadUrl } from "@/lib/server/storage";
import { MAX_UPLOAD_BYTES } from "@/lib/server/documents/parse";
import { rateLimit } from "@/lib/server/ratelimit";

/** One-time signed URL to upload straight into the private bucket under "<user id>/incoming-…". */
export async function GET(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  if (!rateLimit(`upload-url:${u.id}`, 60, 60_000)) return NextResponse.json({ error: "Trop de demandes" }, { status: 429 });
  const sp = new URL(req.url).searchParams;
  const size = Number(sp.get("size") ?? 0);
  if (!size || size > MAX_UPLOAD_BYTES) return NextResponse.json({ error: `Taille invalide (maximum ${Math.round(MAX_UPLOAD_BYTES / 1e6)} Mo)` }, { status: 400 });
  const ext = (sp.get("name") ?? "").split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
  const s = await signedUploadUrl(u.id, `incoming-${crypto.randomUUID()}.${ext}`);
  if (!s) return NextResponse.json({ error: "Envoi direct indisponible (stockage local)" }, { status: 400 });
  return NextResponse.json(s);
}
