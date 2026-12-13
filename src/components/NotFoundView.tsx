import Link from "next/link";

export function NotFoundView() {
  const links: [string, string][] = [
    ["/", "Actualité du jour"],
    ["/markets", "Marchés"],
    ["/companies", "Entreprises"],
    ["/screener", "Filtre d'actions"],
  ];
  return (
    <div className="max-w-[560px] mx-auto py-16 md:py-24 text-center">
      <p className="eyebrow">Erreur 404</p>
      <h1 className="display text-[40px] md:text-[52px] leading-[1.05] mt-3">Page introuvable</h1>
      <p className="text-ink-2 text-[15px] mt-4 leading-relaxed">
        Cette adresse ne correspond à aucune page, ou la page a été déplacée. Pour une entreprise, vérifiez le symbole boursier (par exemple AAPL).
      </p>
      <nav aria-label="Pages principales" className="mt-8 flex flex-wrap justify-center gap-2">
        {links.map(([href, label]) => (
          <Link key={href} href={href} className="h-9 px-3.5 rounded-md border border-line text-[13.5px] text-ink flex items-center hover:border-line-strong">
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
