# Pool de connexions et santé — service de signature Keylo

Incident du 26/12/2026 en staging, 21 h 50 : `P2024` (délai d'attente d'une connexion du pool, `connection_limit=3`), la route `/api/health` échoue sur la base, Fly retire la machine du routage (503), la machine était arrêtée, rétablie par un réveil à 22 h 01. Base et certificat intacts.

## Cause racine

1. **Pool trop petit.** Sans réglage, Prisma retient `nombre de processeurs × 2 + 1` connexions : 3 sur `shared-cpu-1x`. Le trafic web, les tâches de fond du processus (relève des tâches planifiées toutes les 30 s, envois, relances) et la route de santé se partagent ces 3 connexions, avec un délai d'attente de 10 s par défaut.
2. **Contrôle Fly trop sensible.** Le contrôle interrogeait `/api/health`, qui fait un `SELECT 1`. Un seul passage lent de la base suffisait à le faire échouer ; avec une machine, Fly renvoyait 503 à tous.
3. **Machine arrêtée à l'inactivité.** `auto_stop_machines = "stop"` : les tâches de fond (webhooks, relances) ne tournent plus quand la machine dort.

## Réglages

| Réglage | Valeur | Raison |
| --- | --- | --- |
| `KEYLO_DB_CONNECTION_LIMIT` (`connection_limit`) | **10** par machine | 3 était le défaut Prisma d'un cœur. 10 couvre les requêtes web et les tâches de fond simultanées et laisse de la marge sous le pooler. À recalculer si on ajoute des machines : `floor((taille du pool du pooler − 5) / nombre de machines)`, les 5 connexions restantes servant aux migrations et à l'administration. |
| `KEYLO_DB_POOL_TIMEOUT` (`pool_timeout`) | **20 s** | Sous rafale, une requête attend une connexion libre au lieu d'échouer à 10 s. Au-delà de 20 s, mieux vaut une erreur franche. |
| Contrôle Fly | **`/api/live`** (sans base), intervalle 15 s, délai 5 s, grâce 60 s | Un ralentissement passager de la base ne retire plus la machine. L'état réel reste sur `/api/health` (base, certificat), qui répond en 4 s au plus et expose `database.latencyMs`. |
| `auto_stop_machines` | production **`off`**, `min_machines_running = 1` ; staging **`suspend`**, `0` | En production les tâches de fond exigent une machine allumée. En staging la veille limite le coût : premier appel en 25 s environ, tâches de fond arrêtées pendant la veille. |

`pooler` : l'URL doit passer par le pooler Supabase (port 6543, mode transaction) ; `pgbouncer=true` est posé automatiquement quand l'URL poolée diffère de l'URL directe (`packages/prisma/helper.ts`). **Taille du pool du pooler : à relire dans la console Supabase du projet** avant de fixer `KEYLO_DB_CONNECTION_LIMIT` en production.

Les variables sont dans `fly.toml` et `fly.production.toml` (non secrètes). Une valeur déjà présente dans l'URL (`connection_limit`, `pool_timeout`) l'emporte.

## Ce qui n'est pas séparé

Les tâches de fond partagent le pool du trafic : le fournisseur de tâches « local » s'exécute dans le processus web et ses handlers utilisent le même client Prisma. Les isoler demanderait un second groupe de processus Fly avec un client dédié ; non fait, à reprendre seulement si les mesures ci-dessous l'exigent.

## Mesure en charge

`deploy/keylo/load-signing.mjs` : N sessions de signature simultanées (liens de documents **fictifs** créés pour l'essai) plus une sonde de `/api/health` toutes les 2 s. Il affiche les latences (médiane, p95, p99), les statuts, les erreurs de pool et la latence de base maximale.

```bash
node deploy/keylo/load-signing.mjs --urls urls.txt --concurrency 50 --base https://sign-staging.reylo.fr
```

Mesures du 27/12/2026 sur staging (`shared-cpu-1x`, 1 Go), 50 sessions simultanées sur 5 documents fictifs :

| Essai | Réussite | Médiane | p95 |
| --- | --- | --- | --- |
| Vagues espacées de 6 s | 250 sur 250 | 2,5 s | 5,0 s |
| 10 vagues enchaînées | 500 sur 500 | 17,2 s | 40,0 s |

Aucune erreur `P2024`. La limite est le processeur : Fly garantit 6,25 % d'un cœur par processeur partagé, soit environ 2 ouvertures par seconde une fois les crédits de rafale épuisés.

Machine de production retenue : `shared-cpu-2x`, 2 Go (12,5 % d'un cœur garantis, environ 4 ouvertures par seconde par extrapolation, **non mesuré**). Refaire l'essai dessus avant l'ouverture. Signe de saturation : `/api/live` en échec ou latence en hausse avec une base rapide.
