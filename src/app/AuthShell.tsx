import Link from "next/link";
import { Wordmark } from "@/components/Shell";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <main className="min-h-dvh grid lg:grid-cols-[1.1fr_1fr]">
      <section className="hidden lg:flex flex-col justify-between p-14 bg-[#14221c] text-[#f3f0e8]">
        <Link href="/" className="flex flex-col gap-1">
          <span className="display text-[30px] leading-none">
            mona<span className="text-[#b5c3b9]">.</span>
          </span>
          <span className="text-[12px] text-[#b5c3b9] tracking-wide">Beyond the numbers.</span>
        </Link>
        <div className="max-w-md space-y-4 text-[14.5px] leading-relaxed text-[#d4dbd6]">
          <p>Votre compte donne accès à un espace strictement personnel : watchlist, portefeuille, documents, notes et analyses.</p>
          <p>Chaque ligne est rattachée à votre identifiant et protégée par les règles de sécurité de la base de données. Les données publiques (marchés, entreprises, actualités) restent consultables sans compte.</p>
        </div>
        <p className="text-[12px] text-[#8fa197]">Financial Intelligence & Research — outil d&apos;analyse personnel, pas un conseil en investissement.</p>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="lg:hidden mb-10">
            <Wordmark size={28} />
          </div>
          <h1 className="display text-[32px]">{title}</h1>
          <p className="text-ink-2 mt-1.5 mb-8 text-[15px]">{subtitle}</p>
          {children}
        </div>
      </section>
    </main>
  );
}
