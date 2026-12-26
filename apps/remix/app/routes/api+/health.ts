import { getCertificateStatus } from '@documenso/lib/server-only/cert/cert-status';
import { prisma } from '@documenso/prisma';

type CheckStatus = 'ok' | 'warning' | 'error';

/** Au-delà, la base est comptée en échec : le contrôle répond vite plutôt que de rester suspendu. */
const DATABASE_CHECK_TIMEOUT_MS = 4000;

export const loader = async () => {
  const checks: {
    database: { status: CheckStatus; latencyMs?: number };
    certificate: { status: CheckStatus };
  } = {
    database: { status: 'ok' },
    certificate: { status: 'ok' },
  };

  let overallStatus: CheckStatus = 'ok';

  const startedAt = Date.now();

  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error('database timeout')), DATABASE_CHECK_TIMEOUT_MS)),
    ]);
    checks.database = { status: 'ok', latencyMs: Date.now() - startedAt };
  } catch {
    checks.database = { status: 'error', latencyMs: Date.now() - startedAt };
    overallStatus = 'error';
  }

  try {
    const certStatus = await getCertificateStatus();

    if (certStatus.isAvailable) {
      checks.certificate = { status: 'ok' };
    } else {
      checks.certificate = { status: 'warning' };

      if (overallStatus === 'ok') {
        overallStatus = 'warning';
      }
    }
  } catch {
    checks.certificate = { status: 'error' };
    overallStatus = 'error';
  }

  return Response.json(
    {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      checks,
    },
    { status: overallStatus === 'error' ? 500 : 200 },
  );
};
