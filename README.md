# mona.

**Beyond the numbers.** — Financial Intelligence & Research.

mona. est une plateforme personnelle d'analyse financière en français : marchés, entreprises, actualités, documents, portefeuille et analyses de données. Elle repose sur une règle simple : **aucune donnée inventée**. Chaque valeur affiche sa source, sa date et son statut de vérification ; une donnée manquante est signalée comme telle (« Donnée indisponible », « Historique incomplet », « Source indisponible »…), jamais remplacée par zéro ou par une estimation.

Coût d'exploitation visé : **0 €/mois** (GitHub, Vercel Hobby, Supabase Free, GitHub Actions). Aucun service payant n'est requis.

## Pages

| Page | Accès | Contenu |
|---|---|---|
| Today | public | Brief du jour (faits, sources, dates de publication et d'événement), aperçu des marchés, actualités classées et dédupliquées, filtres par thème, « depuis votre dernière visite » si connecté |
| Markets | public | Indices, secteurs, taux, inflation, devises, matières premières, cryptoactifs ; source, date d'observation, latence et statut de vérification de chaque valeur |
| Companies | public (+ privé si connecté) | Fiche société SEC (comptes normalisés, ratios, provenance au clic, contrôles comptables, publications), comparaison ; watchlist, documents et journal si connecté |
| Research | privé | Bibliothèque de documents (PDF, Excel, CSV, Word, PowerPoint, HTML/iXBRL), recherche plein texte, comparaison de versions, journal, analyses enregistrées |
| Analytics | public, données locales | Atelier DuckDB-WASM dans le navigateur : SQL, statistiques, corrélations, régression, anomalies, projections. Les fichiers ne quittent pas l'appareil |
| Screener | public | Univers SEC XBRL (~7 600 sociétés), critères en langage courant traduits par règles visibles, score relatif avec avertissement |
| Portfolio | privé | Transactions, positions, performance (TWR, XIRR), risque (volatilité, perte maximale, bêta), allocation, concentration ; watchlist et alertes |
| Settings | privé | Santé des données, synchronisations, sources et quotas, confidentialité (IA), export et suppression du compte |

## Démarrage local

```bash
npm install
```

```bash
cp .env.example .env.local
```

```bash
npm run dev
```

Sans Supabase, mona. utilise une base PostgreSQL embarquée (PGlite, dans `./data/pg`) et propose de créer un compte local à la première visite de `/setup`. Pour charger des données réelles :

```bash
npm run job -- market_quotes macro news sec_directory
```

PGlite n'accepte qu'un processus à la fois : arrêtez le serveur de développement avant de lancer une tâche en ligne de commande sur le même répertoire de données.

## Architecture

- **Next.js 15 (App Router) + React 19**, TypeScript strict, Tailwind CSS 4.
- **PostgreSQL partout** : Supabase en production (`DATABASE_URL`), PGlite en local et dans les tests — même schéma, mêmes règles de sécurité (`supabase/migrations/`).
- **Sécurité par la base (RLS)** : chaque table privée a une politique `user_id = auth.uid()`. Le serveur exécute les requêtes privées dans une transaction `set local role authenticated` avec l'identifiant de l'utilisateur : même une requête qui oublierait un filtre ne peut pas lire les données d'un autre compte (testé dans `tests/rls.test.ts`).
- **Authentification** : Google via Supabase Auth (portées `openid email profile` uniquement — aucun accès à Gmail, Drive ou aux contacts). Compte local par mot de passe (scrypt) uniquement hors production.
- **Stockage des documents** : bucket Supabase privé `documents`, chemins préfixés par l'identifiant utilisateur, politiques de stockage par propriétaire ; téléversement direct par URL signée.
- **Planification** : GitHub Actions (`.github/workflows/ingest.yml`) exécute les tâches côté serveur, ordinateur éteint. Un seul planificateur en production (le planificateur intégré se désactive sur Vercel ou avec `DATABASE_URL`).
- **Moteur de vérification** (`src/lib/verification.ts`, `src/lib/server/verify/`) : validation de schéma, de type, d'unité et de date ; valeurs atypiques signalées (jamais supprimées) ; recoupement entre sources (EUR/USD BCE vs marché, Treasury 10 ans FRED vs ^TNX) ; identités comptables ; divisions d'actions ; retraitements ; fraîcheur selon la cadence de chaque série. Statuts : primaire, secondaire, recoupée, calculée, estimation, contradictoire, obsolète, indisponible.

Détails : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Mise en service : [`docs/SETUP.md`](docs/SETUP.md).

## Sources

| Source | Données | Statut |
|---|---|---|
| SEC EDGAR (XBRL companyfacts, frames, submissions) | Comptes, publications, annuaire des émetteurs | Officielle, domaine public |
| BCE (Data Portal) | Taux directeurs, courbe AAA, taux de change de référence | Officielle |
| FRED, BLS, Fed de New York | Taux US, inflation, emploi (relais BLS/NY Fed si FRED inaccessible) | Officielles |
| Yahoo Finance (endpoint non officiel) | Cours différés d'indices, ETF, matières premières, cryptoactifs | Secondaire, désactivable |
| Flux RSS d'institutions et de médias | Actualités (titre, résumé fourni par l'éditeur, lien) | Selon les conditions de chaque flux ; aucun contournement de paywall |
| Anthropic (optionnel) | Rédaction de synthèses à partir des sources citées | Jamais une source de données |

