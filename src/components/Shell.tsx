"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Newspaper, LineChart, Building2, BookOpenText, Sigma, ListFilter, Wallet, Settings, BookA, Lock, Search, Bell, Moon, Sun, Menu, X, MessageSquareText, LogIn } from "lucide-react";
import dynamic from "next/dynamic";
import { SiteFooter } from "./SiteFooter";
import { Wordmark } from "./Wordmark";
export { Wordmark };

// loaded after first paint: keeps the command palette, the assistant and the chart library out of the initial bundle
const CommandPalette = dynamic(() => import("./CommandPalette").then((m) => m.CommandPalette), { ssr: false });
const Assistant = dynamic(() => import("./Assistant").then((m) => m.Assistant), { ssr: false });

export const NAV = [
  { href: "/", label: "Actualités", hint: "Actualité financière du jour", icon: Newspaper },
  { href: "/markets", label: "Marchés", hint: "Indices, taux, devises, matières premières", icon: LineChart },
  { href: "/companies", label: "Entreprises", hint: "Comptes des sociétés cotées", icon: Building2 },
  { href: "/research", label: "Mes recherches", hint: "Vos documents et notes", icon: BookOpenText, private: true },
  { href: "/analytics", label: "Analyse de fichiers", hint: "Analyser un fichier Excel ou CSV", icon: Sigma },
  { href: "/screener", label: "Filtre d'actions", hint: "Trouver des entreprises selon vos critères", icon: ListFilter },
  { href: "/portfolio", label: "Portefeuille", hint: "Vos placements, liste de suivi et alertes", icon: Wallet, private: true },
  { href: "/lexique", label: "Lexique", hint: "Les mots de la finance expliqués simplement", icon: BookA },
  { href: "/settings", label: "Paramètres", hint: "Compte, confidentialité, état des données", icon: Settings },
] as const;

export type AssistantScope = { ticker?: string; companyName?: string; documentIds?: number[]; label?: string };
type Ctx = {
  signedIn: boolean;
  openPalette: () => void;
  askAssistant: (q?: string, scope?: AssistantScope) => void;
  setScope: (s: AssistantScope | null) => void;
};
const ShellCtx = createContext<Ctx | null>(null);
export const useShell = () => useContext(ShellCtx)!;

/** Pages declare their analytical context so the assistant opens scoped to it. */
export function AssistantScopeSetter({ scope }: { scope: AssistantScope }) {
  const { setScope } = useShell();
  const key = JSON.stringify(scope);
  useEffect(() => {
    setScope(JSON.parse(key));
    return () => setScope(null);
  }, [key, setScope]);
  return null;
}

