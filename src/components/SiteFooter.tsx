import Link from "next/link";
import { ConsentLink } from "./Consent";

export function SiteFooter({ className = "" }: { className?: string }) {
  const l = "hover:text-ink underline-offset-2 hover:underline";
  return (
    <footer className={`text-[12px] text-ink-3 flex flex-wrap items-center gap-x-4 gap-y-1 ${className}`}>
      <span>© {new Date().getFullYear()} mona.</span>
      <Link href="/lexique" className={l}>Lexique</Link>
      <Link href="/confidentialite" className={l}>Confidentialité</Link>
      <Link href="/cgu" className={l}>CGU et mentions légales</Link>
      <ConsentLink className={l} />
      <span>Pas un conseil en investissement.</span>
    </footer>
  );
}
