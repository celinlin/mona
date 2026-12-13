import Link from "next/link";
import { currentUser, touchVisit } from "@/lib/server/auth";
import { buildBrief, loadStories, type BriefItem, type StoryRow } from "@/lib/server/brief";
import { getMacro, getQuotes, type Quote } from "@/lib/server/providers/market";
import { lastSuccess } from "@/lib/server/jobs/runner";
import { Sparkline } from "@/components/Sparkline";
import { StatusTag } from "@/components/Verification";
import { ago, dateFr, price, signedPct } from "@/lib/format";

export const metadata = { title: "Actualité financière du jour", description: "Les marchés et l'actualité économique du jour en français : indices, taux, devises et articles des principales sources, avec date et origine de chaque information.", alternates: { canonical: "/" } };
export const dynamic = "force-dynamic";

const TOPICS: [string, string][] = [
  ["", "Tout"],
  ["markets", "Marchés"],
  ["companies", "Entreprises"],
  ["economy", "Économie"],
  ["technology", "Technologie"],
  ["ai", "Intelligence artificielle"],
  ["energy", "Énergie"],
  ["finance", "Finance"],
  ["europe", "Europe"],
  ["us", "États-Unis"],
  ["asia", "Asie"],
  ["crypto", "Cryptoactifs"],
];

const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "date non fournie";

function SourceList({ sources }: { sources: BriefItem["sources"] }) {
  if (!sources.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-ink-3">
      {sources.map((s, i) =>
        s.url ? (
          s.url.startsWith("/") ? (
            <Link key={i} href={s.url} className="hover:text-ink underline decoration-line underline-offset-2">{s.label}</Link>
          ) : (
            <a key={i} href={s.url} target="_blank" rel="noreferrer" className="hover:text-ink underline decoration-line underline-offset-2">
              {s.label}
              {s.at ? ` · ${fmtTime(s.at)}` : ""}
            </a>
          )
        ) : (
          <span key={i}>{s.label}</span>
        ),
      )}
    </div>
  );
}

