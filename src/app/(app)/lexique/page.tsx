import Link from "next/link";

export const metadata = {
  title: "Lexique : les mots de la finance expliqués simplement",
  description: "Chiffre d'affaires, marge, PER, taux directeur, inflation… Les termes utilisés sur mona. expliqués en une ou deux phrases, sans jargon.",
  alternates: { canonical: "/lexique" },
};

type Term = { id: string; t: string; d: React.ReactNode; ex?: string };
const GROUPS: { title: string; terms: Term[] }[] = [
  {
    title: "La Bourse",
    terms: [
      { id: "action", t: "Action", d: "Une petite part d'une entreprise. La posséder donne droit à une partie de ses bénéfices (les dividendes) et à un vote en assemblée générale." },
      { id: "indice", t: "Indice boursier", d: "Un chiffre qui résume l'évolution d'un groupe d'actions. Le CAC 40 suit 40 grandes entreprises françaises, le S&P 500 suit 500 grandes entreprises américaines." },
      { id: "cours", t: "Cours", d: "Le prix d'une action à un moment donné, fixé par l'offre et la demande." },
      { id: "differe", t: "Cours différé", d: "Un cours affiché avec du retard, et non en temps réel. Sur mona., les cours sont actualisés plusieurs fois par jour : ne les utilisez pas pour passer un ordre." },
      { id: "capitalisation", t: "Capitalisation boursière", d: "La valeur totale d'une entreprise en Bourse : le cours de l'action multiplié par le nombre d'actions.", ex: "100 millions d'actions à 50 $ = 5 milliards $ de capitalisation." },
      { id: "dividende", t: "Dividende", d: "La part du bénéfice qu'une entreprise reverse à ses actionnaires, en général en argent." },
      { id: "split", t: "Division d'actions", d: "L'entreprise remplace chaque action par plusieurs actions moins chères. La valeur totale détenue ne change pas.", ex: "Une division par 2 : 1 action à 100 $ devient 2 actions à 50 $." },
      { id: "volatilite", t: "Volatilité", d: "L'ampleur des variations d'un prix. Plus elle est forte, plus le prix monte et descend vite, et plus le placement est risqué." },
      { id: "secteur", t: "Secteur", d: "Le domaine d'activité d'une entreprise : énergie, santé, technologie, banques…" },
      { id: "crypto", t: "Cryptoactif", d: "Une monnaie ou un jeton numérique, comme le bitcoin. Son prix est très volatil et il n'est pas garanti par une banque centrale." },
    ],
  },
  {
    title: "Les comptes d'une entreprise",
    terms: [
      { id: "ca", t: "Chiffre d'affaires (CA)", d: "Le total des ventes d'une entreprise sur une période, avant de retirer les coûts." },
      { id: "croissance", t: "Croissance du CA", d: "De combien le chiffre d'affaires a augmenté (ou baissé) d'une année sur l'autre, en pourcentage." },
      { id: "tcam", t: "TCAM", d: "Taux de croissance annuel moyen : la croissance moyenne par an sur plusieurs années, qui lisse les bonnes et les mauvaises années." },
      { id: "resultat", t: "Résultat net (bénéfice)", d: "Ce qui reste du chiffre d'affaires une fois tous les coûts, intérêts et impôts payés. Il peut être négatif : on parle alors de perte." },
      { id: "marge-brute", t: "Marge brute", d: "La part du chiffre d'affaires qui reste après le coût direct des produits vendus (matières, fabrication).", ex: "Marge brute de 40 % : sur 100 € de ventes, 40 € restent après le coût des produits." },
      { id: "marge-op", t: "Marge opérationnelle", d: "La part du chiffre d'affaires qui reste après tous les coûts de fonctionnement (salaires, loyers, publicité…), avant intérêts et impôts. Elle mesure la rentabilité du métier lui-même." },
      { id: "marge-nette", t: "Marge nette", d: "La part du chiffre d'affaires qui devient du bénéfice net.", ex: "Marge nette de 10 % : sur 100 € de ventes, 10 € de bénéfice." },
      { id: "bpa", t: "BPA (bénéfice par action)", d: "Le résultat net divisé par le nombre d'actions. « Dilué » signifie qu'on compte aussi les actions qui pourraient être créées (stock-options…)." },
      { id: "fcf", t: "Free cash-flow (flux de trésorerie disponible)", d: "L'argent réellement encaissé par l'activité, moins les investissements. C'est ce qui reste pour rembourser la dette, verser des dividendes ou racheter des actions." },
      { id: "marge-fcf", t: "Marge de FCF", d: "Le free cash-flow divisé par le chiffre d'affaires : la part des ventes qui se transforme en argent disponible." },
      { id: "tresorerie-nette", t: "Trésorerie nette", d: "L'argent disponible moins les dettes financières. Positive : l'entreprise a plus de liquidités que de dettes." },
      { id: "capitaux-propres", t: "Capitaux propres", d: "Ce que l'entreprise possède moins ce qu'elle doit. C'est, en comptabilité, la part qui revient aux actionnaires." },
      { id: "endettement", t: "Dette / capitaux propres", d: "Compare les dettes de l'entreprise à ses capitaux propres. Plus le chiffre est élevé, plus l'entreprise dépend de l'emprunt." },
      { id: "roe", t: "ROE (rentabilité des capitaux propres)", d: "Le bénéfice net divisé par les capitaux propres : combien l'entreprise gagne avec l'argent de ses actionnaires." },
      { id: "roa", t: "ROA (rentabilité de l'actif)", d: "Le bénéfice net divisé par tout ce que possède l'entreprise (usines, stocks, trésorerie…)." },
      { id: "per", t: "PER (price earnings ratio)", d: "Le cours de l'action divisé par le bénéfice par action : combien d'années de bénéfices actuels le marché paie. Un PER élevé traduit souvent de fortes attentes de croissance." },
      { id: "exercice", t: "Exercice", d: "La période de douze mois couverte par des comptes annuels. Elle ne correspond pas toujours à l'année civile (Apple clôt fin septembre, par exemple)." },
    ],
  },
  {
    title: "L'économie",
    terms: [
      { id: "inflation", t: "Inflation", d: "La hausse générale des prix. Une inflation de 3 % signifie qu'un panier de courses qui coûtait 100 € en coûte 103 € un an plus tard." },
      { id: "ipc", t: "IPC (indice des prix à la consommation)", d: "L'indicateur officiel qui mesure l'inflation à partir des prix d'un panier de biens et services. L'inflation « sous-jacente » exclut l'énergie et l'alimentation, dont les prix varient beaucoup." },
      { id: "taux-directeur", t: "Taux directeur", d: "Le taux d'intérêt fixé par une banque centrale (BCE en zone euro, Réserve fédérale aux États-Unis). Il influence le coût de tous les crédits." },
      { id: "obligation", t: "Obligation et taux à 10 ans", d: "Une obligation est un prêt fait à un État ou à une entreprise, rémunéré par des intérêts. Le « taux à 10 ans » est le rendement d'un prêt à 10 ans à l'État : un repère pour tous les taux d'emprunt." },
      { id: "chomage", t: "Taux de chômage", d: "La part de la population active sans emploi et qui en cherche un." },
      { id: "devise", t: "Taux de change", d: "Le prix d'une monnaie dans une autre. EUR/USD à 1,10 signifie qu'un euro vaut 1,10 dollar." },
    ],
  },
  {
    title: "Les sources et les documents",
    terms: [
      { id: "sec", t: "SEC", d: "Securities and Exchange Commission : le régulateur de la Bourse américaine. Les sociétés cotées aux États-Unis doivent lui transmettre leurs comptes, qui sont publics." },
      { id: "10k", t: "10-K, 10-Q, 20-F, 8-K", d: "Les documents déposés à la SEC : 10-K = rapport annuel, 10-Q = rapport trimestriel, 20-F = rapport annuel d'une société étrangère, 8-K = annonce d'un événement important." },
      { id: "xbrl", t: "XBRL", d: "Le format informatique dans lequel les entreprises déposent leurs chiffres à la SEC. mona. lit ces chiffres directement, sans les ressaisir." },
      { id: "bce", t: "BCE, FRED, BLS", d: "Les sources officielles des données économiques : la Banque centrale européenne, la base de données de la Réserve fédérale de Saint-Louis, et le bureau des statistiques du travail américain." },
      { id: "guidance", t: "Prévisions de la direction (guidance)", d: "Les objectifs que l'entreprise annonce elle-même pour les mois à venir. Ce sont des intentions, pas des résultats." },
    ],
  },
  {
    title: "Les outils de mona.",
    terms: [
      { id: "filtre", t: "Filtre d'actions (screener)", d: "Un outil qui trie les entreprises selon des critères chiffrés. Le classement obtenu est un calcul, pas un conseil d'achat." },
      { id: "watchlist", t: "Liste de suivi (watchlist)", d: "Les entreprises que vous voulez surveiller, avec des alertes quand un critère que vous avez fixé est atteint." },
      { id: "portefeuille", t: "Portefeuille", d: "L'ensemble de vos placements. Sur mona., vous saisissez vous-même vos achats et ventes ; le site calcule la valeur et la performance." },
      { id: "na", t: "« n.d. » ou « Donnée indisponible »", d: "La source ne fournit pas ce chiffre. mona. ne l'invente pas et ne l'estime pas." },
    ],
  },
];

