# S3 media: catalog photos

Menu, logo and cover photos live in one private S3 bucket, filed the way the catalog is
organised, and are served through CloudFront. Uploads go through the `media-upload` edge
function, so AWS keys never reach an app or a browser.

## Storage inventory (read from production 2026-12-06)

| Where | Holds | State |
|---|---|---|
| Supabase Storage `avatars` (public) | driver photos, merchant logos (mig 167) | 0 objects; no size or type limit until mig 268 |
| Supabase Storage `kyc` (private, 5 MB, JPEG/PNG/WebP) | driver and restaurant documents | 0 objects |
| Supabase Storage `delivery-proof` (private, 5 MB) | drop-off photos | 0 objects |
| `menu_items.image` | 1,058 items | every one empty |
| `restaurants.cover_image` | 45 restaurants | 44 hotlinked Unsplash stock photos, 1 not a URL |
| `restaurants.logo` / `logo_url` | 45 restaurants | 1 hotlinked Google image thumbnail, the rest empty |
| AWS | | no bucket yet; the AWS CLI key on the dev Mac is rejected (`InvalidAccessKeyId`) |

KYC documents and delivery proofs stay in Supabase Storage: they are private, and their
per-user RLS paths are part of their security model. Only public catalog media moves to S3.

## Bucket layout

```
sharmeats-media-prod/
├── places/
│   └── sanafir-seafood-restaurant/                 restaurants.slug
│       ├── brand/
│       │   ├── logo/logo-k7x2q9ab3d.webp            -> restaurants.logo_url
│       │   └── cover/cover-p0q9r8s7t6.jpg           -> restaurants.cover_image
│       └── menu/
│           ├── starters-mezze/                      menu section name
│           │   └── images/calamari-fritti-290b5cd0-k7x2q9ab3d.webp   -> menu_items.image
│           └── main/
│               └── images/grilled-sea-bass-3f9a1c2e-a1b2c3d4e5.jpg
└── uploads/                                        staging; S3 deletes it after a day
    └── <kind>/<target id>/<upload id>.<ext>
```

- Folder and file names are lowercase ASCII slugs. Arabic-only names fall back to
  `section-<id8>` and `item`, so no segment is ever empty.
- Each item photo carries the item's short id (two "Grilled Fish" items never collide)
  and a fresh upload id. A replaced photo is a new URL, so a year-long cache is safe.
- Renaming a section or item does not move old files. New uploads use the new name.
- `places/` is the root, rather than the restaurant name itself, so other media (hotels,
  say) can sit beside it later with their own permissions.

## How an upload works

1. The app or dashboard calls `media-upload` with `presign`: target, type and size. The
   function checks permission and returns a 5-minute PUT URL into `uploads/`.
2. The client PUTs the file to that URL with the Content-Type it was given.
3. The client calls `confirm` with the upload id. The function checks permission again,
   reads the first bytes to prove the file really is a JPEG, PNG or WebP, checks the size,
   copies it to its final key with immutable caching, deletes the staging copy, and writes
   the URL to the row.

**Who can upload:** admins, for any target. Restaurant owners and managers
(`is_merchant_manager`) for their own item photos and logo. Covers are admin-only, matching
who can write `restaurants.cover_image` today. Staff below manager cannot upload.

### API

```http
POST /functions/v1/media-upload
Authorization: Bearer <the user's session JWT>

{ "action": "presign", "target": { "kind": "menu_item_image", "id": "<menu_items.id>" },
  "contentType": "image/webp", "bytes": 183422 }
-> 200 { "uploadId": "k7x2q9ab3d",
         "upload": { "url": "https://...", "method": "PUT", "headers": { "Content-Type": "image/webp" } },
         "expiresAt": "...", "maxBytes": 5242880 }

{ "action": "confirm", "target": { "kind": "menu_item_image", "id": "<menu_items.id>" },
  "contentType": "image/webp", "uploadId": "k7x2q9ab3d" }
-> 200 { "url": "https://<cloudfront>/places/.../images/....webp", "key": "places/..." }
```

Target kinds: `menu_item_image` (id = `menu_items.id`), `place_logo` and `place_cover`
(id = `restaurants.id`). Types: `image/jpeg`, `image/png`, `image/webp`, 5 MB by default.

