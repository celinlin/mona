"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Analytics } from "@vercel/analytics/react";

/**
 * Cookie / tracker consent. Only one optional service exists: Vercel Web Analytics (audience measurement,
 * no cookie, no cross-site tracking). It loads only after "Accepter". Sign-in cookies are strictly necessary
 * and need no consent. The choice is kept 6 months in localStorage and can be changed from the footer.
 */
const KEY = "mona-consent";
const MAX_AGE = 182 * 24 * 3600 * 1000;
type Choice = "granted" | "denied";

function read(): Choice | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const { v, at } = JSON.parse(raw) as { v: Choice; at: number };
    return Date.now() - at < MAX_AGE && (v === "granted" || v === "denied") ? v : null;
  } catch {
    return null;
  }
}

export const openConsent = () => window.dispatchEvent(new Event("mona:consent"));

export function ConsentManager() {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const c = read();
    setChoice(c);
    setOpen(c === null);
    const reopen = () => setOpen(true);
    window.addEventListener("mona:consent", reopen);
    return () => window.removeEventListener("mona:consent", reopen);
  }, []);
  const decide = (v: Choice) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ v, at: Date.now() }));
    } catch {}
    setChoice(v);
    setOpen(false);
  };
  return (
    <>
      {choice === "granted" && <Analytics />}
      {open && (
        <div role="dialog" aria-modal="false" aria-labelledby="consent-title" className="fixed z-[60] inset-x-3 bottom-3 sm:left-auto sm:right-5 sm:bottom-5 sm:max-w-[400px] rounded-lg border border-line bg-surface shadow-lg p-4 fade-in">
          <h2 id="consent-title" className="text-[14px] font-medium text-ink">Cookies et mesure d&apos;audience</h2>
          <p className="text-[13px] text-ink-2 mt-1.5 leading-relaxed">
            La connexion utilise des cookies indispensables. Avec votre accord, nous comptons aussi les visites, de façon anonyme, avec l&apos;outil de notre hébergeur Vercel : sans cookie ni publicité.{" "}
            <Link href="/confidentialite#cookies" className="underline underline-offset-2 text-ink">En savoir plus</Link>
          </p>
          <div className="flex gap-2 mt-3.5">
            <button onClick={() => decide("denied")} className="flex-1 h-9 rounded-md border border-line-strong text-[13px] text-ink font-medium hover:bg-surface-2">
              Refuser
            </button>
            <button onClick={() => decide("granted")} className="flex-1 h-9 rounded-md border border-line-strong text-[13px] text-ink font-medium hover:bg-surface-2">
              Accepter
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function ConsentLink({ className }: { className?: string }) {
  return (
    <button type="button" onClick={openConsent} className={className}>
      Cookies
    </button>
  );
}
