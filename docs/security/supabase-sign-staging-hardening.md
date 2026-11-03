# Durcissement Supabase — `reylo-sign-staging`

- Projet Supabase : `vcwkqjnowtofhtkykuyi` (`reylo-sign-staging`)
- Base PostgreSQL partagée par l'instance Documenso de staging (`reylo-documenso-staging.fly.dev`) et l'API Reylo (`api.staging.reylo.fr`).
- Date d'intervention : 2026-11-03.
- Portée : DDL de privilèges et de RLS uniquement. Aucune donnée lue en écriture, aucune ligne modifiée, aucun redéploiement.

## 1. Constat

Alertes Supabase : `rls_disabled_in_public` et `sensitive_columns_exposed`.

État mesuré avant correctif (psql, rôle `postgres`) :

| Objet | ACL avant | Effet |
| --- | --- | --- |
| Schéma `public` | `{pg_database_owner=UC/pg_database_owner, =U/pg_database_owner, postgres=U/pg_database_owner, anon=U/pg_database_owner, authenticated=U/pg_database_owner, service_role=U/pg_database_owner}` | `USAGE` pour `anon`/`authenticated` **et** pour `PUBLIC` (entrée `=U`) |
| 54 tables `public` | `{postgres=arwdDxtm/postgres, anon=arwdDxtm/postgres, authenticated=arwdDxtm/postgres, service_role=arwdDxtm/postgres}` | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` sur **54/54** tables |
| 11 séquences | `{..., anon=rwU/postgres, authenticated=rwU/postgres}` | `SELECT, UPDATE, USAGE` sur **11/11** |
| 35 fonctions `public` | `{=X/postgres, ...}` + `anon=X`, `authenticated=X` | `EXECUTE` pour `PUBLIC` **et** pour `anon`/`authenticated` |
| Base `postgres` | `{=Tc/postgres, ...}` | `CONNECT`, `TEMP` pour `PUBLIC` |
| `pg_default_acl` (grantor `postgres`, schéma `public`) | `anon`/`authenticated` = `arwdDxtm` (tables), `rwU` (séquences), `X` (fonctions) | chaque migration Prisma recréait les droits d'exposition |

- 54 tables, **54 sans RLS** avant intervention.
- `authenticator` (rôle de connexion PostgREST) n'a aucun privilège direct sur les tables : il hérite de `USAGE` via son appartenance à `anon`/`authenticated`.
- Exploitabilité prouvée : `SET ROLE anon; SELECT count(*) FROM public."User"` → **2** ; `SET ROLE authenticated; SELECT count(*) FROM public."Envelope"` → **5**.
- Aucun consommateur légitime : `pg_stat_statements` ne montre, pour `anon`/`authenticated`, que les requêtes de ce diagnostic. Documenso et l'API Reylo se connectent en `postgres` (compteur de requêtes `postgres` passé de 881 à 894 pendant la vérification) ; PostgREST se connecte en `authenticator`.
- `postgres` est propriétaire des tables, de la base et du schéma, et porte `BYPASSRLS` ; `service_role` porte aussi `BYPASSRLS`.

## 2. Décision

**Option A + option B**, et **option C recommandée** côté dashboard.

- **A — révocation des privilèges (`PUBLIC`, `anon`, `authenticated`)** : supprime réellement l'accès. Le piège à ne pas manquer est le pseudo-rôle `PUBLIC` : `REVOKE ... FROM anon, authenticated` seul laisserait `=U` sur le schéma et `=X` sur les fonctions. `ALTER DEFAULT PRIVILEGES` rend le correctif durable face aux migrations Prisma (Documenso migre souvent). Modèle déjà éprouvé sur `reylo-staging`.
- **B — RLS activée sans policy** : ceinture et bretelles. Documenso ne peut pas casser puisque `postgres` est propriétaire et `BYPASSRLS` ; PostgREST n'obtient plus aucune ligne même si un `GRANT` était réintroduit par erreur. C'est aussi ce qui fait taire les deux alertes Supabase, qui raisonnent sur `relrowsecurity` et sur l'exposition des colonnes, pas sur les ACL.
- **C — désactivation de la Data API** dans le dashboard Supabase : recommandée, mais hors de portée d'un agent et non réversible depuis le dépôt. À traiter par un humain (§ 6).

Écartés :

- **A seul** : l'exposition disparaît, mais les alertes `rls_disabled_in_public` / `sensitive_columns_exposed` continuent de se déclencher et un futur `GRANT` (dashboard, script, migration) rouvre tout.
- **B seul** : les `GRANT` restent en place, les 11 séquences restent manipulables, les fonctions restent exécutables, et toute nouvelle table créée par Prisma arrive **sans RLS** — la régression revient silencieusement à la première migration.
- **C seul** : dépend du dashboard, ne protège pas si la Data API est réactivée, et ne corrige pas les droits hérités.

Compromis assumé : `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` prend un verrou `ACCESS EXCLUSIVE` bref par table. La transaction a été appliquée avec `lock_timeout = '5s'` pour échouer proprement plutôt que bloquer la signature. Aucun `DROP`, `DELETE`, `TRUNCATE` ni `UPDATE` de données n'a été exécuté.

## 3. SQL appliqué

Une transaction unique, exécutée en `postgres` :

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- A. Schéma : PUBLIC perd USAGE, anon/authenticated aussi.
REVOKE ALL ON SCHEMA public FROM PUBLIC, anon, authenticated;
-- PostgREST (authenticator) doit garder USAGE pour reconstruire son cache de schéma.
GRANT USAGE ON SCHEMA public TO authenticator;

-- A. Objets existants.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- A. Objets futurs créés par les migrations Prisma (grantor postgres).
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

-- B. RLS sans policy sur toutes les tables public.
DO $$
DECLARE rel regclass;
BEGIN
  FOR rel IN
    SELECT c.oid::regclass FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', rel);
  END LOOP;
END $$;

COMMIT;
```

