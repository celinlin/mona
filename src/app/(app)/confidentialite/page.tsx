import Link from "next/link";
import { LegalPage } from "@/components/Legal";
import { ConsentLink } from "@/components/Consent";

export const metadata = {
  title: "Politique de confidentialité",
  description: "Quelles données mona. collecte, pourquoi, où elles sont hébergées, combien de temps elles sont conservées et comment exercer vos droits.",
  alternates: { canonical: "/confidentialite" },
};

export default function Privacy() {
  return (
    <LegalPage title="Politique de confidentialité" updated="13 décembre 2026">
      <p>
        mona. est un outil gratuit de recherche financière. Cette page explique quelles données personnelles sont traitées, pourquoi, et comment exercer vos droits
        (règlement général sur la protection des données, « RGPD »). Le responsable du traitement est l&apos;éditeur du site, présenté dans les{" "}
        <Link href="/cgu#editeur">mentions légales</Link>.
      </p>

      <h2>Sans compte</h2>
      <p>
        Les pages Actualités, Marchés, Entreprises, Filtre d&apos;actions et Analyse de fichiers sont consultables sans compte. Nous ne collectons alors aucune donnée vous identifiant.
        L&apos;hébergeur enregistre des journaux techniques (adresse IP, page demandée, navigateur) pour assurer la sécurité et le bon fonctionnement du service.
      </p>
      <p>
        Les fichiers que vous ouvrez dans <strong>Analyse de fichiers</strong> sont traités dans votre navigateur et ne sont envoyés à aucun serveur.
      </p>

      <h2>Avec un compte</h2>
      <table>
        <thead>
          <tr><th>Données</th><th>Finalité</th><th>Base légale</th></tr>
        </thead>
        <tbody>
          <tr><td>Nom, adresse e-mail et identifiant Google</td><td>Créer et sécuriser votre compte</td><td>Exécution du service (art. 6.1.b)</td></tr>
          <tr><td>Portefeuille, watchlist, alertes, notes, réglages</td><td>Fournir les fonctions que vous utilisez</td><td>Exécution du service</td></tr>
          <tr><td>Documents que vous déposez</td><td>Les stocker, les analyser, y rechercher</td><td>Exécution du service</td></tr>
          <tr><td>Date de dernière visite</td><td>Afficher ce qui est nouveau depuis votre visite</td><td>Exécution du service</td></tr>
        </tbody>
      </table>
      <p>
        La connexion Google ne demande que votre identité (nom, e-mail, photo de profil). mona. n&apos;accède ni à Gmail, ni à Google Drive, ni à vos contacts.
        Chaque compte est isolé au niveau de la base de données : un utilisateur ne peut pas lire les données d&apos;un autre.
      </p>
      <p>
        <strong>Assistant IA.</strong> Lorsqu&apos;un assistant IA est activé sur le site, vos questions sont transmises à Anthropic (Claude) pour produire la réponse.
        Vos documents privés ne lui sont jamais envoyés sans votre accord explicite, réglable dans Paramètres (désactivé par défaut).
      </p>
      <p>Aucune donnée n&apos;est vendue, louée ni utilisée à des fins publicitaires.</p>

      <h2>Hébergement et sous-traitants</h2>
      <ul>
        <li><strong>Vercel Inc.</strong> (États-Unis) : hébergement du site.</li>
        <li><strong>Supabase Inc.</strong> : base de données, authentification et stockage des documents, sur des serveurs situés aux États-Unis.</li>
        <li><strong>Google</strong> : fournisseur d&apos;identité pour la connexion.</li>
        <li><strong>Anthropic</strong> : uniquement si l&apos;assistant IA est activé, dans les conditions ci-dessus.</li>
      </ul>
      <p>
        Ces transferts hors de l&apos;Union européenne sont encadrés par les clauses contractuelles types de la Commission européenne et, le cas échéant, par le
        cadre de protection des données UE–États-Unis.
      </p>

      <h2>Durée de conservation</h2>
      <ul>
        <li>Données du compte et contenus : tant que le compte existe. Ils sont effacés lorsque vous supprimez votre compte.</li>
        <li>Journaux techniques de l&apos;hébergeur : quelques jours au plus, selon la politique de l&apos;hébergeur.</li>
        <li>Choix relatif aux cookies : 6 mois.</li>
      </ul>

      <h2>Vos droits</h2>
      <p>
        Vous pouvez accéder à vos données, les rectifier, les effacer, les récupérer dans un format lisible, vous opposer à un traitement ou en demander la limitation.
        Depuis <Link href="/settings">Paramètres</Link>, vous pouvez directement <strong>exporter toutes vos données</strong> et <strong>supprimer votre compte</strong>.
        Pour toute autre demande, utilisez le contact indiqué dans les <Link href="/cgu#editeur">mentions légales</Link>. Vous pouvez aussi saisir la CNIL (cnil.fr).
      </p>

      <h2 id="cookies">Cookies et traceurs</h2>
      <table>
        <thead>
          <tr><th>Nom</th><th>Rôle</th><th>Consentement</th></tr>
        </thead>
        <tbody>
          <tr><td>sb-…-auth-token (cookie)</td><td>Maintenir votre session après connexion</td><td>Non requis (indispensable)</td></tr>
          <tr><td>mona-theme (stockage local)</td><td>Mémoriser le thème clair ou sombre</td><td>Non requis (indispensable)</td></tr>
          <tr><td>mona-consent (stockage local)</td><td>Mémoriser votre choix ci-dessous</td><td>Non requis (indispensable)</td></tr>
          <tr><td>Vercel Web Analytics</td><td>Compter les visites de façon agrégée et anonyme, sans cookie</td><td>Uniquement si vous acceptez</td></tr>
        </tbody>
      </table>
      <p>
        Aucun cookie publicitaire ni de réseau social. Vous pouvez changer d&apos;avis à tout moment : <ConsentLink className="underline underline-offset-2 text-ink" />.
      </p>
    </LegalPage>
  );
}
