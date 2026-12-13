"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function PrivacyToggles({ aiSendDocuments, aiEnabled, aiConfigured }: { aiSendDocuments: boolean; aiEnabled: boolean; aiConfigured: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const set = async (k: string, v: boolean) => {
    setBusy(true);
    await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [k]: v }) });
    setBusy(false);
    router.refresh();
  };
  const row = (k: string, v: boolean, title: string, body: string, disabled = false) => (
    <label className={`flex items-start gap-3 py-3 rule-b ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" checked={v} disabled={busy || disabled} onChange={(e) => set(k, e.target.checked)} className="mt-1 accent-[var(--color-ink)]" />
      <span>
        <span className="block text-[14px]">{title}</span>
        <span className="block text-[12.5px] text-ink-2 mt-0.5 leading-relaxed">{body}</span>
      </span>
    </label>
  );
  return (
    <div className="rule-t">
      {row("ai_enabled", aiEnabled, "Synthèses rédigées par IA", aiConfigured ? "Les questions à l'assistant et les données publiques citées sont envoyées au fournisseur d'IA configuré (Anthropic). Désactivé : l'assistant répond uniquement par recherche et calculs déterministes." : "Aucun fournisseur d'IA n'est configuré sur cette instance : l'assistant fonctionne en mode déterministe.", !aiConfigured)}
      {row("ai_send_documents", aiSendDocuments, "Autoriser l'envoi d'extraits de mes documents privés à l'IA", "Désactivé par défaut. Activé : lorsque vous interrogez vos documents, les passages pertinents (pas le fichier entier) sont transmis au fournisseur d'IA pour rédiger la réponse. Désactivé : seules la recherche et l'extraction locales sont utilisées.", !aiConfigured)}
    </div>
  );
}

export function AccountActions({ mode }: { mode: "supabase" | "local" | "none" }) {
  const [confirmText, setConfirmText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="grid md:grid-cols-2 gap-8">
      <div>
        <div className="text-[14px] font-medium">Exporter mes données</div>
        <p className="text-[12.5px] text-ink-2 mt-1">Profil, réglages, watchlist, alertes, transactions, journal, analyses, conversations, articles enregistrés et métadonnées des documents, au format JSON.</p>
        <a href="/api/account" className="inline-flex mt-3 h-8 px-3 rounded-md border border-line text-[12.5px] items-center hover:border-ink">Télécharger l&apos;export</a>
      </div>
      <div>
        <div className="text-[14px] font-medium text-down">Supprimer mon compte</div>
        <p className="text-[12.5px] text-ink-2 mt-1">
          Efface définitivement vos fichiers, pages et index de documents, votre journal, vos alertes, transactions, analyses et réglages{mode === "supabase" ? ", ainsi que votre identité dans Supabase Auth" : ""}. Action irréversible.
        </p>
        <div className="flex gap-2 mt-3">
          <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="Tapez SUPPRIMER" aria-label="Confirmation" className="h-8 px-2 rounded-md border border-line bg-bg text-[12.5px]" />
          <button
            disabled={confirmText !== "SUPPRIMER"}
            onClick={async () => {
              const r = await fetch("/api/account", { method: "DELETE" });
              if (!r.ok) return setErr((await r.json().catch(() => ({}))).error ?? "Échec de la suppression");
              location.href = "/logout";
            }}
            className="h-8 px-3 rounded-md bg-down text-white text-[12.5px] disabled:opacity-40"
          >
            Supprimer
          </button>
        </div>
        {err && <p className="text-[12px] text-down mt-2">{err}</p>}
      </div>
    </div>
  );
}
