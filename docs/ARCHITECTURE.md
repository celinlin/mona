# mona. — Architecture

> Ce document décrit les choix techniques, les flux de données, la sécurité et les limites. Il fait foi en cas de doute.

## 1. Principes non négociables

| # | Principe | Mise en œuvre |
|---|---|---|
| 1 | Aucune donnée fabriquée | Une valeur absente reste `null` avec une raison, affichée comme « Donnée indisponible », « Historique incomplet », « Source indisponible », « Estimation non disponible »… Jamais de zéro de remplacement, jamais de données de démonstration hors des tests. |
| 2 | Pas de « live » abusif | Chaque cotation porte `latency`, `as_of` et `retrieved_at`. L'interface écrit « différé », jamais « en direct ». |
| 3 | Provenance de chaque chiffre | Faits XBRL : concept, formulaire, accession, date de dépôt, URL. Valeurs calculées : formule + entrées, chacune avec sa provenance. Documents : page et passage. Actualités : éditeur, URL, dates de publication et de récupération. |
| 4 | Vérification explicite | Statut par donnée : primaire, secondaire, recoupée, calculée, estimation, contradictoire, obsolète, indisponible (`src/lib/verification.ts`). |
| 5 | Calculs déterministes et testés | Ratios (`fundamentals/metrics.ts`), portefeuille (`lib/portfolio/engine.ts`), statistiques (`lib/analytics/stats.ts`), screener (`server/screener/`). L'IA ne calcule rien. |
| 6 | L'IA n'est pas une source | Réponses typées (fait, calcul, interprétation, hypothèse, limites), chiffres rapprochés des sources, aucune invention de consensus, d'objectif de cours ou de recommandation. Désactivable par instance (`MONA_AI=off`) et par utilisateur. |
| 7 | Isolation des données privées par la base | RLS PostgreSQL ; jamais un simple filtrage côté interface. |
| 8 | 0 €/mois | Offres gratuites uniquement ; quotas des fournisseurs comptés et respectés. |

## 2. Vue d'ensemble

```
Navigateur ─ Next.js App Router (React 19)
  Today · Markets · Companies · Research · Analytics · Screener · Portfolio · Settings
  Analytics : DuckDB-WASM + Web Workers + IndexedDB (les fichiers restent sur l'appareil)
        │ Server Components (lecture) · Route Handlers /api/* (écriture, validation zod, limites de débit)
Serveur Next.js (Vercel, fonctions Node)
  auth.ts           Supabase Auth (Google) · compte local hors production · currentUser / requireUser
  db/               pub() lecture publique · asUser(uid) transaction RLS (role authenticated + JWT claims)
  providers/        sec · market (Yahoo, FRED, BCE, BLS, NY Fed) · history · http (quotas, rythme, reprises)
  verify/           checks (journal data_checks) · quality (fraîcheur, provenance, rétention, santé)
  fundamentals/     concepts → normalize (périodes, révisions, Q4, TTM) → metrics → view (contrôles)
  documents/        parse → analyze → chunk → store (Postgres FTS) → search ; storage.ts (bucket privé)
  news/             feeds → fetch (conditionnel) → parse → classify → cluster → ingest
  screener/         frames SEC → compute → filters → nl (règles) → score → query
  portfolio.ts      journal de transactions → moteur de portefeuille (positions, TWR, XIRR, risque)
  ai/               context (registre de sources) · assistant (composition + Claude optionnel)
  jobs/runner.ts    tâches, verrous, journal sync_runs, points de contrôle, crons (UTC)
        │
PostgreSQL (Supabase en production, PGlite en local et en test — même migration)
Supabase Storage (bucket privé « documents », chemins <uid>/…)
GitHub Actions (planification) → npm run job -- --cron "<cron>"
```

## 3. Données et sécurité

### Tables publiques (lecture seule pour `anon` et `authenticated`)
`ticker_directory`, `companies`, `facts`, `filings`, `market_quotes`, `macro_series`, `macro_observations`, `news_articles`, `news_stories`, `feed_state`, `screener_records`, `data_checks`, `raw_ingest`, `sync_runs`, `provider_usage`. Écriture réservée au serveur (tâches planifiées).

