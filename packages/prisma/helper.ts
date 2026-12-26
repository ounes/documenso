/// <reference types="@documenso/tsconfig/process-env.d.ts" />

export const getDatabaseUrl = () => {
  if (process.env.NEXT_PRIVATE_DATABASE_URL) {
    return process.env.NEXT_PRIVATE_DATABASE_URL;
  }

  if (process.env.POSTGRES_URL) {
    process.env.NEXT_PRIVATE_DATABASE_URL = process.env.POSTGRES_URL;
    process.env.NEXT_PRIVATE_DIRECT_DATABASE_URL = process.env.POSTGRES_URL;
  }

  if (process.env.DATABASE_URL) {
    process.env.NEXT_PRIVATE_DATABASE_URL = process.env.DATABASE_URL;
    process.env.NEXT_PRIVATE_DIRECT_DATABASE_URL = process.env.DATABASE_URL;
  }

  if (process.env.DATABASE_URL_UNPOOLED) {
    process.env.NEXT_PRIVATE_DIRECT_DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
  }

  if (process.env.POSTGRES_PRISMA_URL) {
    process.env.NEXT_PRIVATE_DATABASE_URL = process.env.POSTGRES_PRISMA_URL;
  }

  if (process.env.POSTGRES_URL_NON_POOLING) {
    process.env.NEXT_PRIVATE_DIRECT_DATABASE_URL = process.env.POSTGRES_URL_NON_POOLING;
  }

  // If we don't have a database URL, we can't normalize it.
  if (!process.env.NEXT_PRIVATE_DATABASE_URL) {
    return undefined;
  }

  // We change the protocol from `postgres:` to `https:` so we can construct a easily
  // mofifiable URL.
  const url = new URL(process.env.NEXT_PRIVATE_DATABASE_URL.replace('postgres://', 'https://'));

  // If we're using a connection pool, we need to let Prisma know that
  // we're using PgBouncer.
  if (process.env.NEXT_PRIVATE_DATABASE_URL !== process.env.NEXT_PRIVATE_DIRECT_DATABASE_URL) {
    url.searchParams.set('pgbouncer', 'true');

    process.env.NEXT_PRIVATE_DATABASE_URL = url.toString().replace('https://', 'postgres://');
  }

  return withPoolSettings(process.env.NEXT_PRIVATE_DATABASE_URL);
};

/**
 * Taille du pool Prisma et délai d'attente d'une connexion, posés par variables d'environnement
 * (`fly.toml`) tant que l'URL ne les fixe pas elle-même.
 *
 * Sans réglage, Prisma retient `nombre de processeurs × 2 + 1` connexions, soit 3 sur une machine
 * partagée à un cœur, et attend 10 s : deux ou trois requêtes lentes épuisent alors le pool
 * (`P2024`), le contrôle de santé échoue et Fly retire la machine. Les valeurs retenues par Keylo
 * (10 connexions, 20 s) sont justifiées dans `deploy/POOL.md`.
 */
export const withPoolSettings = (rawUrl: string): string => {
  const url = new URL(rawUrl.replace(/^postgres(ql)?:\/\//, 'https://'));
  const limit = Number(process.env.KEYLO_DB_CONNECTION_LIMIT);
  const timeout = Number(process.env.KEYLO_DB_POOL_TIMEOUT);

  if (Number.isInteger(limit) && limit > 0 && !url.searchParams.has('connection_limit')) {
    url.searchParams.set('connection_limit', String(limit));
  }

  if (Number.isInteger(timeout) && timeout > 0 && !url.searchParams.has('pool_timeout')) {
    url.searchParams.set('pool_timeout', String(timeout));
  }

  return url.toString().replace('https://', 'postgres://');
};
