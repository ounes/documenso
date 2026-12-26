import { afterEach, describe, expect, it } from 'vitest';

import { withPoolSettings } from './helper';

const url = 'postgres://user:pass@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?pgbouncer=true';

describe('withPoolSettings', () => {
  afterEach(() => {
    delete process.env.KEYLO_DB_CONNECTION_LIMIT;
    delete process.env.KEYLO_DB_POOL_TIMEOUT;
  });

  it("laisse l'URL telle quelle sans réglage", () => {
    expect(withPoolSettings(url)).toBe(url);
  });

  it('pose la taille du pool et le délai depuis les variables', () => {
    process.env.KEYLO_DB_CONNECTION_LIMIT = '10';
    process.env.KEYLO_DB_POOL_TIMEOUT = '20';
    const result = new URL(withPoolSettings(url).replace('postgres://', 'https://'));

    expect(result.searchParams.get('connection_limit')).toBe('10');
    expect(result.searchParams.get('pool_timeout')).toBe('20');
    expect(result.searchParams.get('pgbouncer')).toBe('true');
    expect(result.host).toBe('aws-1-eu-central-1.pooler.supabase.com:6543');
  });

  it("ne remplace pas ce que l'URL fixe déjà", () => {
    process.env.KEYLO_DB_CONNECTION_LIMIT = '10';
    process.env.KEYLO_DB_POOL_TIMEOUT = '20';
    const result = new URL(
      withPoolSettings(`${url}&connection_limit=5&pool_timeout=7`).replace('postgres://', 'https://'),
    );

    expect(result.searchParams.get('connection_limit')).toBe('5');
    expect(result.searchParams.get('pool_timeout')).toBe('7');
  });

  it('ignore une valeur invalide', () => {
    process.env.KEYLO_DB_CONNECTION_LIMIT = 'abc';
    process.env.KEYLO_DB_POOL_TIMEOUT = '-3';

    expect(withPoolSettings(url)).toBe(url);
  });
});
