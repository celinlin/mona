import { AnalyticsClient } from "@/components/analytics/AnalyticsClient";

export const metadata = { title: "Analyse de données financières", description: "Analysez vos fichiers CSV, Excel, Parquet ou JSON directement dans le navigateur : statistiques, graphiques et requêtes SQL, sans envoi de fichier.", alternates: { canonical: "/analytics" } };

export default function Page() {
  return <AnalyticsClient />;
}