Errors: 400 `bad_request`, 401 `unauthenticated`, 403 `forbidden`, 404 `target_not_found`,
409 `upload_not_found` (expired; start again), 413 `too_large`, 415 `unsupported_type`,
502 `storage_error` / `database_error`, 503 `not_configured`.

### Client sketch (merchant-web)

```ts
async function uploadPhoto(supabase: SupabaseClient, target: { kind: string; id: string }, file: Blob) {
  const contentType = file.type; // JPEG, PNG or WebP only: convert HEIC first
  const presign = await supabase.functions.invoke('media-upload', {
    body: { action: 'presign', target, contentType, bytes: file.size },
  });
  if (presign.error) throw presign.error;
  const put = await fetch(presign.data.upload.url, { method: 'PUT', headers: presign.data.upload.headers, body: file });
  if (!put.ok) throw new Error(`Upload failed (${put.status})`);
  const confirm = await supabase.functions.invoke('media-upload', {
    body: { action: 'confirm', target, contentType, uploadId: presign.data.uploadId },
  });
  if (confirm.error) throw confirm.error;
  return confirm.data.url as string; // already saved on the row
}
```

Resize on the device before uploading (about 1600 px on the long edge), because menus load
over mobile data. iPhones produce HEIC, which browsers and Android cannot show, so convert it
to JPEG first. In the Expo apps that means an image library such as expo-image-manipulator,
which the repo does not depend on yet.

## One-time setup

1. **AWS account and region.** `eu-central-1` (Frankfurt) is a sensible default.
   CloudFront serves the photos from its edge, so the region mostly affects upload time.
2. **Bucket and upload user.** Run `AWS_PROFILE=<admin profile> scripts/s3/bootstrap-media-bucket.sh sharmeats-media-prod eu-central-1`.
   It makes the bucket private (Block Public Access, bucket-owner-enforced, SSE-S3), allows
   browser PUTs from the two dashboards (`scripts/s3/cors.json`), expires `uploads/` after
   a day (`scripts/s3/lifecycle.json`), and creates the IAM user `sharmeats-media-upload`
   with `scripts/s3/iam-media-upload-policy.json`. That policy can stage uploads and publish
   to `places/`, nothing else.
3. **CloudFront.** Create a distribution with the bucket as origin (the REST endpoint, not
   the website endpoint) and **Origin access control** (sign requests). Redirect HTTP to
   HTTPS, use the cache policy *CachingOptimized* and the response-headers policy
   *SecurityHeadersPolicy* (adds `X-Content-Type-Options: nosniff`). Then put
   `scripts/s3/cloudfront-bucket-policy.json` on the bucket with your account id and
   distribution id. It exposes `places/` only; `uploads/` stays private. A custom domain
   such as `media.sharmeats.online` is optional and needs an ACM certificate in `us-east-1`.
4. **Keys.** Create an access key for `sharmeats-media-upload`. Copy
   `supabase/functions/.env.example` to `supabase/functions/.env` (gitignored) and fill in
   the key, bucket, region and CloudFront URL.
5. **Deploy.** Run `supabase secrets set --env-file supabase/functions/.env`, then
   `supabase functions deploy media-upload`.

## Verify

- Before step 5 the function answers 503 `not_configured` and logs `missing settings ...`.
  It logs setting names, never values.
- As an owner or manager in merchant-web, upload an item photo. The object appears under
  `places/<slug>/menu/<section>/images/`, `menu_items.image` changes, the CloudFront URL
  loads, and the staging object is gone.
- As staff below manager: 403. A PNG renamed to `.webp`: 415.
- Try it on a non-pilot restaurant first. The row update uses the service role, which the
  `menu_items` and `restaurants` guard triggers exempt (they pass contexts with no user JWT);
  confirm that once in production.
- If browsers fail the preflight with a 401 from the functions gateway, redeploy with
  `--no-verify-jwt`. The function verifies every call through PostgREST anyway.

## Rollback

- Stop new uploads: `supabase secrets unset S3_MEDIA_ACCESS_KEY_ID` (callers get 503), or
  delete the function. Existing URLs keep working, because the bucket and CloudFront are untouched.
- A bad photo: upload a replacement (new URL), or clear the field in the dashboard.
- Never make the bucket public, and never put the upload key in an app or in the repo.

## Existing images

Replace them rather than migrating them. The 44 covers are stock photos, not the
restaurants' own. The one logo is a hotlinked Google thumbnail. No menu item has a photo.
Collect real photos per restaurant and upload them through the flow above.
