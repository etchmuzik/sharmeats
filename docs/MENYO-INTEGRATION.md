# SharmEats ↔ Menyo Pro integration: contract v1 and runbook

This file is identical in both repositories:
`menyo-pro/docs/sharmeats/CONTRACT-v1.md` and `sharmeats/docs/MENYO-INTEGRATION.md`.
Change both or neither. Design background: `menyo-pro/docs/sharmeats/INTEGRATION-PLAN.md`.

## 1. What the integration does

| Capability | Direction | Authority |
|---|---|---|
| Venue consent (link) | Menyo pairing code, claimed by SharmEats; or a Menyo super admin links directly | The venue, on Menyo |
| Menu import and sync | SharmEats pulls from Menyo | Menyo for synced fields |
| Order tickets on Menyo (Order Bell, KDS, push) | SharmEats → Menyo, signed events | SharmEats |
| Kitchen steps from Menyo (accept, reject, preparing, ready) | Menyo → SharmEats, signed, synchronous | SharmEats applies or refuses |
| Pause, resume, disconnect, toggles | Either side | Both stop on either side's word |

Decisions in force: `sharmeats` partner tier on Menyo plus the `sharmeatsIntegration` feature on
every paid tier; owners and super admins can connect; two-way kitchen steps; SharmEats converts
non-EGP Menyo prices with its own `fx_rates` and refuses when the rate is missing or stale; prices
imported as they are (no markup); Menyo wins on synced fields; English is the main language
(`translations.en` when present, else the base text); no customer data reaches Menyo.

## 2. Credentials and signing

| Secret | Lives in | Purpose |
|---|---|---|
| `MENYO_API_KEY` = `mny_live_…` | SharmEats edge secret. Menyo stores only its SHA-256. Created in Menyo admin → SharmEats → API keys | SharmEats → Menyo REST calls |
| `SHARMEATS_WEBHOOK_SECRET` (Menyo env) = `MENYO_WEBHOOK_SECRET` (SharmEats edge secret) | Both, same value | Signs SharmEats → Menyo events |
| `MENYO_SHARMEATS_SIGNING_SECRET` (Menyo env) = `MENYO_INBOUND_SECRET` (SharmEats edge secret) | Both, same value | Signs Menyo → SharmEats kitchen steps |

Secrets must be at least 32 characters; shorter values are treated as unset. Generate with
`openssl rand -base64 48`. Base URLs are pinned in env (`MENYO_BASE_URL`, `SHARMEATS_FUNCTIONS_URL`),
https only, redirects refused.

Signature, both directions:

```
signed string = "<unix seconds>.<raw body>"
signature     = hex(HMAC-SHA256(secret, signed string))
header        = "v1=<signature>"          (a comma-separated list is accepted)
window        = ±300 s
```

Test vectors (both test suites assert these):

| secret | timestamp | body | signature |
|---|---|---|---|
| `whsec_test_vector_0123456789abcdef0123456789abcdef` | `1765000000` | `{"id":"evt_test_1","type":"order.placed"}` | `937c7a6cee8ee5c8758a58e56e8b97835d875a5acc24c551646d515a1f4ff732` |
| same | `1765000300` | *(empty)* | `be4a6f200d252f33439d86c7c5fbb655aa16d4a8b7ca7511175c1cb0ea0c6840` |

Rotating a signing secret: on the receiver, put the new value in the primary variable and move the
old one to `SHARMEATS_WEBHOOK_SECRET_PREVIOUS` (Menyo) or `MENYO_INBOUND_SECRET_PREVIOUS`
(SharmEats); switch the sender to the new value; then delete the previous variable. API keys: create a second key, update SharmEats, revoke the old key once
its "last used" stops moving.

## 3. Pairing

1. Menyo owner/manager: Settings → SharmEats → Generate connection code. Format
   `MENYO-XXXX-XXXX` (Crockford base32, 40 bits), single use, 10 minutes, stored hashed, one live
   code per venue.