function Story({ s, lead = false, since }: { s: StoryRow; lead?: boolean; since: string | null }) {
  const main = s.articles[0];
  const isNew = since && s.first_seen_at && s.first_seen_at > since;
  return (
    <article className={lead ? "pb-6 rule-b" : "py-4 rule-b"}>
      <div className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3">
        {main && <span className="font-medium text-ink-2">{main.source}</span>}
        <span>{main?.published_at ? `publié ${fmtTime(main.published_at)}` : "date de publication non fournie"}</span>
        {s.source_count > 1 && <span>· {s.source_count} sources</span>}
        {isNew && <span className="text-down font-medium">· nouveau</span>}
      </div>
      <h3 className={`${lead ? "display text-[26px] md:text-[30px] leading-[1.15]" : "text-[16px] font-medium leading-snug"} mt-1`}>
        {main ? (
          <a href={main.url} target="_blank" rel="noreferrer" className="hover:underline decoration-line underline-offset-4">
            {s.headline}
          </a>
        ) : (
          s.headline
        )}
      </h3>
      {(lead || s.articles[0]?.summary) && s.articles.find((a) => a.summary) && (
        <p className={`${lead ? "text-[15px]" : "text-[13.5px]"} text-ink-2 mt-1.5 leading-relaxed`}>
          {s.articles.find((a) => a.summary)!.summary}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
        {s.companies.slice(0, 5).map((c) => (
          <Link key={c.ticker} href={`/companies/${c.ticker}`} className="font-mono text-ink-2 hover:text-ink">
            {c.ticker}
          </Link>
        ))}
        {s.articles.slice(1, 4).map((a, i) => (
          <a key={i} href={a.url} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-ink">
            Aussi : {a.source}
          </a>
        ))}
      </div>
    </article>
  );
}

function Index({ x }: { x: Quote }) {
  const tone = x.change_pct == null ? "text-ink-3" : x.change_pct >= 0 ? "text-up" : "text-down";
  return (
    <Link href={`/markets?s=${encodeURIComponent(x.symbol)}`} className="block px-4 py-3 hover:bg-surface-2/70 transition-colors" title={`${x.name} — Yahoo Finance, différé · ${fmtTime(x.as_of)}`}>
      <div className="text-[11.5px] text-ink-3 truncate">{x.name}</div>
      <div className="num text-[16px] mt-0.5">{price(x.value, x.value != null && x.value < 100 ? 2 : 0)}</div>
      <div className={`num text-[12px] ${tone}`}>{signedPct(x.change_pct)}</div>
    </Link>
  );
}

export default async function Today({ searchParams }: { searchParams: Promise<{ topic?: string }> }) {
  const { topic = "" } = await searchParams;
  const user = await currentUser();
  const since = user ? await touchVisit(user) : null;
  const [brief, quotes, macro, stories, quotesAt] = await Promise.all([
    buildBrief({ userId: user?.id, since }),
    getQuotes(),
    getMacro(),
    loadStories({ category: topic || undefined, sinceHours: 72, limit: 16 }),
    lastSuccess("market_quotes"),
  ]);
  const order = ["^GSPC", "^IXIC", "^DJI", "^FCHI", "^STOXX50E", "^GDAXI", "^FTSE", "^N225", "^HSI"];
  const indices = order.map((s) => quotes.find((x) => x.symbol === s)).filter(Boolean) as Quote[];
  const today = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  const newCount = brief.sections.flatMap((s) => s.items).filter((i) => i.isNew).length;
  const [lead, ...rest] = stories;

  return (
    <div className="max-w-[1280px] mx-auto">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-3 pb-5 rule-b">
        <div>
          <div className="eyebrow">{today}</div>
          <h1 className="display text-[40px] md:text-[48px] leading-none mt-2">Actualités</h1>
          {!user && (
            <p className="text-ink-2 text-[14.5px] mt-3 max-w-xl leading-relaxed">
              Marchés, entreprises cotées et actualité financière en français, avec la source de chaque chiffre. Gratuit, sans publicité.
            </p>
          )}
        </div>
        <div className="text-[12px] text-ink-3 md:text-right leading-relaxed">
          Cours différés · {quotesAt ? `mis à jour ${ago(quotesAt)}` : "non chargés"}
          {user && (
            <div>
              {since ? <>Depuis votre dernière visite ({fmtTime(since)}) : <span className="text-ink font-medium">{newCount} élément{newCount > 1 ? "s" : ""} nouveau{newCount > 1 ? "x" : ""}</span></> : "Première visite"}
            </div>
          )}
        </div>
      </header>

      {/* Market overview */}
      {indices.length ? (
        <div className="-mx-4 lg:mx-0 overflow-x-auto scroll-thin rule-b">
          <div className="flex lg:grid lg:grid-cols-9 divide-x divide-[var(--line)] min-w-max lg:min-w-0">
            {indices.map((x) => (
              <div key={x.symbol} className="w-[140px] lg:w-auto">
                <Index x={x} />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="py-4 text-[13px] text-ink-3 rule-b">Cours indisponibles : la synchronisation n&apos;a pas encore réussi (voir Paramètres → État des données).</p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-x-12 gap-y-10 mt-8">
        {/* Top stories */}
        <section aria-labelledby="top-stories">
          <div className="flex items-baseline justify-between gap-4 mb-3">
            <h2 id="top-stories" className="eyebrow !text-ink">À la une</h2>
          </div>
          <div className="flex gap-1 overflow-x-auto scroll-thin pb-3 mb-2 -mx-1 px-1">
            {TOPICS.map(([id, label]) => (
              <Link
                key={id}
                href={id ? `/?topic=${id}` : "/"}
                scroll={false}
                className={`shrink-0 h-7 px-2.5 rounded-md text-[12.5px] flex items-center border ${topic === id ? "bg-ink text-bg border-ink" : "border-line text-ink-2 hover:border-line-strong"}`}
              >
                {label}
              </Link>
            ))}
          </div>
          {lead ? (
            <>
              <Story s={lead} lead since={since} />
              {rest.map((s) => (
                <Story key={s.id} s={s} since={since} />
              ))}
            </>
          ) : (
            <p className="text-[14px] text-ink-3 py-6">
              Aucune actualité {topic ? "dans cette rubrique " : ""}sur les 72 dernières heures dans les flux suivis. Les actualités sont collectées toutes les 3 heures ; l&apos;état de la collecte est visible dans Paramètres.
            </p>
          )}
        </section>

        {/* Rail */}
        <aside className="space-y-9">
          <RailSection title="Taux directeurs & obligataires">
            {macro.filter((m) => ["ECBDFR", "EFFR", "US10Y", "US2Y", "EA10Y", "EA2Y"].includes(m.id)).map((m) => (
              <RailRow key={m.id} label={m.title} sub={`${m.provider === "fred" ? "FRED" : m.provider === "ecb" ? "BCE" : m.provider.split(" (")[0]} · ${m.date ? dateFr(m.date) : "indisponible"}`} value={m.value != null ? `${price(m.value)} %` : "—"} status={m.verification} note={m.verificationNote} href={m.sourceUrl} />
            ))}
          </RailSection>
          <RailSection title="Inflation & emploi">
            {macro.filter((m) => m.category === "inflation" || m.category === "labour").map((m) => (
              <RailRow key={m.id} label={m.title} sub={`${m.provider === "fred" ? "FRED" : m.provider === "ecb" ? "BCE" : m.provider.split(" (")[0]} · ${m.date ? dateFr(m.date) : "indisponible"}`} value={m.value != null ? `${price(m.value, 1)} %` : "—"} status={m.verification} note={m.verificationNote} href={m.sourceUrl} />
            ))}
          </RailSection>
          <RailSection title="Devises · taux de référence BCE">
            {macro.filter((m) => m.category === "fx").map((m) => (
              <RailRow key={m.id} label={m.title} sub={m.date ? dateFr(m.date) : "indisponible"} value={price(m.value, 4)} status={m.verification} note={m.verificationNote} href={m.sourceUrl} />
            ))}
          </RailSection>
          <RailSection title="Matières premières & crypto">
            {quotes.filter((x) => x.category === "commodity" || x.category === "crypto").slice(0, 8).map((x) => (
              <Link key={x.symbol} href={`/markets?s=${encodeURIComponent(x.symbol)}`} className="flex items-center gap-3 py-2 rule-b last:border-0 hover:text-ink">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] truncate">{x.name}</div>
                  <div className="text-[11px] text-ink-3">{fmtTime(x.as_of)} · différé</div>
                </div>
                <Sparkline points={(x.spark ?? []).slice(-30).map((p) => p[1])} width={56} height={20} tone={x.change_pct == null ? "neutral" : x.change_pct >= 0 ? "up" : "down"} />
                <div className="text-right">
                  <div className="num text-[13px]">{price(x.value)}</div>
                  <div className={`num text-[11.5px] ${x.change_pct == null ? "text-ink-3" : x.change_pct >= 0 ? "text-up" : "text-down"}`}>{signedPct(x.change_pct)}</div>
                </div>
              </Link>
            ))}
          </RailSection>
        </aside>
      </div>

      {/* Daily brief */}
      <section className="mt-14 pt-8 border-t-2 border-ink" aria-labelledby="brief">
        <div className="flex flex-col md:flex-row md:items-baseline justify-between gap-2 mb-6">
          <h2 id="brief" className="display text-[30px]">L&apos;essentiel du jour</h2>
          <span className="text-[11.5px] text-ink-3">Assemblé à {new Date(brief.generatedAt).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" })} uniquement à partir des sources citées. Aucune interprétation n&apos;est rédigée automatiquement.</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-10">
          {brief.sections.map((s) => (
            <div key={s.id}>
              <h3 className="text-[13px] font-semibold uppercase tracking-wide text-ink-2 pb-2 rule-b">{s.question}</h3>
              {s.items.length ? (
                <ul>
                  {s.items.map((it, j) => (
                    <li key={j} className="py-3 rule-b last:border-0">
                      <div className="flex gap-2">
                        <span className={`mt-[7px] w-1.5 h-1.5 rounded-full shrink-0 ${it.tone === "up" ? "bg-up" : it.tone === "down" ? "bg-down" : it.tone === "warn" ? "bg-warn" : "bg-line-strong"}`} />
                        <div className="min-w-0">
                          <div className="text-[14px] leading-snug">
                            {it.href ? <Link href={it.href} className="hover:underline decoration-line underline-offset-2">{it.what}</Link> : it.what}
                            {it.isNew && <span className="ml-2 text-[11px] text-down font-medium">nouveau</span>}
                          </div>
                          {it.detail && <div className="text-[12.5px] text-ink-2 mt-0.5">{it.detail}</div>}
                          <div className="text-[11px] text-ink-3 mt-0.5">
                            {it.eventAt ? `Événement : ${fmtTime(it.eventAt)}` : ""}
                            {it.publishedAt && it.publishedAt !== it.eventAt ? `${it.eventAt ? " · " : ""}Publication : ${fmtTime(it.publishedAt)}` : ""}
                          </div>
                          <SourceList sources={it.sources} />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-ink-3 py-3">{s.empty}</p>
              )}
            </div>
          ))}
        </div>
        <p className="mt-10 text-[11.5px] text-ink-3 leading-relaxed max-w-3xl">Couverture : {brief.coverage.join(" · ")}. mona. est un outil d&apos;analyse personnel et ne fournit pas de conseil en investissement.</p>
      </section>
    </div>
  );
}

function RailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="eyebrow !text-ink pb-2 rule-b">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function RailRow({ label, sub, value, status, note, href }: { label: string; sub: string; value: string; status: string; note: string | null; href?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="flex items-start justify-between gap-3 py-2 rule-b last:border-0 hover:text-ink">
      <div className="min-w-0">
        <div className="text-[13px] truncate">{label}</div>
        <div className="text-[11px] text-ink-3 flex flex-wrap gap-x-1.5 items-center">
          {sub} <StatusTag status={status} note={note} compact />
        </div>
      </div>
      <div className="num text-[13.5px] shrink-0">{value}</div>
    </a>
  );
}