export default function Lexique() {
  return (
    <article className="max-w-[760px] mx-auto">
      <header className="pb-5 mb-6 rule-b">
        <h1 className="display text-[34px] md:text-[40px] leading-[1.05]">Lexique</h1>
        <p className="text-ink-2 mt-2 text-[15px] leading-relaxed">Les mots de la finance utilisés sur mona., expliqués simplement.</p>
      </header>
      <nav aria-label="Rubriques du lexique" className="flex flex-wrap gap-2 mb-8">
        {GROUPS.map((g, i) => (
          <a key={g.title} href={`#g${i}`} className="h-8 px-3 rounded-md border border-line text-[13px] text-ink-2 hover:text-ink hover:border-line-strong flex items-center">
            {g.title}
          </a>
        ))}
      </nav>
      {GROUPS.map((g, i) => (
        <section key={g.title} id={`g${i}`} className="mb-10 scroll-mt-20">
          <h2 className="display text-[24px] mb-3">{g.title}</h2>
          <dl className="divide-y divide-[var(--line)] border-y border-line">
            {g.terms.map((x) => (
              <div key={x.id} id={x.id} className="py-3.5 scroll-mt-20 sm:grid sm:grid-cols-[220px_1fr] sm:gap-6">
                <dt className="font-medium text-ink text-[15px]">{x.t}</dt>
                <dd className="text-ink-2 text-[15px] leading-relaxed mt-1 sm:mt-0">
                  {x.d}
                  {x.ex && <span className="block text-[13.5px] text-ink-3 mt-1">Exemple : {x.ex}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="text-[13px] text-ink-3">
        Ces définitions sont simplifiées pour être comprises par tous. Elles ne constituent pas un conseil en investissement. Voir aussi les{" "}
        <Link href="/cgu" className="underline underline-offset-2">conditions d&apos;utilisation</Link>.
      </p>
    </article>
  );
}