export function Shell({ user, unread, authAvailable, children }: { user: { name: string } | null; unread: number; authAvailable: boolean; children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [assistant, setAssistant] = useState<{ open: boolean; q?: string; nonce: number }>({ open: false, nonce: 0 });
  const [scope, setScope] = useState<AssistantScope | null>(null);
  const [overrideScope, setOverrideScope] = useState<AssistantScope | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    setTheme((document.documentElement.dataset.theme as "light" | "dark") ?? "light");
  }, []);
  useEffect(() => {
    setDrawer(false);
  }, [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && k === "j") {
        e.preventDefault();
        setAssistant((a) => ({ ...a, open: !a.open }));
      } else if (k === "/" && !(e.target as HTMLElement).closest("input,textarea,[contenteditable]")) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleTheme = () => {
    const t = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem("mona-theme", t);
    } catch {}
    setTheme(t);
  };

  const askAssistant = useCallback((q?: string, s?: AssistantScope) => {
    setOverrideScope(s ?? null);
    setAssistant((a) => ({ open: true, q, nonce: a.nonce + 1 }));
  }, []);
  const ctx = useMemo<Ctx>(() => ({ signedIn: !!user, openPalette: () => setPalette(true), askAssistant, setScope }), [askAssistant, user]);
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  const login = `/login?next=${encodeURIComponent(path)}`;

  const navList = (
    <nav className="flex flex-col" aria-label="Navigation principale">
      {NAV.map((n) => {
        const Icon = n.icon;
        const on = active(n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            title={n.hint}
            aria-current={on ? "page" : undefined}
            className={`flex items-center gap-3 h-9 px-3 -mx-1 rounded-md text-[14px] transition-colors ${on ? "bg-surface-2 text-ink font-medium" : "text-ink-2 hover:text-ink"}`}
          >
            <Icon size={16} strokeWidth={1.75} className={on ? "text-ink" : "text-ink-3"} />
            <span className="flex-1">{n.label}</span>
            {"private" in n && !user && <Lock size={12} className="text-ink-3" aria-label="Connexion requise" />}
          </Link>
        );
      })}
    </nav>
  );

  const account = user ? (
    <div className="flex items-center justify-between gap-2 text-[13px]">
      <span className="truncate text-ink-2">{user.name}</span>
      <a href="/logout" className="text-ink-3 hover:text-ink">Déconnexion</a>
    </div>
  ) : authAvailable ? (
    <Link href={login} className="flex items-center gap-2 h-9 px-3 rounded-md border border-line text-[13px] hover:border-line-strong">
      <LogIn size={14} /> Se connecter
    </Link>
  ) : (
    <p className="text-[11.5px] text-ink-3 leading-snug">Connexion bientôt disponible.</p>
  );

  return (
    <ShellCtx.Provider value={ctx}>
      <a href="#contenu" className="sr-only focus:not-sr-only focus:fixed focus:z-[70] focus:top-2 focus:left-2 focus:px-3 focus:py-2 focus:rounded-md focus:bg-ink focus:text-bg text-[14px]">
        Aller au contenu
      </a>
      <div className="min-h-dvh lg:grid lg:grid-cols-[220px_1fr]">
        <aside className="hidden lg:flex flex-col gap-7 sticky top-0 h-dvh border-r border-line px-5 py-6">
          <Link href="/" className="flex flex-col gap-1">
            <Wordmark size={26} />
            <span className="text-[11px] text-ink-3 tracking-wide">Beyond the numbers.</span>
          </Link>
          <button onClick={() => setPalette(true)} className="flex items-center gap-2 h-9 px-3 rounded-md border border-line bg-surface text-ink-3 text-[13px] hover:border-line-strong transition-colors">
            <Search size={14} />
            <span className="flex-1 text-left">Rechercher</span>
            <kbd className="text-[10.5px] font-mono">⌘K</kbd>
          </button>
          {navList}
          <div className="mt-auto space-y-3">
            {account}
            <button onClick={toggleTheme} className="flex items-center gap-2 text-[12.5px] text-ink-3 hover:text-ink" aria-label="Changer de thème">
              {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />} {theme === "dark" ? "Mode clair" : "Mode sombre"}
            </button>
          </div>
        </aside>

        <div className="min-w-0 flex flex-col">
          <header className="sticky top-0 z-30 h-13 flex items-center gap-1 px-4 lg:px-10 border-b border-line bg-bg/95" style={{ height: 52 }}>
            <button className="lg:hidden p-2 -ml-2" onClick={() => setDrawer(true)} aria-label="Menu">
              <Menu size={20} />
            </button>
            <Link href="/" className="lg:hidden">
              <Wordmark size={21} />
            </Link>
            <div className="flex-1" />
            <button onClick={() => setPalette(true)} className="lg:hidden p-2" aria-label="Rechercher">
              <Search size={18} />
            </button>
            {user && (
              <Link href="/portfolio#alertes" className="relative p-2 rounded-md hover:bg-surface-2" aria-label={`Alertes${unread ? ` (${unread} non lues)` : ""}`}>
                <Bell size={17} strokeWidth={1.75} />
                {unread > 0 && <span className="absolute top-1 right-0.5 min-w-4 h-4 px-1 rounded-full bg-down text-white text-[10px] font-semibold flex items-center justify-center num">{unread}</span>}
              </Link>
            )}
            <button
              onClick={() => askAssistant()}
              aria-label="Assistant"
              className={`flex items-center gap-2 h-8 px-3 ml-1 rounded-md text-[13px] font-medium ${user || !authAvailable ? "bg-accent text-accent-ink hover:opacity-90" : "border border-line text-ink-2 hover:border-line-strong"}`}
            >
              <MessageSquareText size={14} strokeWidth={1.75} />
              <span className="hidden sm:inline">Assistant</span>
              <kbd className="hidden md:inline text-[10.5px] font-mono opacity-80">⌘J</kbd>
            </button>
            {!user && authAvailable && (
              <Link href={login} className="flex items-center h-8 px-3.5 ml-2 rounded-md bg-accent text-accent-ink text-[13px] font-medium hover:opacity-90 whitespace-nowrap">
                Créer mon espace<span className="hidden sm:inline">&nbsp;gratuit</span>
              </Link>
            )}
          </header>
          <main id="contenu" tabIndex={-1} className="flex-1 min-w-0 px-4 lg:px-10 pt-7 pb-10 outline-none">{children}</main>
          <SiteFooter className="px-4 lg:px-10 pt-5 pb-24 lg:pb-8 border-t border-line" />
        </div>
      </div>

      {drawer && (
        <div className="lg:hidden fixed inset-0 z-50" role="dialog" aria-modal aria-label="Menu">
          <div className="absolute inset-0 bg-black/30" onClick={() => setDrawer(false)} />
          <div className="absolute left-0 top-0 bottom-0 w-[80%] max-w-[300px] bg-bg border-r border-line p-5 flex flex-col gap-6 fade-in">
            <div className="flex items-center justify-between">
              <Wordmark size={24} />
              <button onClick={() => setDrawer(false)} aria-label="Fermer">
                <X size={20} />
              </button>
            </div>
            {navList}
            <div className="mt-auto space-y-3">
              {account}
              <button onClick={toggleTheme} className="flex items-center gap-2 text-[13px] text-ink-2">
                {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />} Thème
              </button>
            </div>
          </div>
        </div>
      )}

      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)]" aria-label="Navigation rapide">
        <div className="grid grid-cols-5">
          {[NAV[0], NAV[1], NAV[2], NAV[3], NAV[6]].map((n) => {
            const Icon = n.icon;
            const on = active(n.href);
            return (
              <Link key={n.href} href={n.href} className={`flex flex-col items-center gap-0.5 py-2 text-[10.5px] ${on ? "text-ink font-medium" : "text-ink-3"}`}>
                <Icon size={18} strokeWidth={on ? 2 : 1.6} />
                {n.label}
              </Link>
            );
          })}
        </div>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} onAsk={(q) => { setPalette(false); askAssistant(q); }} navigate={(href) => { setPalette(false); router.push(href); }} />
      <Assistant open={assistant.open} initialQuestion={assistant.q} nonce={assistant.nonce} scope={overrideScope ?? scope} onClose={() => setAssistant((a) => ({ ...a, open: false }))} />
    </ShellCtx.Provider>
  );
}