## Tâches planifiées (UTC)

| Tâche | Cron | Rôle |
|---|---|---|
| `news`, `market_quotes` | `17 */3 * * *` | Actualités (requêtes conditionnelles, déduplication) ; cours différés + contrôle des valeurs atypiques |
| `macro` | `41 5,17 * * *` | BCE, FRED/BLS/NY Fed, recoupements |
| `sec_directory` | `23 4 * * 1` | Annuaire SEC, changements de ticker |
| `watchlist_filings` | `47 */6 * * *` | Publications des sociétés suivies, alertes |
| `watchlist_facts` | `53 6 * * *` | Faits XBRL des sociétés suivies, alertes de critères (reprise sur point de contrôle) |
| `screener` | `11 3 * * 0` | Univers du screener (≈30 requêtes SEC) |
| `documents` | `7 */2 * * *` | Documents en attente d'analyse (filet de sécurité ; le traitement démarre aussi à l'import) |
| `daily_brief` | `5 5 * * *` | Brief du matin |
| `data_quality` | `29 6 * * *` | Fraîcheur, provenance, purge des données brutes anciennes |

Chaque exécution est journalisée (`sync_runs` : statut, éléments reçus et rejetés, message) et visible dans Settings. Un verrou empêche deux exécutions simultanées d'une même tâche ; les lancements manuels sont limités par un intervalle minimal. En cas d'échec d'une source, la dernière valeur valide reste affichée avec sa date réelle.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run lint
```

Les tests couvrent notamment : isolation entre comptes (RLS, lecture, écriture, suppression, documents), analyse de documents et recherche, moteur de portefeuille, screener, actualités, statistiques d'Analytics, règles de vérification, panne d'un fournisseur, quota atteint, sources contradictoires, cohérence entre les tâches et le workflow GitHub Actions. `npm run test:live` interroge réellement SEC EDGAR.

## Limites connues

- Les cours proviennent d'un endpoint Yahoo Finance non officiel (différé, usage personnel) ; aucun fournisseur de cotations sous licence gratuit n'est branché.
- Pas de calendrier de résultats, de consensus ni d'objectifs de cours : aucune source gratuite et autorisée.
- Les sociétés cotées uniquement en Europe n'ont pas de comptes structurés automatiques (ESEF non intégré) : leurs rapports s'importent dans Research.
- Les documents numérisés (images) nécessitent un OCR non inclus ; ils sont signalés « OCR requis ».
- Supabase Free met en pause un projet inactif pendant 7 jours ; les tâches planifiées le maintiennent actif.
- Vercel Hobby est réservé à un usage personnel non commercial.

## Licence

Usage personnel. Les données de tiers restent soumises aux conditions de leurs fournisseurs.
