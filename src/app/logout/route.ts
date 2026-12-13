import { NextResponse } from "next/server";
import { signOut } from "@/lib/server/auth";

/**
 * Signs out server-side, then serves a tiny page that wipes local caches holding personal data
 * (localStorage, sessionStorage, IndexedDB databases created by mona, Cache Storage) before
 * returning to Today. Local-only documents stored "on this device" are kept unless the user
 * deletes them explicitly in Research → Sur cet appareil (they never left the device).
 */
export async function POST() {
  return GET();
}

export async function GET() {
  await signOut();
  const html = `<!doctype html><meta charset="utf-8"><title>Déconnexion · mona.</title>
<body style="background:#f3f0e8;color:#14221c;font:15px system-ui;padding:40px">Déconnexion…
<script>(async()=>{try{const keep=localStorage.getItem('mona-theme');localStorage.clear();sessionStorage.clear();if(keep)localStorage.setItem('mona-theme',keep);
if(window.caches){for(const k of await caches.keys())await caches.delete(k)}
if(indexedDB.databases){for(const d of await indexedDB.databases()){if(d.name&&d.name.startsWith('mona-cache'))indexedDB.deleteDatabase(d.name)}}}catch(e){}
location.replace('/')})()</script></body>`;
  return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Clear-Site-Data": '"cache"' } });
}
