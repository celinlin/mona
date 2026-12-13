import Link from "next/link";
import { LegalPage } from "@/components/Legal";

export const metadata = {
  title: "Conditions générales d'utilisation et mentions légales",
  description: "Conditions d'utilisation de mona., limites des données financières affichées et informations légales sur l'éditeur et l'hébergeur.",
  alternates: { canonical: "/cgu" },
};

export default function Terms() {
  return (
    <LegalPage title="Conditions d'utilisation" updated="13 décembre 2026">
      <p>
        Les présentes conditions encadrent l&apos;utilisation de mona. (le « service »), accessible à l&apos;adresse mona-research.vercel.app. Utiliser le service
        vaut acceptation de ces conditions.
      </p>

      <h2>1. Le service</h2>
      <p>
        mona. est un outil gratuit de recherche financière : cours et indicateurs de marché, états financiers publiés par les sociétés cotées, screener, actualités,
        analyse de fichiers et, avec un compte, suivi d&apos;un portefeuille, d&apos;une watchlist et de documents personnels. Il est fourni en l&apos;état, sans
        garantie de disponibilité, et peut évoluer ou s&apos;interrompre à tout moment.
      </p>

      <h2>2. Pas un conseil en investissement</h2>
      <p>
        Les informations affichées sont fournies à titre informatif et éducatif. Elles ne constituent ni un conseil en investissement, ni une recommandation
        d&apos;achat ou de vente, ni une sollicitation. Vous restez seul responsable de vos décisions. Investir comporte un risque de perte en capital.
      </p>

      <h2>3. Données affichées</h2>
      <p>
        Les données proviennent de sources publiques (SEC, BCE, FRED, U.S. Bureau of Labor Statistics, Federal Reserve Bank of New York, Yahoo Finance, flux
        d&apos;actualité des éditeurs). Chaque chiffre est présenté avec sa source et sa date. Les cours sont <strong>différés</strong>. Malgré les contrôles
        automatiques, des erreurs, retards ou lacunes restent possibles : vérifiez auprès de la source avant toute décision. Les articles d&apos;actualité restent
        la propriété de leurs éditeurs ; mona. n&apos;en affiche que le titre, le court extrait diffusé par l&apos;éditeur dans son flux et un lien vers l&apos;article.
      </p>

      <h2>4. Compte</h2>
      <p>
        La création d&apos;un compte se fait avec Google. Vous êtes responsable de l&apos;usage de votre compte. Vous pouvez exporter vos données et supprimer votre
        compte à tout moment depuis <Link href="/settings">Paramètres</Link>.
      </p>

      <h2>5. Usage acceptable</h2>
      <ul>
        <li>Ne pas tenter d&apos;accéder aux données d&apos;autres utilisateurs ni de contourner les mesures de sécurité.</li>
        <li>Ne pas surcharger le service (extraction automatisée massive, requêtes répétées).</li>
        <li>Ne déposer que des documents que vous avez le droit d&apos;utiliser, sans contenu illicite.</li>
      </ul>
      <p>Un compte qui ne respecte pas ces règles peut être suspendu ou supprimé.</p>

      <h2>6. Vos contenus</h2>
      <p>
        Vous restez propriétaire des documents, notes et données que vous ajoutez. Ils ne servent qu&apos;à vous fournir le service, comme décrit dans la{" "}
        <Link href="/confidentialite">politique de confidentialité</Link>.
      </p>

      <h2>7. Responsabilité</h2>
      <p>
        Dans les limites permises par la loi, l&apos;éditeur ne peut être tenu responsable des pertes, notamment financières, résultant de l&apos;utilisation du
        service ou des informations qu&apos;il affiche, ni d&apos;une indisponibilité.
      </p>

      <h2>8. Droit applicable</h2>
      <p>Ces conditions sont soumises au droit français. Elles peuvent être modifiées ; la date de mise à jour figure en haut de la page.</p>

      <h2 id="editeur">Mentions légales</h2>
      <p>
        <strong>Éditeur.</strong> Site personnel édité par un particulier, à titre non professionnel et gratuit. Conformément à l&apos;article 6, III, 2 de la loi
        n° 2004-575 du 21 juin 2004 (LCEN), ses coordonnées ont été communiquées à l&apos;hébergeur.
      </p>
      <p>
        <strong>Contact.</strong> Par le suivi des demandes du projet :{" "}
        <a href="https://github.com/celinlin/mona/issues" target="_blank" rel="noreferrer">github.com/celinlin/mona/issues</a>. Pour une demande liée à vos données
        personnelles, ne publiez pas d&apos;information sensible dans un ticket public.
      </p>
      <p>
        <strong>Hébergeur.</strong> Vercel Inc., 440 N Barranca Ave #4133, Covina, CA 91723, États-Unis — vercel.com.
      </p>
      <p>
        <strong>Base de données et authentification.</strong> Supabase Inc. — supabase.com.
      </p>
    </LegalPage>
  );
}
