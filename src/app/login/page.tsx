import Link from "next/link";
import { redirect } from "next/navigation";
import { authMode, currentUser, localUserCount } from "@/lib/server/auth";
import { loginAction } from "../auth-actions";
import { AuthForm } from "../AuthForm";
import { AuthShell } from "../AuthShell";
import { GoogleButton } from "../GoogleButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connexion", description: "Connectez-vous à mona. avec votre compte Google pour suivre un portefeuille, une watchlist et vos documents de recherche.", alternates: { canonical: "/login" } };

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next = "/", error } = await searchParams;
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  if (await currentUser()) redirect(safe);
  const mode = authMode();
  if (mode === "local" && (await localUserCount()) === 0) redirect("/setup");
  return (
    <AuthShell title="Connexion" subtitle="Accédez à votre espace de recherche privé.">
      {error && <p role="alert" className="text-[13px] text-down mb-4">{error}</p>}
      {mode === "supabase" && <GoogleButton next={safe} />}
      {mode === "supabase" && <p className="text-[12px] text-ink-3 mt-4 leading-relaxed">mona. demande uniquement votre identité Google (nom, adresse e-mail). Aucun accès à Gmail, Drive ou vos contacts.</p>}
      {mode === "local" && (
        <>
          <p className="text-[12.5px] text-ink-3 mb-4">Instance locale (Supabase non configuré) : compte local protégé par mot de passe.</p>
          <AuthForm action={loginAction} mode="login" next={safe} />
        </>
      )}
      {mode === "none" && (
        <p className="text-[14px] text-ink-2 leading-relaxed">
          La connexion avec Google arrive bientôt. Marchés, entreprises, screener et actualités sont déjà accessibles sans compte.
        </p>
      )}
      <Link href="/" className="block mt-8 text-[13px] text-ink-3 hover:text-ink">← Retour aux actualités</Link>
    </AuthShell>
  );
}
