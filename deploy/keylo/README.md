# Keylo Documenso deployment

This directory contains the deployment templates for the Keylo signing
service. The service is a Documenso fork with a phone-only signing flow.

## Local

```bash
cd deploy/keylo
cp env.local.example env.local
# Replace every CHANGE_ME value.
docker compose up --build
```

- Documenso: <http://localhost:3003>
- Mailpit: <http://localhost:8025>
- PostgreSQL: internal to the Compose network.

Create the first admin account in the Documenso UI. Then create:

1. **API token** — Settings → API Tokens. Copy the token once and set it as
   `DOCUMENSO_API_KEY` on the Reylo API.
2. **Webhook** — Settings → Webhooks.
   - URL: `http://host.docker.internal:4000/api/signatures/webhook`
   - Secret: the value of `DOCUMENSO_WEBHOOK_SECRET` on the Reylo API.
   - Events: envelope completed / recipient signed / document declined.

On the Reylo API:

```dotenv
SIGNATURE_PROVIDER=documenso
DOCUMENSO_URL=http://localhost:3003
DOCUMENSO_API_KEY=<token>
DOCUMENSO_WEBHOOK_SECRET=<secret>
```

## Staging

Use `env.staging.example` as the variable list. Deploy the Docker image or run
the service on your platform of choice (Fly.io, Render, ECS, Kubernetes, …).

Requirements:

- PostgreSQL with backups.
- S3-compatible storage (or database storage for a small staging instance).
- SMTP with a verified sending domain.
- A signing certificate (`.p12`) mounted as a secret.
- HTTPS on `sign-staging.reylo.fr` (a dotted `sign.staging.reylo.fr` is impossible:
  `staging.reylo.fr` is a CNAME at Vercel, RFC 1034 §3.6.2).
- The webhook URL must be reachable from Documenso:
  `https://api.staging.reylo.fr/api/signatures/webhook`.

On the Reylo API:

```dotenv
SIGNATURE_PROVIDER=documenso
DOCUMENSO_URL=https://sign-staging.reylo.fr
DOCUMENSO_API_KEY=<staging token>
DOCUMENSO_WEBHOOK_SECRET=<staging secret>
```

## Production

Use `env.production.example` as the variable list and `fly.production.toml` as the
Fly configuration (app `keylo-documenso`, region `fra`, scale to zero). Apply the
same requirements as staging, plus:

- A production database of its own (not the staging project), managed PostgreSQL
  (point-in-time recovery on a paid plan; on the Free plan the nightly export of the Reylo repository dumps it).
  Migrations run with the direct/session URL.
- S3 versioning and a retention policy for signed PDFs, audit logs and
  certificates, on a bucket and a key pair that staging never sees.
- A dedicated signing certificate (`.p12`), its base64 in
  `NEXT_PRIVATE_SIGNING_LOCAL_FILE_CONTENTS` (Fly secret) and its passphrase in
  `NEXT_PRIVATE_SIGNING_PASSPHRASE`. Keep an offline copy: a lost certificate
  cannot be reissued for envelopes already signed.
- SMTP at Brevo (`smtp-relay.brevo.com`, port 587, `NEXT_PRIVATE_SMTP_SECURE=false`
  because 587 is STARTTLS) with an SMTP key of its own, sending from a domain
  verified there (SPF, DKIM, DMARC): `noreply@reylo.fr`.
- Monitoring on `/api/health` and the webhook delivery queue.
- A documented incident response and key rotation procedure.
- A DNS name for the service: `sign.reylo.fr`, in the OVH zone of `reylo.fr`
  (`CNAME sign → keylo-documenso.fly.dev`), then
  `fly certs add sign.reylo.fr --app keylo-documenso`.

Never push a Git tag on this repository: `.github/workflows/deploy.yml` (upstream) runs
on any tag and publishes the `release` branch.

On the Reylo API:

```dotenv
SIGNATURE_PROVIDER=documenso
DOCUMENSO_URL=https://sign.reylo.fr
DOCUMENSO_API_KEY=<production token>
DOCUMENSO_WEBHOOK_SECRET=<production secret>
```

The production webhook, created in the Documenso UI, points to
`https://api.reylo.fr/api/signatures/webhook` with the same secret.

## Multi-application reuse

The service is already a standalone Documenso instance. To share it between
Keylo applications:

- Use one Documenso team/environment per application or tenant.
- Issue one API token per application and route webhooks to the owning
  application.
- Keep branding neutral, or configure per-tenant branding.
- Do not share the production API token across applications.

The Reylo integration currently uses one API token and stores the Reylo
`agencyId` in the envelope metadata. That is sufficient for Reylo; a shared
service should add an explicit application namespace before onboarding a second
consumer.

## Reylo completion redirect

Reylo sets `meta.redirectUrl` when creating an envelope. After the last
signature, Documenso redirects the signer to the Reylo page
`/signature/signed?envelope=<id>&token=<hmac>`. That page is public, branded
Reylo, and exposes the signed PDF for preview, download and print.

This is an API-level integration: no Documenso source change is required, and
the redirect URL is stored on the envelope's document metadata. If the URL is
missing, Documenso falls back to its own completion page.

## Verification checklist

- `GET /api/health` returns `200`.
- A test envelope can be created through the Reylo API with
  `meta.redirectUrl` pointing to the Reylo web app.
- The signing link opens in a private browser window.
- Signing completes and the Reylo webhook returns `200`.
- The envelope reaches `COMPLETED` and the signed PDF/audit/certificate are
  retrievable.
- The signer lands on the Reylo completion page, not Documenso's generic
  completion screen.
- The signed PDF replaces the original file in Reylo and the old object is
  removed.
- The Reylo signature credit is captured exactly once.

## Production notes

- **First account.** Sign-up is closed (`NEXT_PUBLIC_DISABLE_SIGNUP=true`). Create the first administrator
  by opening sign-up for the time of one deployment (edit `NEXT_PUBLIC_DISABLE_SIGNUP` to `false` in `fly.production.toml`, deploy, then
  back to `true` and deploy again; a Fly secret of the same name is not relied upon, its precedence over `[env]` is untested), or by an `INSERT` reviewed beforehand. Then create the API token and the webhook in the interface.
- **Scale to zero.** The machine stops when idle: the first request after a quiet period waits for a cold start
  (migrations run at start). The Reylo API timeout towards `https://sign.reylo.fr` must exceed it. Test one full
  signature cycle after a long idle period before the go.
- **Storage region.** `NEXT_PRIVATE_UPLOAD_REGION` is the region of the Supabase project. Upload and read one PDF
  before the go.
- **Staging SMTP.** `NEXT_PRIVATE_SMTP_SECURE` is a Fly secret on staging: check that it is `false` on port 587
  (`true` makes the send fail), as the example does.
- **Buckets.** Staging is `reylo-documenso-staging`, production `keylo-documenso-production`: align the production
  name only if the bucket does not exist yet. Staging may keep a different path-style setting if it uses another
  storage.
