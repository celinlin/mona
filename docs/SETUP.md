# Mise en service de mona. (production gratuite)

Checklist des opérations manuelles. Rien ici n'active de facturation : restez sur les offres gratuites (Supabase Free, Vercel Hobby, GitHub Free) et n'ajoutez aucun moyen de paiement.

Ordre conseillé : Supabase → Google Cloud → Supabase Auth → Vercel → GitHub → vérifications.

---

## 1. Supabase (base, authentification, stockage)

1. Créer un projet sur supabase.com (offre **Free**). Région proche (ex. `eu-west-3` Paris). Noter le mot de passe de la base.
2. **Project Settings → API** : relever
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - clé `anon` (publique) → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - clé `service_role` (secrète, serveur uniquement) → `SUPABASE_SERVICE_ROLE_KEY`
3. **Project Settings → Database → Connection string** : choisir **Transaction pooler** (port 6543) → `DATABASE_URL`.
4. Appliquer le schéma, au choix :
   - depuis votre poste : `DATABASE_URL=… npm run db:migrate`
   - ou coller le contenu de `supabase/migrations/20261213000000_init.sql` dans **SQL Editor** puis **Run**.
5. Vérifier dans **Table Editor** que les tables privées (`documents`, `journal_entries`, `portfolio_transactions`…) affichent « RLS enabled ».
6. Vérifier dans **Storage** que le bucket `documents` existe et est **privé** (créé par la migration ; sinon le créer, non public).

## 2. Google Cloud (connexion Google)

1. console.cloud.google.com → créer un projet (aucune facturation nécessaire).
2. **APIs & Services → OAuth consent screen** : type *External*, nom de l'application « mona. », adresse de contact.
   Portées : uniquement `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. **N'ajoutez aucune portée Gmail, Drive ou Contacts.**
3. **Credentials → Create credentials → OAuth client ID** : type *Web application*.
   - Authorized redirect URI : `https://<project-ref>.supabase.co/auth/v1/callback`
4. Relever le *Client ID* et le *Client secret*.
5. Tant que l'application est en mode « Testing », ajouter votre adresse dans *Test users* (suffisant pour un usage personnel).

## 3. Supabase Auth

1. **Authentication → Providers → Google** : activer, coller Client ID et Client secret.
2. **Authentication → URL Configuration** :
   - Site URL : `https://<votre-domaine-vercel>`
   - Redirect URLs : `https://<votre-domaine-vercel>/auth/callback` (et `http://localhost:3000/auth/callback` pour le développement).
3. Optionnel : désactiver les autres fournisseurs (e-mail/mot de passe) si vous ne voulez que Google.

## 4. Vercel (hébergement)

1. Importer le dépôt GitHub dans Vercel (offre **Hobby**).
2. **Settings → Environment Variables** (Production) :
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` (ne jamais les préfixer par `NEXT_PUBLIC_`)
   - `SEC_USER_AGENT` = `mona research <votre-adresse-de-contact>`
   - optionnel : `ANTHROPIC_API_KEY` (sinon l'assistant reste en mode déterministe), `MONA_AI=off` pour couper l'IA.
   - retirer les anciennes variables `MONARCH_*` (démo publique) si elles existent.
3. Redéployer. Ne pas activer Vercel Cron : la planification est faite par GitHub Actions (un seul planificateur).
4. Vérifier que la protection de déploiement n'empêche pas l'accès public à Today si vous voulez le partager.

## 5. GitHub (planification serveur)

1. **Settings → Secrets and variables → Actions → New repository secret** :
   - `DATABASE_URL` (le même que Vercel ; sans lui le workflow s'arrête proprement avec un avertissement)
   - `SEC_USER_AGENT`
   - `NEXT_PUBLIC_SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` (nécessaires pour traiter les documents stockés dans Supabase Storage)
2. **Actions** : activer les workflows si GitHub les a désactivés, puis lancer **Ingestion planifiée → Run workflow** avec `market_quotes macro news sec_directory` pour le premier remplissage, puis `screener`.
3. Dépôt public : minutes GitHub Actions illimitées. Dépôt privé : environ 700 exécutions courtes par mois, à surveiller dans **Settings → Billing → Usage** (quota gratuit de 2 000 minutes).

## 6. Vérifications

- [ ] `https://<domaine>/` affiche Today sans connexion, avec dates et sources réelles.
- [ ] « Se connecter » ouvre Google ; l'écran de consentement ne demande que nom et e-mail.
- [ ] Après connexion, Portfolio, Research et Settings sont accessibles ; un second compte ne voit aucune donnée du premier.
- [ ] Settings → Santé des données : dernières synchronisations « Réussie », prochaines exécutions affichées.
- [ ] Un document importé apparaît dans Research puis passe à l'état « prêt ».
- [ ] Settings → Compte : l'export JSON se télécharge ; la suppression efface le compte.
- [ ] Aucun secret dans le dépôt : `git grep -nE "service_role|sk-ant-|eyJhbGci"` ne renvoie rien.

## Sauvegardes et diagnostic

- Supabase Free ne fournit pas de sauvegarde à la demande : exporter régulièrement avec `pg_dump "$DATABASE_URL" > mona.sql` (connexion *session* port 5432), et vos données personnelles via Settings → Exporter.
- Les journaux d'ingestion sont dans GitHub → Actions et dans Settings → Synchronisations ; les erreurs serveur dans Vercel → Logs.
- En cas de « Quota API atteint », la tâche reprend automatiquement le lendemain (UTC) ; les valeurs précédentes restent affichées avec leur date.
