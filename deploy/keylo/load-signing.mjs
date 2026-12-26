#!/usr/bin/env node
/**
 * Charge de signature : N sessions simultanées sur des liens de signature de documents FICTIFS,
 * plus une sonde de /api/health. Lecture seule : ouvre les pages de signature, ne signe rien.
 *
 *   node deploy/keylo/load-signing.mjs --urls urls.txt --concurrency 50 --base https://sign-staging.reylo.fr
 *
 * `urls.txt` : un lien de signature par ligne (chemin ou URL complète). Aucun secret n'est lu ni affiché.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const base = flag('--base', 'https://sign-staging.reylo.fr').replace(/\/+$/, '');
const concurrency = Number(flag('--concurrency', '50'));
const rounds = Number(flag('--rounds', '3'));
const file = flag('--urls');
if (!file) {
  console.error('erreur: --urls <fichier> obligatoire');
  process.exit(2);
}
const links = readFileSync(file, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => (line.startsWith('http') ? line : `${base}${line.startsWith('/') ? '' : '/'}${line}`));
if (links.length === 0) {
  console.error('erreur: aucun lien dans le fichier');
  process.exit(2);
}

const percentile = (values, p) => {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
};

async function timed(url) {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(40_000), redirect: 'manual' });
    await response.arrayBuffer();
    return { ms: performance.now() - started, status: response.status };
  } catch (error) {
    return { ms: performance.now() - started, status: 0, error: error.name };
  }
}

const sessions = [];
const probes = [];
let running = true;
const probe = (async () => {
  while (running) {
    const started = performance.now();
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(15_000) });
      const body = await response.json().catch(() => ({}));
      probes.push({
        ms: performance.now() - started,
        status: response.status,
        db: body?.checks?.database?.latencyMs ?? null,
        dbStatus: body?.checks?.database?.status ?? null,
      });
    } catch {
      probes.push({ ms: performance.now() - started, status: 0, db: null, dbStatus: null });
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
})();

const queue = [];
for (let round = 0; round < rounds; round += 1) {
  for (let i = 0; i < concurrency; i += 1) {
    queue.push(links[i % links.length]);
  }
}
const wallStart = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (queue.length > 0) {
      const url = queue.shift();
      sessions.push(await timed(url));
    }
  }),
);
const wallMs = performance.now() - wallStart;
running = false;
await probe;

const count = (rows, pick) => rows.reduce((acc, row) => ({ ...acc, [pick(row)]: (acc[pick(row)] ?? 0) + 1 }), {});
const ms = sessions.map((row) => row.ms);
console.log(
  JSON.stringify(
    {
      base,
      concurrency,
      requests: sessions.length,
      durationS: Math.round(wallMs / 100) / 10,
      throughputPerS: Math.round((sessions.length / (wallMs / 1000)) * 10) / 10,
      statuts: count(sessions, (row) => row.status),
      erreursReseau: count(
        sessions.filter((row) => row.error),
        (row) => row.error,
      ),
      latenceMs: {
        p50: percentile(ms, 50),
        p95: percentile(ms, 95),
        p99: percentile(ms, 99),
        max: Math.round(Math.max(...ms)),
      },
      sondeSante: {
        passages: probes.length,
        statuts: count(probes, (row) => row.status),
        latenceMsP95: percentile(
          probes.map((row) => row.ms),
          95,
        ),
        baseLatenceMsMax: Math.max(0, ...probes.map((row) => row.db ?? 0)),
        baseEnErreur: probes.filter((row) => row.dbStatus === 'error').length,
      },
    },
    null,
    2,
  ),
);
