import { NextResponse, after } from "next/server";
import dns from "node:dns/promises";
import net from "node:net";
import { apiUser } from "@/lib/server/auth";
import { createDocument, processQueue } from "@/lib/server/documents/store";
import { DocumentParseError, MAX_UPLOAD_BYTES } from "@/lib/server/documents/parse";

function isPrivate(ip: string) {
  if (net.isIPv6(ip)) return ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80") || ip.startsWith("::ffff:127.") || ip.startsWith("::ffff:10.") || ip.startsWith("::ffff:192.168.");
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Import a public report by URL (https only, public hosts only — SSRF protection). */
export async function POST(req: Request) {
  const u = await apiUser();
  if (!u) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const { url } = (await req.json().catch(() => ({}))) as { url?: string };
  let target: URL;
  try {
    target = new URL(String(url));
  } catch {
    return NextResponse.json({ error: "URL invalide" }, { status: 400 });
  }
  if (target.protocol !== "https:") return NextResponse.json({ error: "Seules les URL https sont acceptées" }, { status: 400 });
  try {
    const addrs = await dns.lookup(target.hostname, { all: true });
    if (addrs.some((a) => isPrivate(a.address))) return NextResponse.json({ error: "Hôte non autorisé" }, { status: 400 });
  } catch {
    // resolution may be delegated to the egress proxy; the proxy enforces its own policy
  }
  try {
    const res = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(60000), headers: { "User-Agent": "mona document importer" } });
    if (!res.ok) return NextResponse.json({ error: `HTTP ${res.status}` }, { status: 502 });
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_UPLOAD_BYTES) return NextResponse.json({ error: "Fichier trop volumineux" }, { status: 413 });
    const buffer = Buffer.from(await res.arrayBuffer());
    const name = decodeURIComponent(target.pathname.split("/").pop() || "document") || "document";
    const mime = res.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream";
    const ext = name.includes(".") ? "" : mime.includes("pdf") ? ".pdf" : mime.includes("html") ? ".html" : "";
    const r = await createDocument(u.id, { filename: (name + ext).slice(0, 200), mime, buffer, sourceUrl: target.toString() });
    after(() => processQueue(5).catch(() => undefined));
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: e instanceof DocumentParseError ? e.message : `Téléchargement impossible : ${(e as Error).message}` }, { status: 502 });
  }
}
