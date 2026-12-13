"use server";
import { redirect } from "next/navigation";
import { createLocalUser, findLocalCredentials, localAuthAllowed, localUserCount, startLocalSession, verifyPassword } from "@/lib/server/auth";

// naive in-memory throttle against brute force (local mode)
const attempts = new Map<string, { n: number; until: number }>();
const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") ? n : "/");

export async function setupAction(_: unknown, form: FormData) {
  if (!localAuthAllowed()) return { error: "Mode local indisponible : utilisez la connexion Google." };
  if ((await localUserCount()) > 0) return { error: "Un compte local existe déjà. Connectez-vous." };
  const email = String(form.get("email") ?? "").trim();
  const name = String(form.get("name") ?? "").trim();
  const pw = String(form.get("password") ?? "");
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return { error: "Adresse e-mail invalide." };
  if (pw.length < 10) return { error: "Le mot de passe doit contenir au moins 10 caractères." };
  const id = await createLocalUser(email, name || email.split("@")[0], pw);
  await startLocalSession(id);
  redirect("/");
}

export async function loginAction(_: unknown, form: FormData) {
  if (!localAuthAllowed()) return { error: "Mode local indisponible : utilisez la connexion Google." };
  const email = String(form.get("email") ?? "").toLowerCase().trim();
  const pw = String(form.get("password") ?? "");
  const a = attempts.get(email);
  if (a && a.until > Date.now()) return { error: "Trop de tentatives. Réessayez dans une minute." };
  const cred = await findLocalCredentials(email);
  if (!cred || !verifyPassword(pw, cred.password_hash)) {
    const n = (a?.n ?? 0) + 1;
    attempts.set(email, { n, until: n >= 5 ? Date.now() + 60e3 : 0 });
    return { error: "Identifiants incorrects." };
  }
  attempts.delete(email);
  await startLocalSession(cred.user_id);
  redirect(safeNext(form.get("next")));
}