`service_role` et `postgres` sont volontairement laissés intacts.

Avertissements attendus et sans effet : les 31 fonctions de l'extension `pg_trgm` installées dans `public` appartiennent à `supabase_admin` ; `postgres` ne peut pas révoquer leurs droits (`WARNING: no privileges could be revoked`). Elles restent exécutables par `anon` mais ne donnent accès à aucune donnée applicative.

## 4. Rollback

Restaure l'état antérieur (ACL et RLS) sans toucher aux données :

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- RLS off.
DO $$
DECLARE rel regclass;
BEGIN
  FOR rel IN
    SELECT c.oid::regclass FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY', rel);
  END LOOP;
END $$;

-- Droits hérités.
GRANT USAGE ON SCHEMA public TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO PUBLIC;

-- Droits explicites anon/authenticated.
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL TABLES    IN SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated;

-- Droits par défaut pour les futurs objets Prisma.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated;

-- Retour à l'état exact : authenticator n'avait pas de USAGE direct.
REVOKE USAGE ON SCHEMA public FROM authenticator;

COMMIT;
```

## 5. Preuves après correctif

| Mesure | Avant | Après |
| --- | --- | --- |
| `USAGE` schéma `public` — `anon` / `authenticated` | oui | **non** |
| `USAGE` schéma `public` — `authenticator` | hérité | **oui (direct)** |
| Tables avec `SELECT/INSERT/UPDATE/DELETE/TRUNCATE` — `anon` | 54/54 | **0/54** |
| Tables avec `SELECT/INSERT/UPDATE/DELETE/TRUNCATE` — `authenticated` | 54/54 | **0/54** |
| Séquences avec `USAGE/SELECT/UPDATE` — `anon` / `authenticated` | 11/11 | **0/11** |
| Tables avec RLS | 0/54 | **54/54** |
| `pg_default_acl` (grantor `postgres`, `public`) | `anon`+`authenticated` présents | **absents** (`postgres`, `service_role` seulement) |
| `postgres` / `service_role` — tables accessibles | 54/54 | 54/54 (inchangé) |

- ACL du schéma après : `{pg_database_owner=UC/pg_database_owner, postgres=U/pg_database_owner, service_role=U/pg_database_owner, authenticator=U/pg_database_owner}`.
- Test d'accès PostgREST simulé : `SET ROLE anon; SELECT count(*) FROM public."User";` → `ERROR: permission denied for schema public` (SQLSTATE 42501).
- Rôle `authenticator` : introspection toujours possible (209 entrées `pg_class` visibles), aucun privilège table.
- Lecture applicative en `postgres` : `SELECT count(*) FROM public."Envelope"` → **5**.
- Application : `GET /` → **302** (identique à avant), `GET /signin` → **200**, `GET /api/health` → **200**.
- API Reylo (même base) : `GET https://api.staging.reylo.fr/api/health` → **200**.
- REST public sans clé : `GET /rest/v1/` et `GET /rest/v1/Envelope?select=id&limit=1` → **401** (inchangé ; Supabase refuse avant d'atteindre la base).

## 6. Reste à faire (hors agent)

1. **Option C, dashboard Supabase** : désactiver la Data API (ou retirer `public` des *Exposed schemas*) pour le projet `vcwkqjnowtofhtkykuyi`. Vérifier ensuite que les deux alertes disparaissent du Security Advisor.
2. **Vérification avec une vraie clé `anon`** (non disponible dans cet environnement) : depuis le dashboard, `curl -s -o /dev/null -w '%{http_code}' "$SUPABASE_URL/rest/v1/Envelope?select=id&limit=1" -H "apikey: $ANON_KEY"` doit renvoyer `401`/`403` et non `200`. À faire une fois, sans coller la clé dans un fichier.
3. **Droits par défaut de `supabase_admin`** : `pg_default_acl` conserve `anon`/`authenticated` pour les objets créés par `supabase_admin` dans `public`. Ne concerne pas les migrations Documenso (grantor `postgres`), mais à corriger avec `supabase_admin` ou via le dashboard si ce rôle crée un jour des tables applicatives.
4. **31 fonctions `pg_trgm`** restent exécutables par `anon` (propriétaire `supabase_admin`) : sans accès aux données, risque nul. À révoquer avec `supabase_admin` si l'on veut un état parfaitement propre.
5. **Audit d'écriture** : `anon`/`authenticated` avaient `INSERT/UPDATE/DELETE/TRUNCATE` sur 54 tables. `pg_stat_statements` ne montre aucune requête applicative sous ces rôles, mais un contrôle des logs Supabase (API REST) sur la période d'exposition reste prudent. Aucune indication de modification constatée.