### Tables privées (RLS `user_id = auth.uid()`)
`profiles`, `user_settings`, `watchlist_items`, `alert_rules`, `alert_events`, `journal_entries`, `documents`, `document_pages`, `document_tables`, `document_chunks`, `ai_answers`, `search_history`, `saved_articles`, `portfolio_transactions`, `simulations`. `local_credentials` et `local_sessions` n'ont aucune politique : inaccessibles au rôle `authenticated`.

### Exécution des requêtes privées
`asUser(uid, fn)` ouvre une transaction, exécute `set local role authenticated` et `set_config('request.jwt.claims', {"sub": uid})`, puis `fn`. `auth.uid()` lit ces claims (fonction Supabase, recréée à l'identique en local). Un identifiant non UUID est refusé avant toute requête. Les tests `tests/rls.test.ts` vérifient lecture, insertion, mise à jour, suppression et recherche plein texte entre deux comptes.

### Fichiers
Bucket privé `documents` ; clé `<uid>/<uuid>.<ext>` ; politiques Storage par propriétaire ; l'accès serveur utilise la clé `service_role` (jamais exposée) après vérification RLS de la ligne `documents`. Téléchargement : `Content-Disposition: attachment` et CSP `sandbox`. Téléversement direct : URL signée limitée au préfixe de l'utilisateur, puis enregistrement vérifié (`/api/documents/register`).

### Autres protections
En-têtes de sécurité (middleware), validation zod des entrées, requêtes paramétrées uniquement, échappement des extraits de recherche, détection d'instructions adressées à une IA dans les documents (balisage des passages, avertissement), limites de débit sur la recherche, l'assistant, les imports, la synchronisation manuelle et les cours ; suppression de compte (fichiers, lignes, identité Supabase) et export JSON ; nettoyage des caches locaux à la déconnexion.

## 4. Ingestion et vérification

Pipeline commun aux tâches : verrou (une exécution par tâche) → récupération (requêtes conditionnelles, reprises avec temporisation exponentielle, rythme par hôte, quota quotidien compté dans `provider_usage`) → validation (schéma, type, unité, date) → contrôles (valeurs atypiques par z-score robuste, recoupements, identités comptables, divisions d'actions, changements de ticker, retraitements) → écriture idempotente (`on conflict`) → journal (`sync_runs` : reçus, rejetés, message ; `data_checks` : anomalies) → point de contrôle pour les tâches longues (`watchlist_facts`).

Si une source échoue, rien n'est écrasé : la dernière valeur valide reste affichée avec sa date réelle, et la tâche `data_quality` marque la série « obsolète » selon sa cadence (quotidienne : 10 jours ; mensuelle : 105 jours).

Rétention : données brutes 30 jours, contrôles 90 jours, journal des synchronisations 90 jours, compteurs d'usage 180 jours, articles 120 jours.

## 5. Choix et alternatives écartées

| Choix | Raison | Alternative écartée |
|---|---|---|
| PostgreSQL partout (PGlite en local) | Un seul dialecte SQL, RLS testable sans service externe | SQLite local + Postgres en production (deux dialectes, RLS non testable) |
| GitHub Actions pour la planification | Gratuit, journalisé, indépendant de Vercel Hobby (crons quotidiens seulement) | Vercel Cron, Supabase pg_cron (fonctions HTTP sortantes limitées) |
| Recherche plein texte Postgres (`tsvector`, `simple` + normalisation des accents) | Incluse dans Supabase Free, soumise à la RLS | Moteur de recherche externe |
| DuckDB-WASM pour Analytics | Gros fichiers traités dans le navigateur, aucune donnée envoyée | Calcul serveur (coût, confidentialité) |
| Filtrage du screener par règles | Reproductible, explicable | Interprétation par LLM (non déterministe) |

## 6. Limites

Voir la section « Limites connues » du README.
