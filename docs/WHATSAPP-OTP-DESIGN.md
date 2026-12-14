# WhatsApp sign-in codes through Kapso (design)

**Status:** built on `claude/kapso-whatsapp-otp`, not deployed. Written 2026-12-06.
**Decision (2026-12-06):** WhatsApp through Kapso is the only channel for phone
sign-in codes, for every number. **SMS Misr is dropped.** It was a blocker (sender
registration) and a second provider to run. The earlier draft of this doc routed
only non-Egyptian numbers to WhatsApp; that split is gone.
**Replaces:** the SMS Misr version of `supabase/functions/send-sms-hook` (PR #165),
which was never deployed. Nothing here has run live yet.
Each claim below is marked **[docs]** (read from vendor docs on 2026-12-06),
**[code]** (read from this repo) or **[verify]** (must be checked before building).

## Problem

The SMS Misr hook sent codes only to Egyptian mobiles (010/011/012/015). SMS Misr is a
local gateway, and the Egypt-only rule was also the SMS-pumping defence **[code]**.
Most Sharm customers are tourists with UK, German, Italian, Russian, Polish and
other numbers. They can still order as guests, but they can't verify a phone or
sign back in on a new device.

Nearly all of them, and nearly all Egyptians, have WhatsApp. Sending every code as
a WhatsApp authentication template through **Kapso** fixes that with one provider.
The trade-off, accepted: someone without WhatsApp can't verify a phone. They can
still order as a guest.

## Open questions

1. **Which payload field holds the destination number? Answered from source.**
   Supabase's docs list only `sms.otp`, but Supabase Auth's code
   (`internal/hooks/v0hooks/v0hooks.go`, `internal/api/phone.go`, read
   2026-12-06) builds the hook input as `sms: { otp, phone }`, where `phone` is the
   number the code is going to: the **new** number during `phone_change`, without
   the `+`. Phone MFA sets it too (`internal/api/mfa.go`). The hook uses **only**
   `sms.phone` and fails closed without it: during a phone change `user.phone`
   is the old number, so falling back to it could send the code to someone else.
   **Before enabling live sends**, confirm the field on hosted staging (runbook
   §10 step 4): both flows deliver and the log never says `payload has no sms.phone`.
   The same code shows the client's `channel` option never reaches the hook.
2. **Production WhatsApp sender on Kapso. Open, and blocking.** Checked
   2026-12-06 with Kapso's tools: the project has only Kapso's shared **sandbox**
   number and **no templates**. Kapso's sandbox can't send templates **[docs]**,
   so nothing can be tested until a production number exists.
   - Kapso's authentication-template page lists a verified Meta business and a
     messaging limit of 2,000+ as prerequisites **[docs]**. Confirm with Kapso
     whether that applies to *creating* the template or only to some variants.
   - `docs/whatsapp-business-setup.md` picked 360dialog. For sign-in codes, this
     doc supersedes that choice.

## Design

### One hook, one channel

Supabase allows a single Send SMS hook. `send-sms-hook` keeps its name, URL,
signature check and `SEND_SMS_HOOK_SECRET`; only the sender changes.

| Destination | Result |
|---|---|
| Valid number whose calling code is in the allowlist (Egypt included) | WhatsApp template via Kapso |
| Valid number outside the allowlist | refused (400) |
| Malformed number | refused (400) |

There is no fallback channel. Supabase gives the whole hook call a 5-second
budget, retries included **[docs]**, so a failed send ends with the customer
tapping *Resend* or ordering as a guest.

**No client channel choice.** `signInWithOtp({ options: { channel: 'whatsapp' } })`
works with Twilio only **[docs]**, and Supabase Auth doesn't pass it to the hook. `updateUser({ phone })`, which guests use, has no channel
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
      { "type": "button", "sub_type": "url", "index": "0",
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

Same safety rules as the old SMS Misr call:
- `redirect: "error"`, because the request carries the API key;
- never log the number, the code or the key (logging the `wamid` is fine);
- timeout **≤ 3.5 s**, leaving headroom inside Supabase's 5 s budget.

### Timeout

The SMS Misr version waited up to 10 s for the provider, twice Supabase's 5-second
hook budget **[docs]**. The Kapso call uses `PROVIDER_TIMEOUT_MS = 3_500`.

### Language

The payload has no locale field, but it includes `user.user_metadata` **[docs]**.
Guest accounts are created with `user_metadata.locale` set to the app language
(`en`, `ar`, `ru`, `it` or `de`) **[code]**: see `auth.ts`, `signInAnonymously`.
A user created by `signInWithOtp` has no locale.

- Approve the template in each language we support (one name, several languages).
- `KAPSO_OTP_LANGUAGES` lists the approved languages, fallback first (default
  `en`). The guest's locale picks the matching entry (`de` matches `de` or
  `de_DE`); a missing locale, or one without an approved translation, gets the
  first entry.
- If Meta approval is slow, launch with English only and add the others later.

### Expiry

Set the template's `code_expiration_minutes` (1–90) **[docs]** to match the
project's actual OTP expiry. Supabase's docs contradict themselves (60 seconds in
one place, 1 hour in another), so read the value in the dashboard
(Authentication → Providers → Phone) **[verify]**. A template that promises
10 minutes for a code that dies sooner causes "invalid code" complaints.

### Abuse and cost

Restricting codes to Egypt was the SMS-pumping defence. With every country's
WhatsApp open, these replace it:

- **Country allowlist.** A built-in default (Egypt, the main tourist markets, the
  Gulf; see `phone.ts`), overridable with a `WHATSAPP_OTP_COUNTRIES` secret of
  comma-separated calling codes. Numbers outside it are refused; a malformed
  value fails closed rather than widening the list.
- **Auth rate limit.** Authentication → Rate Limits → SMS per hour already caps
  total sends. It applies to WhatsApp too, because every send goes through the
  same hook.
- **Captcha** on sign-in (Authentication → Bot and Abuse Protection) if bombing
  appears.
- **Cost.** Meta charges per authentication message at a rate that depends on the
  country. Fetch current rates before launch and set a Kapso billing alert. No
  prices are quoted here because none were checked.

### No automatic retries

Supabase Auth retries a hook answer of 429 or 503 only when it carries
`retry-after`, up to three times inside the same 5-second budget **[docs]**. The
hook never asks for that. A Kapso 409/423/429 becomes a 502 instead, for two
reasons:
- the Kapso docs read on 2026-12-06 describe no idempotency key for message sends
  (only `X-Idempotency-Key` on *webhooks* Kapso sends us), so a retry after an
  ambiguous failure could deliver the code twice;
- after a provider wait of up to 3.5 s, a retry can't finish inside the budget.

The customer taps *Resend*, which starts a fresh hook call with a fresh budget.

### What the customer sees

Supabase Auth reads a hook's body only when the hook answers HTTP 200 or 202
**[code: supabase/auth#2380, Auth 2.187+]**. Any other status reaches the app as a
bare 500, and a `400` arrives as "Invalid payload sent to hook" with the hook's
own sentence thrown away (that is what happened on 2026-12-14). So every refusal
after the signature check answers **HTTP 200** with
`{ "error": { "http_code": …, "message": … } }`; Auth then gives the app that
`http_code` and message. The app matches the country sentence and shows its own
copy via `customerErrorKey` **[code]**. Only an unsigned or bad call (401) and a
missing hook secret (500) keep a real HTTP status, since those are not answers
for Auth to pass on.

| Case | Hook returns (`http_code` in a 200 body) | Customer sees |
|---|---|---|
| Sent | 200 `{}` | OTP screen |
| Country not allowed | 400 + message | "Phone sign-in isn't available for numbers from this country yet. You can still order as a guest." |
| Kapso 429 / 423 / 409 (rate limit, project under review, send in flight) | 502, no `retry-after` | generic error; *Resend* |
| No `sms.phone` in the payload | 500, nothing sent | generic error |
| Kapso 402 (billing), 401/404 (bad key or number id), Meta 4xx | 502, logs provider code | generic error; ops alerted from logs |
| Timeout / network | 502 | generic error |

The Kapso error shapes (402/409/423) came from a summary of a truncated docs page
**[verify]**. The hook therefore decides on the HTTP status alone and logs
`error.code` (or a top-level `code`) only as a hint.

**Asynchronous failure.** Kapso's `accepted` does not mean delivered. A number
with no WhatsApp account fails later through the `whatsapp.message.failed`
webhook **[docs]**, after the hook has already returned 200. The customer waits
on the OTP screen and nothing arrives.

- **v1 (built):** the sign-in and OTP screens say the code comes on WhatsApp, and
  the send-failure message asks for the country code and a WhatsApp number. No
  webhook.
- **Deferred:** a hint after the resend countdown ("No code? Make sure this
  number has WhatsApp, or continue as a guest."). Add it if support sees people
  stuck on the OTP screen.
- **v2 (if support load shows it's needed):** a `kapso-webhook` function that
  verifies `X-Webhook-Signature` (HMAC-SHA256 of the raw body, hex) **[docs]**,
  dedupes on `X-Idempotency-Key`, and counts `failed` events for an ops alert.
  Kapso documents no timestamp or replay window, so idempotency is the only
  replay guard.

### Client changes (customer app)

Built:
- `app/signin.tsx` prefilled `+20 100 `; it now starts with `+`. A country picker
  is a possible later improvement.
- The sign-in screen's formatter moved to `src/lib/phoneInput.ts` (`toE164`).
  The field starts with a literal `+`, so the leading `+` is ignored when reading
  intent: `+0044…`/`0044…` become `+44…`, a full Egyptian mobile typed locally
  (`+010…`/`010…`) gets `+20`, and `+20 0100…` loses its trunk 0. Any other
  leading 0 is left in place, so the hook refuses it instead of sending a
  tourist's code to an Egyptian number. The hook itself repairs none of these:
  Supabase keys the account on the stored number, so the app must send the
  canonical form.
- In all five locales, `signin.subtitle`, `otp.subtitle` and
  `error.otpSendFailed` now name WhatsApp (and the country code).
- No other app (driver, restaurant, merchant-web, admin-web) uses phone codes.
- These are JS-only changes, so they can ship OTA (`eas update`).

### Secrets (function secrets, never the repo or a chat)

| Secret | Value |
|---|---|
| `KAPSO_API_KEY` | a **new**, project-scoped key made for this function. Don't reuse the key pasted into chat earlier; revoke that one. |
| `KAPSO_PHONE_NUMBER_ID` | the production WhatsApp number's id in Kapso |
| `KAPSO_OTP_TEMPLATE` | approved authentication template name, e.g. `sharmeats_login_code` |
| `KAPSO_OTP_LANGUAGES` | optional: approved languages, fallback first (default `en`) |
| `WHATSAPP_OTP_COUNTRIES` | optional: comma-separated calling codes (default list in `phone.ts`) |

If a required Kapso secret is missing, every send fails closed with
`missing settings KAPSO_…` in the log. The `SMSMISR_*` secrets are no longer read.

## Code layout

Kept the function name, so the hook URL doesn't change:

```
supabase/functions/send-sms-hook/
  index.ts          wiring (unchanged apart from its comment)
  handler.ts        verify signature → read config → check number → send → map result
  phone.ts          toWhatsAppNumber, country allowlist
  kapso.ts          WhatsApp template call + result classification
  handler.test.ts, phone.test.ts
```

Senders take the same injected `fetch`, `getEnv` and `log` as today, so the tests
stay pure.

## Test plan

Deno unit tests (`deno test --permit-no-files supabase/functions/`):

- **Numbers:** Egyptian formats (`010…`, `+2010…`, `002010…`) and allowlisted
  foreign numbers → Kapso. A number outside the allowlist → 400. Malformed
  input → 400. The destination is the new number during `phone_change`.
- **Kapso request:** URL contains the phone number id; `X-API-Key` header; the
  code sits in the body and the button; `to` has no `+`; `redirect: "error"`;
  timeout ≤ 3.5 s.
- **Language:** a locale in metadata picks it; missing or unknown → default.
- **Results:** 200 `accepted` and `held_for_quality_assessment` → 200 `{}`.
  429/423/409 → 502 with no `retry-after`. 402/401/404/other → 502. Timeout → 502.
  Unparseable body → 502.
- **Logging:** no log line contains the number, the code or the key (assert on
  every captured line).
- **Config:** a missing required secret, or a malformed optional one, fails closed
  and names only the setting in the log.
- **Signature:** the existing tests still pass unchanged.

Customer app: `src/lib/phoneInput.test.ts` covers `toE164`; the existing i18n
tests cover the changed keys.

Live (after the owner prerequisites): a staging sign-in with a non-Egyptian
WhatsApp number, for both the guest `phone_change` flow and plain sign-in. Then
check that `phone_confirmed_at` is set.

## Runbook changes (OPS-RUNBOOK §10)

- Setup: Kapso number, template approval per language, secrets, allowlist.
- Add troubleshooting rows: `missing settings KAPSO_…`, `Kapso refused (code N)`,
  `Kapso unreachable`, and "country not allowed" (by design, widen
  `WHATSAPP_OTP_COUNTRIES`).
- Rollback: disable the hook in Authentication → Hooks. Phone sign-in then
  fails for everyone; guest ordering is unaffected.

## Owner prerequisites (blockers, in order)

1. Kapso: production WhatsApp number connected to a verified Meta business.
2. Authentication template (copy-code button) submitted in English, plus the
   other four languages if possible, and approved.
3. A new scoped Kapso API key stored as a function secret. The pasted key revoked.
4. Hook deployed and enabled (OPS-RUNBOOK §10); capture the payload field
   names on the first staging sends to close open question 1.
5. Current Meta authentication rates checked for the allowlist countries, and a
   billing alert set.
