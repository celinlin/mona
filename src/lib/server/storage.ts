import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db";

/**
 * Private object storage for user documents.
 *  - Supabase Storage (private bucket "documents") when SUPABASE_SERVICE_ROLE_KEY is set: objects live under
 *    "<user uuid>/…" and storage policies restrict direct access to the owner. The service key stays server-side.
 *  - Local disk (MONA_DATA_DIR/documents/<uuid>/…) otherwise.
 * Callers MUST have verified ownership through an RLS query (asUser) before reading an object.
 */
export const BUCKET = "documents";
const supabaseStorage = () => !!(process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL);
export const storageKind = () => (supabaseStorage() ? "supabase" : "local");

async function admin() {
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
}

const safeKey = (userId: string, name: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(userId) || !/^[\w.-]{1,200}$/.test(name)) throw new Error("Chemin de stockage invalide");
  return `${userId}/${name}`;
};

export async function putObject(userId: string, name: string, data: Buffer, contentType: string): Promise<string> {
  const key = safeKey(userId, name);
  if (supabaseStorage()) {
    const sb = await admin();
    const { error } = await sb.storage.from(BUCKET).upload(key, data, { contentType, upsert: true });
    if (error) throw new Error(`Stockage privé indisponible : ${error.message}`);
    return key;
  }
  const p = dataDir("documents", key);
  if (!fs.existsSync(p)) fs.writeFileSync(p, data);
  return key;
}

export async function getObject(key: string): Promise<Buffer | null> {
  if (supabaseStorage()) {
    const sb = await admin();
    const { data, error } = await sb.storage.from(BUCKET).download(key);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  }
  // legacy absolute paths (pre-migration) and keys
  const p = path.isAbsolute(key) ? key : path.join(dataDir("documents", ".k").replace(/\.k$/, ""), key);
  return fs.existsSync(p) ? fs.readFileSync(p) : null;
}

export async function deleteObject(key: string) {
  if (supabaseStorage()) {
    const sb = await admin();
    await sb.storage.from(BUCKET).remove([key]);
    return;
  }
  const p = path.isAbsolute(key) ? key : path.join(dataDir("documents", ".k").replace(/\.k$/, ""), key);
  try {
    fs.unlinkSync(p);
  } catch {
    /* already gone */
  }
}

/** Signed URL for a direct browser upload to the private bucket (Vercel request bodies are capped at 4.5 MB). */
export async function signedUploadUrl(userId: string, name: string) {
  if (!supabaseStorage()) return null;
  const sb = await admin();
  const key = safeKey(userId, name);
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(key);
  if (error || !data) throw new Error(`Stockage privé indisponible : ${error?.message}`);
  return { key, url: data.signedUrl, token: data.token };
}

/** Storage usage for the Data Health center (bytes). */
export async function storageUsage(): Promise<number | null> {
  if (supabaseStorage()) return null; // reported from the documents table sizes instead
  const root = dataDir("documents", ".k").replace(/\.k$/, "");
  let total = 0;
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  walk(root);
  return total;
}
