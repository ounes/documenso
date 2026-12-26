/**
 * Vivacité du processus, sans base de données ni certificat. Le contrôle Fly interroge cette route :
 * un ralentissement passager de la base ne doit pas faire retirer la machine du routage (503 pour
 * tous). L'état réel (base, certificat) reste sur `/api/health`, utilisé par la supervision.
 */
export const loader = () => Response.json({ status: 'ok', timestamp: new Date().toISOString() }, { status: 200 });
