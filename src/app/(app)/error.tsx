"use client";
import Link from "next/link";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="max-w-[560px] mx-auto py-16 md:py-24 text-center">
      <p className="eyebrow">Erreur</p>
      <h1 className="display text-[36px] md:text-[44px] leading-[1.05] mt-3">La page n&apos;a pas pu se charger</h1>
      <p className="text-ink-2 text-[15px] mt-4 leading-relaxed">Une source de données a peut-être mis trop de temps à répondre. Réessayez dans un instant.</p>
      <div className="mt-8 flex justify-center gap-2">
        <button onClick={reset} className="h-9 px-4 rounded-md bg-ink text-bg text-[13.5px] font-medium hover:opacity-90">Réessayer</button>
        <Link href="/" className="h-9 px-4 rounded-md border border-line text-[13.5px] flex items-center hover:border-line-strong">Accueil</Link>
      </div>
    </div>
  );
}
