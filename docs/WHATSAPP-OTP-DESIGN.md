# WhatsApp sign-in codes for non-Egyptian numbers (design)

**Status:** proposal, not built. Written 2026-12-06 on `claude/sms-misr-hook`.
**Builds on:** `supabase/functions/send-sms-hook` (SMS Misr, PR #165). That hook
has **not been deployed or run live yet**, so this design rests on untested ground.
Each claim below is marked **[docs]** (read from vendor docs on 2026-12-06),
**[code]** (read from this repo) or **[verify]** (must be checked before building).

## Problem

Phone sign-in codes go only to Egyptian mobiles (010/011/012/015). SMS Misr is a
local gateway, and the Egypt-only rule is also our SMS-pumping defence **[code]**.
Most Sharm customers are tourists with UK, German, Italian, Russian, Polish and
other numbers. They can still order as guests, but they can't verify a phone or
sign back in on a new device.

Nearly all of them have WhatsApp. Sending their code as a WhatsApp authentication
template through **Kapso** fixes that without a foreign SMS provider.

## Open questions that could change the design

Answer these first.

1. **Which payload field holds the destination number? [verify]** The handler
   reads `sms.phone`, then `user.new_phone`, then `user.phone` **[code]**.
   Supabase's documented schema has only `sms.otp` and `user.phone` **[docs]**.
   When a guest adds a phone (`updateUser({ phone })`, the main path), the new
   number is the one that matters, and routing by country depends on it. Before
   building, enable the hook on staging, trigger **both** flows (guest
   `phone_change` and plain `signInWithOtp`) and record which fields are present.
   Record field names only, never the values.
2. **Can we get a production WhatsApp sender on Kapso? [verify]**
   - Kapso's sandbox **does not send templates** **[docs]**, so a real number is
     needed even for testing.
   - Kapso's authentication-template page lists a verified Meta business and a
     messaging limit of 2,000+ as prerequisites **[docs]**. Confirm with Kapso
     whether that applies to *creating* the template or only to some variants.
   - `docs/whatsapp-business-setup.md` picked 360dialog. If we go with Kapso,
     this doc supersedes that decision for OTP; mark the old doc accordingly.

## Design

### One hook, routed by country

Supabase allows a single Send SMS hook, so we extend `send-sms-hook` rather than
adding a function. The hook URL, the signature check and the
`SEND_SMS_HOOK_SECRET` all stay the same.

| Destination | Channel | Provider |
|---|---|---|
| Egyptian mobile (`201[0125]` + 8 digits) | SMS | SMS Misr (unchanged) |
| Any other valid E.164 number in the allowed countries | WhatsApp | Kapso |
| Anything else | refused | — |

This is **routing, not fallback**. Supabase gives the whole hook call a 5-second
budget, retries included **[docs]**. That leaves no room to try one provider and
then the other. A customer whose WhatsApp send fails taps *Resend*.

**No client channel choice.** `signInWithOtp({ options: { channel: 'whatsapp' } })`
works with Twilio only, and nothing says whether it is honoured with a hook
enabled **[docs]**. `updateUser({ phone })`, which guests use, has no channel
option at all **[code]**. The hook decides from the number.

### Kapso request

```
POST https://api.kapso.ai/meta/whatsapp/v24.0/{KAPSO_PHONE_NUMBER_ID}/messages
X-API-Key: {KAPSO_API_KEY}
Content-Type: application/json

{
  "messaging_product": "whatsapp",
  "to": "<digits only, no +>",
  "type": "template",
  "template": {
    "name": "{KAPSO_OTP_TEMPLATE}",
    "language": { "code": "<see Language>" },
    "components": [
      { "type": "body",   "parameters": [{ "type": "text", "text": "<otp>" }] },
      { "type": "button", "sub_type": "otp", "index": "0",
        "parameters": [{ "type": "text", "text": "<otp>" }] }
    ]
  }
}
```

Shape from Kapso's authentication-template docs **[docs]**. The code goes in both
the body and the copy-code button, and authentication templates accept no other
parameters.

Success is HTTP 200 with `messages[0].id` (a `wamid…`) and a `message_status` of
`accepted` or `held_for_quality_assessment` **[docs]**. Either one counts as sent.

Same safety rules as the SMS Misr path:
- `redirect: "error"`, because the request carries the API key;
- never log the number, the code or the key (logging the `wamid` is fine);
- timeout **≤ 3.5 s**, leaving headroom inside Supabase's 5 s budget.

### Fix the timeout that's already there

`PROVIDER_TIMEOUT_MS = 10_000` in `handler.ts` **[code]** is twice Supabase's
5-second hook budget **[docs]**. A slow SMS Misr reply makes Auth give up while
the text might still arrive. Lower it to 3.5 s in the same change, or earlier.

### Language

The payload has no locale field, but it includes `user.user_metadata` **[docs]**.
Guest accounts are created with `user_metadata.locale` set to the app language
(`en`, `ar`, `ru`, `it` or `de`) **[code]**: see `auth.ts`, `signInAnonymously`.
A user created by `signInWithOtp` has no locale.

- Approve the template in each language we support (one name, several languages).
- Map `en → en`, `ar → ar`, `ru → ru`, `it → it`, `de → de`. Fall back to
  `KAPSO_OTP_DEFAULT_LANGUAGE` (`en`) when the locale is missing or has no
  approved translation.
- If Meta approval is slow, launch with English only and add the others later.

### Expiry

Set the template's `code_expiration_minutes` (1–90) **[docs]** to match the
project's actual OTP expiry. Supabase's docs contradict themselves (60 seconds in
one place, 1 hour in another), so read the value in the dashboard
(Authentication → Providers → Phone) **[verify]**. A template that promises
10 minutes for a code that dies sooner causes "invalid code" complaints.

### Abuse and cost

Restricting codes to Egypt was the pumping defence. Opening up to other countries
needs these replacements:

- **Country allowlist.** Add a `WHATSAPP_OTP_COUNTRIES` secret with comma-separated
  calling codes (e.g. `44,49,39,7,48,380,33,31,34,1`). Numbers outside it are
  refused. Start with the markets Sharm actually sees, and widen it when ops ask.
- **Auth rate limit.** Authentication → Rate Limits → SMS per hour already caps
  total sends. It applies to WhatsApp too, because every send goes through the
  same hook.
- **Captcha** on sign-in (Authentication → Bot and Abuse Protection) if bombing
  appears.
- **Cost.** Meta charges per authentication message at a rate that depends on the
  country. Fetch current rates before launch and set a Kapso billing alert. No
  prices are quoted here because none were checked.

### What the customer sees

Supabase turns a hook `400` or `403` into a `500` **[docs]**. The current
"Egyptian mobile numbers only" text may never reach the screen **[verify]**:
the app shows its own copy via `customerErrorKey` **[code]**. Either way:

| Case | Hook returns | Customer sees |
|---|---|---|
| Sent (SMS or WhatsApp) | 200 `{}` | OTP screen |
| Country not allowed | 400 + message | generic "couldn't send" copy, *Resend* |
| Kapso 429 / 423 (rate limit, project under review) | 503 + `retry-after` | Supabase retries, then generic error |
| Kapso 402 (billing), 401/404 (bad key or number id), Meta 4xx | 502, logs provider code | generic error; ops alerted from logs |
| Kapso 409 `outbound_in_flight` | 503 + `retry-after` | retried |
| Timeout / network | 502 | generic error |

The Kapso error shapes (402/409/423) came from a summary of a truncated docs page
**[verify]**. Confirm them against a real response before writing the parser.
Parse defensively: read `error.code`, falling back to the HTTP status.

**Asynchronous failure.** Kapso's `accepted` does not mean delivered. A number
with no WhatsApp account fails later through the `whatsapp.message.failed`
webhook **[docs]**, after the hook has already returned 200. The customer waits
on the OTP screen and nothing arrives.

- **v1:** change the OTP screen copy to "We sent a code by SMS or WhatsApp to …".
  Add a hint after the resend countdown: "No code? Make sure WhatsApp is installed
  for this number, or continue as a guest." No webhook.
- **v2 (if support load shows it's needed):** a `kapso-webhook` function that
  verifies `X-Webhook-Signature` (HMAC-SHA256 of the raw body, hex) **[docs]**,
  dedupes on `X-Idempotency-Key`, and counts `failed` events for an ops alert.
  Kapso documents no timestamp or replay window, so idempotency is the only
  replay guard.

### Client changes (customer app)

- `app/signin.tsx` prefills `+20 100 ` **[code]**. Tourists have to delete it.
  Prefill just `+`, or add a country picker that defaults by device locale.
- `normalizePhone` in `src/data/supabase/auth.ts` only strips spaces **[code]**.
  Make it produce strict E.164 (strip `-()`, turn a leading `00` into `+`), so the
  hook's country check sees the same number Supabase stores.
- In all five locales: `otp.subtitle` and the resend hint should say "SMS or
  WhatsApp". The `sendOtp` error hints mention SMS providers; make them neutral.
- These are JS-only changes, so they can ship OTA (`eas update`). The hook change
  has no native component.

### Secrets (function secrets, never the repo or a chat)

| Secret | Value |
|---|---|
| `KAPSO_API_KEY` | a **new**, project-scoped key made for this function. Don't reuse the key pasted into chat earlier; revoke that one. |
| `KAPSO_PHONE_NUMBER_ID` | the production WhatsApp number's id in Kapso |
| `KAPSO_OTP_TEMPLATE` | approved authentication template name, e.g. `sharmeats_login_code` |
| `KAPSO_OTP_DEFAULT_LANGUAGE` | `en` |
| `WHATSAPP_OTP_COUNTRIES` | comma-separated calling codes |

If the Kapso secrets are missing, the hook keeps serving Egyptian numbers. It
refuses only the WhatsApp route and logs `missing settings KAPSO_…`. SMS Misr
settings stay required for the Egyptian route, as today.

## Code layout

Keep the function name, so the hook URL doesn't change:

```
supabase/functions/send-sms-hook/
  index.ts          unchanged wiring
  handler.ts        verify signature → pick route → call sender → map result
  route.ts          toEgyptianMobile (moved), toE164, allowedCountry, pickRoute
  smsMisr.ts        current SMS Misr call, extracted; timeout 3.5 s
  kapso.ts          WhatsApp template call + error mapping
  *.test.ts         per module
```

Senders take the same injected `fetch`, `getEnv` and `log` as today, so the tests
stay pure.

## Test plan

Deno unit tests (`deno test --permit-no-files supabase/functions/`):

- **Routing:** Egyptian formats (`010…`, `+2010…`, `002010…`) → SMS Misr. UK, DE
  and RU numbers in the allowlist → Kapso. A number outside the allowlist → 400.
  Malformed input → 400. The destination is the new number during `phone_change`.
- **Kapso request:** URL contains the phone number id; `X-API-Key` header; the
  code sits in the body and the button; `to` has no `+`; `redirect: "error"`;
  timeout ≤ 3.5 s.
- **Language:** a locale in metadata picks it; missing or unknown → default.
- **Results:** 200 `accepted` and `held_for_quality_assessment` → 200 `{}`.
  429/423/409 → 503 + `retry-after`. 402/401/404/other → 502. Timeout → 502.
  Unparseable body → 502.
- **Logging:** no log line contains the number, the code or the key (assert on
  every captured line, as the SMS Misr tests do).
- **Partial config:** Kapso secrets missing → Egyptian numbers still send and
  foreign numbers get refused.
- **Signature:** the existing tests still pass unchanged.

Customer app: unit test the new `normalizePhone`. Update the vitest snapshots and
i18n key tests for the new copy.

Live (after the owner prerequisites): a staging sign-in with a non-Egyptian
WhatsApp number, for both the guest `phone_change` flow and plain sign-in. Then
check that `phone_confirmed_at` is set.

## Runbook changes (OPS-RUNBOOK §10)

- Setup: Kapso number, template approval per language, secrets, allowlist.
- Add troubleshooting rows: `missing settings KAPSO_…`, `Kapso refused (code N)`,
  `Kapso unreachable`, and "country not allowed" (by design, widen
  `WHATSAPP_OTP_COUNTRIES`).
- Rollback: unset `KAPSO_API_KEY`. Foreign numbers are then refused again and
  Egyptian SMS is unaffected.

## Owner prerequisites (blockers, in order)

1. SMS Misr path live first (account, `SharmEats` sender, secrets, hook enabled).
   That also answers open question 1.
2. Kapso: production WhatsApp number connected to a verified Meta business.
3. Authentication template (copy-code button) submitted in English, plus the
   other four languages if possible, and approved.
4. A new scoped Kapso API key stored as a function secret. The pasted key revoked.
5. Current Meta authentication rates checked for the allowlist countries, and a
   billing alert set.
