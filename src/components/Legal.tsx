export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <article className="max-w-[720px] mx-auto">
      <header className="pb-5 mb-8 rule-b">
        <h1 className="display text-[34px] md:text-[40px] leading-[1.05]">{title}</h1>
        <p className="text-[13px] text-ink-3 mt-2">Dernière mise à jour : {updated}</p>
      </header>
      <div className="space-y-4 text-[15px] leading-relaxed text-ink-2 [&_h2]:display [&_h2]:text-[24px] [&_h2]:text-ink [&_h2]:mt-10 [&_h2]:mb-1 [&_h2]:scroll-mt-20 [&_strong]:text-ink [&_strong]:font-medium [&_a]:underline [&_a]:underline-offset-2 [&_a]:text-ink [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1.5 [&_table]:w-full [&_table]:text-[13.5px] [&_th]:text-left [&_th]:font-medium [&_th]:text-ink [&_th]:py-2 [&_th]:pr-3 [&_td]:py-2 [&_td]:pr-3 [&_td]:align-top [&_tr]:border-b [&_tr]:border-line">
        {children}
      </div>
    </article>
  );
}
