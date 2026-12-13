import "server-only";

/**
 * Provider registry: every data source is declared here with its licence,
 * latency and coverage. Adding or replacing a provider = adding an adapter
 * module + an entry here; the rest of the platform reads through it.
 */
export type ProviderInfo = {
  id: string;
  name: string;
  kind: "fundamentals" | "filings" | "market" | "macro" | "fx" | "news" | "ai" | "auth" | "reference";
  /** usage-accounting id in provider_usage (defaults to id) */
  usageId?: string;
  coverage: string;
  latency: string;
  licence: string;
  url: string;
  requiresKey?: string; // env var name
  enabled: () => boolean;
  official: boolean;
};

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "sec",
    name: "SEC EDGAR — XBRL companyfacts & submissions",
    kind: "fundamentals",
    coverage: "Émetteurs enregistrés auprès de la SEC (10-K, 10-Q, 20-F, 40-F, 8-K). US GAAP et IFRS (émetteurs étrangers, ex. ASML, SAP).",
    latency: "Données publiées par l'émetteur ; disponibles quelques minutes après le dépôt.",
    licence: "Domaine public (données gouvernementales US). Politique d'accès équitable : 10 requêtes/s, User-Agent identifié.",
    url: "https://www.sec.gov/edgar/sec-api-documentation",
    enabled: () => true,
    official: true,
  },
  {
    id: "esef",
    name: "filings.xbrl.org — rapports annuels européens au format ESEF",
    kind: "fundamentals",
    coverage:
      "Sociétés cotées sur un marché réglementé de l'Union européenne (et rapports similaires du Royaume-Uni, de Norvège…) : états financiers IFRS des rapports annuels. Couverture incomplète : l'Allemagne n'y publie pas, et un rapport peut y arriver plusieurs mois après sa publication.",
    latency: "Collecte par XBRL International à partir des registres nationaux (AMF, AFM, Consob…) : de quelques jours à plusieurs mois.",
    licence: "Rapports publiés par les émetteurs, mis à disposition gratuitement par XBRL International. Accès modéré (une requête toutes les 1,5 s).",
    url: "https://filings.xbrl.org/",
    enabled: () => true,
    official: false,
  },
  {
    id: "gleif",
    name: "GLEIF — identifiants LEI et codes ISIN",
    kind: "reference",
    coverage: "Correspondance entre l'identifiant légal (LEI) d'une société et ses codes ISIN, pour retrouver son action cotée.",
    latency: "Mise à jour quotidienne.",
    licence: "Données ouvertes (CC0).",
    url: "https://www.gleif.org/en/lei-data/gleif-api",
    enabled: () => true,
    official: true,
  },
  {
    id: "fred",
    name: "FRED — Federal Reserve Bank of St. Louis",
    kind: "macro",
    coverage: "Taux US (Treasuries, Fed Funds), inflation CPI, chômage.",
    latency: "Selon la série : quotidien (J+1 ouvré) à mensuel.",
    licence: "Usage libre avec citation ; certaines séries tierces ont des restrictions (voir fiche série).",
    url: "https://fred.stlouisfed.org",
    enabled: () => true,
    official: true,
  },
  {
    id: "ecb",
    name: "BCE — ECB Data Portal",
    kind: "macro",
    coverage: "Taux directeurs BCE, taux de change de référence, courbe AAA zone euro, HICP.",
    latency: "Taux de référence publiés vers 16h00 CET les jours ouvrés TARGET.",
    licence: "Réutilisation autorisée avec mention de la source (ECB).",
    url: "https://data.ecb.europa.eu",
    enabled: () => true,
    official: true,
  },
  {
    id: "bls",
    name: "U.S. Bureau of Labor Statistics — API publique v1",
    kind: "macro",
    coverage: "CPI (indice des prix), chômage. Utilisé en relais lorsque FRED est inaccessible.",
    latency: "Publication mensuelle officielle.",
    licence: "Domaine public (gouvernement US). API v1 sans clé : 25 requêtes/jour.",
    url: "https://www.bls.gov/developers/",
    enabled: () => true,
    official: true,
  },
  {
    id: "nyfed",
    name: "Federal Reserve Bank of New York — Reference rates API",
    kind: "macro",
    coverage: "Taux effectif des Fed Funds (EFFR). Relais officiel de FRED.",
    latency: "Publication quotidienne (J+1 ouvré).",
    licence: "Données publiques de la Fed de New York, réutilisation avec citation.",
    url: "https://markets.newyorkfed.org/static/docs/markets-api.html",
    enabled: () => true,
    official: true,
  },
  {
    id: "news",
    name: "Flux RSS d'institutions et de médias économiques",
    kind: "news",
    coverage: "Communiqués de banques centrales, régulateurs, offices statistiques et titres de médias économiques (voir la liste des flux).",
    latency: "Toutes les 3 heures (GitHub Actions), requêtes conditionnelles.",
    licence: "Titre, lien et extrait fournis par le flux, avec attribution. Aucun texte intégral, aucun contournement de paywall.",
    url: "https://github.com/celinlin/mona/blob/main/src/lib/server/news/feeds.ts",
    enabled: () => true,
    official: false,
  },
  {
    id: "supabase",
    name: "Supabase — authentification Google, PostgreSQL, stockage privé",
    kind: "auth",
    coverage: "Comptes, données personnelles isolées par RLS, documents dans un bucket privé.",
    latency: "—",
    licence: "Offre gratuite Supabase (500 Mo de base, 1 Go de stockage, mise en pause après 7 jours d'inactivité).",
    url: "https://supabase.com",
    requiresKey: "NEXT_PUBLIC_SUPABASE_URL",
    enabled: () => !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    official: false,
  },
  {
    id: "yahoo",
    name: "Yahoo Finance — endpoint chart (non officiel)",
    kind: "market",
    coverage: "Indices mondiaux, matières premières (futures), cryptoactifs, cours des actions.",
    latency: "Différé (généralement 15–20 min selon la place ; certaines données en fin de séance).",
    licence: "API non documentée, usage personnel uniquement, sans redistribution. Désactivable (MONA_DISABLE_YAHOO=1). À remplacer par un fournisseur sous licence (FMP, etc.) pour tout autre usage.",
    url: "https://finance.yahoo.com",
    enabled: () => process.env.MONA_DISABLE_YAHOO !== "1",
    official: false,
  },
  {
    id: "anthropic",
    name: "Claude (Anthropic) — synthèse et raisonnement",
    kind: "ai",
    coverage: "Rédaction des réponses à partir des sources récupérées et des calculs du moteur déterministe.",
    latency: "—",
    licence: "Conditions commerciales Anthropic.",
    url: "https://www.anthropic.com",
    requiresKey: "ANTHROPIC_API_KEY",
    enabled: () => !!process.env.ANTHROPIC_API_KEY,
    official: false,
  },
];

export const provider = (id: string) => PROVIDERS.find((p) => p.id === id)!;