2. SharmEats owner/manager: merchant-web → Menu → Connect Menyo, types the code.
3. `menyo-merchant` checks the caller manages the restaurant, then calls
   `POST /links/claim`. Menyo answers with the link; SharmEats records it in `menyo_links`.

Assisted onboarding (super admins): a Menyo super admin links the venue in Menyo admin →
SharmEats → Link venue (the SharmEats restaurant id is shown in SharmEats admin-web →
Integrations) and the link id is copied. A SharmEats admin pastes it in admin-web → Integrations →
Attach; `menyo-merchant` (`action: "attach"`, SharmEats admins only) fetches the link from Menyo
and records it only if Menyo says it was made for that exact restaurant. Neither side can connect
a venue alone.

## 4. Menyo partner API (`https://www.menyo.pro/api/partners/sharmeats/v1`)

`Authorization: Bearer mny_live_…`. Errors: `{ "error": { "code", "message" } }`.

| Method | Path | Scope | Notes |
|---|---|---|---|
| POST | `/links/claim` | `links:claim` | `{ code, merchantId (uuid), merchantName }` → 201 link. Strict rate limit, fails closed. 404 `CODE_INVALID`, 409 `MERCHANT_ALREADY_LINKED` / `PLACE_ALREADY_LINKED`, 403 `PLAN_NOT_ELIGIBLE` |
| GET | `/links/{linkId}` | `links:read` | Current status and toggles |
| DELETE | `/links/{linkId}` | `links:claim` | SharmEats-side disconnect |
| GET | `/links/{linkId}/menu` | `menu:read` | `ETag` / `If-None-Match` → 304. 409 `LINK_NOT_ACTIVE`, 403 `MENU_SHARING_DISABLED`, 413 `MENU_TOO_LARGE` (> 2,000 items) |

Link object: `{ linkId, merchantId, status: "active"|"paused"|"revoked", capabilities: { orders, menu }, place?: { name, currency, logoUrl } }`.

Menu document (`schemaVersion: 1`): `place { name, currency }`, `menus[] { id, name, categories[] }`,
category `{ id, name, order, translations{lang:{name}}, items[] }`, item `{ id, name, description,
priceMinor, imageUrl (https or null), isSoldOut, isVegan, spicyLevel 0-5, order,
translations{lang:{name, description}}, modifiers[] }`, modifier `{ id, name, type
SINGLE_CHOICE|MULTI_CHOICE, required, min, max|null, order, options[] }`, option `{ id, name,
priceMinor (signed), isAvailable, isDefault, order }`. Only published, non-demo menus; the venue
may restrict to chosen menus. Nothing internal (recipes, costs, stock, analytics) is exported.

## 5. Order events (SharmEats → Menyo)

`POST /api/partners/sharmeats/v1/events`, headers `x-sharmeats-event-id`, `x-sharmeats-timestamp`,
`x-sharmeats-signature`. Body ≤ 64 KB.

```json
{
  "id": "uuid (outbox row id, stable across retries)",
  "type": "order.placed | order.status_changed | order.cancelled",
  "occurredAt": "ISO-8601",
  "sequence": 1796565391800320,
  "data": {
    "linkId": "Menyo link id",
    "merchantId": "SharmEats restaurant uuid",
    "order": {
      "id": "uuid", "shortCode": "A7K2", "status": "placed",
      "placedAt": "…", "kitchenReadyBy": null, "etaAt": "…",
      "currency": "EGP", "subtotalMinor": 84000,
      "payment": { "kind": "cash", "collectedBy": "sharmeats" },
      "kitchenNotes": "…",
      "items": [{ "name": "…", "quantity": 2, "unitPriceMinor": 42000, "lineTotalMinor": 94000,
                  "notes": "…", "menyoItemId": "cuid or null",
                  "modifiers": [{ "group": "Size", "option": "Large", "priceMinor": 5000 }] }],
      "rider": { "firstName": "Omar" }
    }
  }
}
```

