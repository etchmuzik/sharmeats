# sharmeats — landing page

Next.js 15 App Router landing page with 5-language waitlist (EN / AR / RU / IT / DE).

## Development

```bash
pnpm install        # or npm install
cp .env.example .env.local
# fill NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
pnpm dev            # http://localhost:3000
```

## Stack

- Next.js 15 (App Router, RSC for layout, client component for the page to handle locale switching)
- React 19 RC
- Tailwind CSS 3
- Zod for input validation
- Supabase JS client (server-side only, in `/api/waitlist/route.ts`)

## Files

```
src/
├── app/
│   ├── layout.tsx
│   ├── page.tsx                 client component, owns locale state
│   ├── globals.css
│   └── api/waitlist/route.ts    POST → Supabase insert
├── components/
│   ├── LocaleSwitcher.tsx
│   └── WaitlistForm.tsx
└── i18n/
    └── dictionaries.ts          5-language translations + RTL set
```

## Waitlist storage

Requires a `waitlist` table in Supabase. SQL is in `../supabase/migrations/001_waitlist.sql`.

API route uses the **service role key** (server-only) so the table can stay locked down to authenticated reads only — anon inserts go through the API route, which validates with Zod first.

## Deploy

**Production is Hostinger shared hosting, serving a static export.** Confirmed
2026-07-30 from the response headers of `sharmeats.online` (`platform: hostinger`,
`server: hcdn`), as well as `merchant.` and `admin.` (LiteSpeed/Hostinger).
There is no Vercel deployment and no Node server in production.

### Shared delivery tracking

The customer app sends recipients to `/track?t=…`. The static export needs
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` at build time.
Use the production project's publishable key or its public anon key. Never use
a service key. Local development keeps the settings from `.env.local`.

The Hostinger build defaults to the production URL. When the public key is
unset it reads the existing merchant signup site's public configuration at
build time and accepts only the known SHA-256 fingerprint. If the merchant
site changes or the key rotates, supply the new public key in the build
environment before deploying. There is no merchant request on the tracking
page. `node scripts/check-tracking.mjs` checks the files referenced by the
exported page before upload.

### Publishing

**Merging to `main` deploys automatically** once the `HOSTINGER_FTP_*` secrets
are set — see `.github/workflows/deploy-landing.yml`, which builds, re-asserts
the zone check, and uploads `out/` over FTPS. Until those secrets exist, the
workflow builds and skips the upload with a notice.

Manual fallback (also the path for a machine without repo secrets):

```bash
./scripts/build-hostinger.sh    # produces ./out
```

Then **upload the contents of `out/`** to `~/domains/sharmeats.online/public_html/`
via hPanel File Manager or FTP.

> The script builds and stops — it does **not** upload. That manual step is why
> production once drifted ~8 weeks behind `main` without anyone noticing: the
> build kept succeeding, so nothing ever looked broken. The workflow above
> exists to close exactly that gap; if you change this file, keep that warning.

Two things the script handles that a plain `next build` does not: it sets
`STATIC_EXPORT=1` (which switches on `output: 'export'` + `trailingSlash`), and it
quarantines the internal-only `/screenshots` and `/brand` **routes** out of
`src/app` for the duration of the build, restoring them afterwards even on
failure. `/screenshots` reads `searchParams`, which `output: export` cannot
build. Note that `public/screenshots/` and `public/brand/` are *assets* with the
same names and are still copied into `out/` — that is correct and expected.

`out/.htaccess` ships from `public/.htaccess` and supplies the AASA
`Content-Type` header that a static export cannot set through `headers()`.

### Android downloads

`src/data/android-release.json` controls the links and instructions at
`/order/#android` and its four translated routes. With `"release": null`,
the public site retains the menu directory and the iPhone link. A partial
manifest fails the build.

Before enabling downloads, verify the release APK's production settings,
signing certificate, clean installation, launch and update path. Upload that
file separately to `/app/sharm-eats-<version>-<build>.apk` on
`https://sharmeats.online` and compare its public bytes with the original.
Keep APKs and signing material out of Git. Use a new filename for each build.

Set `release` to the verified `version`, numeric `build`, minimum OS version
`minAndroid` (a string), `packageId`, numeric `bytes`, and lowercase hex
`sha256` (file) and `signerSha256` (certificate). Build with
`bash scripts/build-hostinger.sh` to check links in the exported HTML. After
deploying, run `node scripts/check-downloads.mjs --live` to check all five
languages, then stream and hash the published APK without following redirects.

### Android driver app

`src/data/driver-android-release.json` controls the Android step at `/drive/`,
in the same shape. With `"release": null` the page falls back to WhatsApp help.

1. Upload the APK to `/app/sharm-eats-driver-<version>-<build>.apk`. Never link
   an Expo address: those expire. Use a new filename for each build.
2. Fill in the manifest and open a pull request. The `driver-download` workflow
   runs `scripts/verify-driver-apk.mjs` on the hosted copy: hash, package,
   version, signer, release build, live service, no privileged key.
3. The deploy repeats that check before it uploads the page, and afterwards
   downloads both apps from the live site and compares their hashes.

The driver APK gets no over-the-air updates. A new one installs over it only
with the same signing certificate (`5b7dc7c2…`). Google Play signs its copy with
another one (`26c91711…`), so this install cannot update from Play. Plan that
move before telling riders to switch.

## What's NOT here yet

- No 360dialog WhatsApp confirm-message integration (Phase 0 day 4 — see `../docs/whatsapp-business-setup.md`).
- No analytics (add Plausible or PostHog once domain is locked).
- No favicon / OG image (add when brand visual identity is decided).
- No real domain (currently runs at localhost).
