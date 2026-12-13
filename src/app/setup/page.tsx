import { redirect } from "next/navigation";
import { authMode, localUserCount } from "@/lib/server/auth";
import { setupAction } from "../auth-actions";
import { AuthForm } from "../AuthForm";
import { AuthShell } from "../AuthShell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Créer un compte local", robots: { index: false, follow: false } };

export default async function Setup() {
  if (authMode() !== "local" || (await localUserCount()) > 0) redirect("/login");
  return (
    <AuthShell title="Première configuration" subtitle="Instance locale : créez le compte de cette machine. En production, la connexion se fait avec Google.">
      <AuthForm action={setupAction} mode="setup" />
    </AuthShell>
  );
}