No customer name, phone, address, email or coordinates exist in the schema. `sequence` is
microseconds of `clock_timestamp()` at enqueue; Menyo ignores events older than the last applied one.

### 5.1 How Menyo applies them

| SharmEats status | Menyo `PosOrder.status` |
|---|---|
| placed | AWAITING_APPROVAL (always, regardless of the venue's approval mode) |
| accepted | PENDING |
| preparing | PREPARING |
| ready | READY |
| picked_up, out_for_delivery | OUT_FOR_DELIVERY |
| delivered | COMPLETED (runs stock depletion once) |
| cancelled, rejected | CANCELED (push to kitchen if it was live) |

A ticket is never opened for an order whose first seen status is already closed. Item ids are
re-checked to belong to the venue before stock is touched. Mirrored orders are `isPaid` (settled by
SharmEats), source `SHARMEATS`, and never receive Menyo WhatsApp, loyalty or CRM side effects.

### 5.2 Kitchen steps from Menyo (Menyo → SharmEats)

`POST <SHARMEATS_FUNCTIONS_URL>/menyo-inbound`, headers `x-menyo-request-id` (uuid),
`x-menyo-timestamp`, `x-menyo-signature`. Body ≤ 16 KB.

```json
{ "type": "order.status", "requestId": "uuid", "linkId": "…", "orderId": "uuid",
  "status": "accepted | rejected | preparing | ready", "note": "optional, ≤ 300" }
{ "type": "link.updated", "requestId": "uuid", "linkId": "…", "merchantId": "uuid",
  "status": "active | paused | revoked", "ordersEnabled": true, "menuSharingEnabled": true }
```

Reply `{ "ok": true, "result": "applied | noop | duplicate" }` or
`{ "ok": false, "error": { "code", "message" } }` with 409 `ILLEGAL_TRANSITION` / `CARD_NOT_PAID` /
`LINK_NOT_ACTIVE`, 404 `LINK_NOT_FOUND` / `ORDER_NOT_FOUND`, 503 `INTEGRATION_DISABLED`.
Menyo moves its own ticket only after `ok: true`. Allowed transitions are exactly the merchant
subset of `advance_order_status`: placed → accepted | rejected, accepted → preparing | rejected,
preparing → ready. Courier steps, recall, items, payment, void and refund are refused on Menyo.

### 5.3 Delivery and retries (SharmEats outbox)

| Menyo answer | SharmEats does |
|---|---|
| 2xx (including `duplicate` and `ignored`) | delivered |
| 401, 408, 425, 429, 5xx, network, timeout | retry: 10 s, 30 s, 2 min, 10 min, 30 min, then hourly; dead after 30 attempts (about 24 h) |
| other 4xx (404, 409, 413, 422) | dead letter, shown in admin-web → Integrations with Retry / Discard |

## 6. Menu sync rules (SharmEats)

- Names and descriptions in English when Menyo has an English translation.
- Prices: whole EGP, `round(minor / 100 × rate)`; rate = 1 for EGP, else the active `fx_rates`
  row (refused if missing or stale). Items outside 1–10,000 EGP and options outside ±2,000 EGP are
  skipped with a note, never clamped.
- Matching: same Menyo id; else an unlinked row (or one linked to a Menyo id no longer present)
  with the same name in the same place, which is adopted; else a new row.
- Menyo wins on name, description, price, availability, sort order and its two flags (vegan,
  spicy). Kept from SharmEats: other flags (halal, allergens, alcohol), the photo when Menyo has
  none, and every row SharmEats created itself.
- Items gone from Menyo become unavailable, never deleted. Modifier groups and options gone from
  Menyo are deleted.
- Same-named categories from several Menyo menus merge into one section; duplicate names inside a
  section get " (2)".
- Apply is one transaction (`apply_menyo_menu_sync`): all of it or none of it.
- Apply is bound to the review: the preview returns a `fingerprint` (SHA-256 of the converted
  menu), and a merchant's apply must send it back. If Menyo's menu or the FX rate changed in
  between, apply is refused with 409 `MENU_CHANGED` and nothing is written; the panel shows the new
  diff. SharmEats admins and auto-sync may apply without one.
- Disconnect always works, even with the kill switch off or Menyo unreachable: the local link is
  revoked and Menyo is told when it can be (`menyoNotified` in the response).

## 7. Deploy runbook

### Menyo Pro

1. Apply `prisma/migrations/20261206000017_sharmeats_integration/migration.sql` to the database,
   then `npx prisma migrate resolve --applied 20261206000017_sharmeats_integration`.
   **Before** deploying the code (the regenerated client selects the new columns).
2. Deploy the code.
3. Env: `SHARMEATS_WEBHOOK_SECRET`, `MENYO_SHARMEATS_SIGNING_SECRET`,
   `SHARMEATS_FUNCTIONS_URL=https://<ref>.supabase.co/functions/v1`.
4. Admin → SharmEats: confirm all three environment rows say "Set", create an API key (scopes
   `links:claim`, `links:read`, `menu:read`, 1-year expiry), copy it once.
5. Assign the `sharmeats` role/plan to partner-tier venues from Admin → Users / Subscriptions.

### SharmEats

1. Apply `supabase/migrations/267_menyo_integration.sql` (dry run in `BEGIN; … ROLLBACK;` first),
   run the Supabase security advisors, then `npm run db:types`.
2. Secrets: `supabase secrets set MENYO_BASE_URL=https://www.menyo.pro MENYO_API_KEY=… MENYO_WEBHOOK_SECRET=… MENYO_INBOUND_SECRET=…`
3. Deploy:
   `supabase functions deploy menyo-inbound --no-verify-jwt`,
   `supabase functions deploy menyo-dispatch --no-verify-jwt`,
   `supabase functions deploy menyo-merchant`.
4. admin-web → Integrations: switch the integration on (it ships off).

### Smoke test (staging)

1. Menyo: generate a code; SharmEats merchant-web: Connect Menyo with it. Both pages show connected.
2. SharmEats: Sync menu from Menyo → review → apply. A second sync shows "already up to date".
3. Place a SharmEats test order. Within seconds Menyo rings "🛵 SharmEats delivery #XXXX" and the
   ticket waits for approval on Alerts.
4. Accept on Menyo → the SharmEats order is `accepted`. Mark preparing, then ready, on the Menyo KDS.
5. Courier picks up and delivers on SharmEats → the Menyo ticket follows to Completed.
6. Pause on Menyo → the next SharmEats order does not appear; resume → it does.

## 8. Code map

| Concern | Menyo Pro | SharmEats |
|---|---|---|
| Signing | `src/server/services/sharmeats/signature.ts` | `supabase/functions/_shared/menyo/signature.ts` |
| Keys, pairing | `src/server/services/sharmeats/credentials.ts`, `links.ts` | `supabase/functions/menyo-merchant/` |
| Menu | `src/server/services/sharmeats/menu-export.ts`, `/links/[linkId]/menu` | `_shared/menyo/menu.ts`, `sync.ts`, `apply_menyo_menu_sync` |
| Orders | `src/server/services/sharmeats/events.ts`, `/events` | `enqueue_menyo_event`, outbox, `menyo-dispatch` |
| Kitchen steps | `order-guard.ts`, `write-back.ts`, `routers/pos.ts` | `menyo-inbound`, `menyo_advance_order_status` |
| UI | Settings → SharmEats, Admin → SharmEats, KDS / Alerts badges | merchant-web Menu → Menyo panel, admin-web → Integrations |
| Contract tests | `__tests__/contract.test.ts` (SharmEats SQL payloads) | `_shared/menyo/contract.test.ts` (Menyo export) |
