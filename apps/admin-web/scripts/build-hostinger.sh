#!/usr/bin/env bash
#
# Build the Sharm Eats admin dashboard as a STATIC SPA for Hostinger shared
# hosting (Apache, no Node). Output → ./out (upload to the vhost's public_html).
#
# Requires NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY at build
# time (read from .env.local / .env). The anon key is safe in the client
# (RLS-gated). Usage:  ./scripts/build-hostinger.sh

set -euo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "→ Writing version manifest…"
node ../../scripts/write-version-manifest.mjs --surface admin-web
node ../../scripts/menu-read/copy-assets.mjs

# A public browser ingestion key is scoped to this production dashboard. Local
# fixtures use a different origin; an explicit empty DSN also disables reporting.
export NEXT_PUBLIC_SENTRY_DSN="${NEXT_PUBLIC_SENTRY_DSN-https://01716dc5d521f2ae7ba1f1ac3a85973c@o4509518072512512.ingest.de.sentry.io/4512522277224528}"
export NEXT_PUBLIC_SENTRY_RELEASE="sharmeats-admin-web@$(node -p "require('./public/version.json').commit")"
export SENTRY_ORG="${SENTRY_ORG:-beyond-mngmt}"
export SENTRY_PROJECT="${SENTRY_PROJECT:-sharmeats-admin-web}"

echo "→ Building static SPA (STATIC_EXPORT=1)…"
STATIC_EXPORT=1 npx next build

echo "→ Uploading private source maps when configured, then removing them from out/ …"
npm run sentry:sourcemaps

echo "→ Copying .htaccess into out/ …"
cp public/.htaccess out/.htaccess 2>/dev/null || echo "  (no public/.htaccess — skipping)"

echo "✓ Static dashboard built → ./out"
