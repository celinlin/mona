import Link from "next/link";
import { NotFoundView } from "@/components/NotFoundView";
import { Wordmark } from "@/components/Wordmark";
import { SiteFooter } from "@/components/SiteFooter";

export const metadata = { title: "Page introuvable", robots: { index: false } };

export default function NotFound() {
  return (
    <div className="min-h-dvh flex flex-col px-4 lg:px-10">
      <header className="h-[52px] flex items-center border-b border-line">
        <Link href="/" aria-label="mona., accueil">
          <Wordmark size={22} />
        </Link>
      </header>
      <main className="flex-1">
        <NotFoundView />
      </main>
      <SiteFooter className="py-6 border-t border-line" />
    </div>
  );
}
