// Supabase Auth "Send SMS" hook: delivers phone sign-in codes on WhatsApp, as an
// approved authentication template sent through Kapso. Supabase calls this hook for
// every phone code (sign-in and a guest adding a phone); despite its name, no SMS is sent.
//
// Supabase Auth signs each call with Standard Webhooks (SEND_SMS_HOOK_SECRET); an
// unsigned or tampered request, or one signed more than 5 minutes ago, sends nothing.
// A captured request could be replayed inside that window; it would resend the same
// code to the same number, nothing more. Only numbers in the country
// allowlist are accepted, which caps per-message cost and abuse. Neither the code, the
// number nor the API key is ever logged.

import { Webhook } from "npm:standardwebhooks@1.0.0";
import { sendKapsoOtp } from "./kapso.ts";
import { isAllowedCountry, parseCountryList, toWhatsAppNumber } from "./phone.ts";

/** Supabase gives the whole hook call 5 s, retries included; leave room for our own work. */
export const PROVIDER_TIMEOUT_MS = 3_500;

const UNAVAILABLE = "Phone sign-in is temporarily unavailable. Please try again later.";

const REQUIRED_SETTINGS = ["KAPSO_API_KEY", "KAPSO_PHONE_NUMBER_ID", "KAPSO_OTP_TEMPLATE"] as const;
type Setting = typeof REQUIRED_SETTINGS[number];

/** Approved template languages when KAPSO_OTP_LANGUAGES is unset; the first is the fallback. */
const DEFAULT_LANGUAGES = ["en"];

export interface SendSmsDeps {
  getEnv: (name: string) => string | undefined;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
}

interface HookPayload {
  user?: { user_metadata?: { locale?: unknown } };
  /** Supabase Auth sets phone to the intended destination (the NEW number during a phone change). */
  sms?: { otp?: string; phone?: string };
}

interface Config {
  apiKey: string;
  phoneNumberId: string;
  template: string;
  languages: readonly string[];
  countries: readonly string[];
}

/** A refusal to a caller that is not Supabase Auth (wrong method, missing or bad signature). */
function hookError(httpCode: number, message: string): Response {
  return Response.json({ error: { http_code: httpCode, message } }, { status: httpCode });
}

/**
 * A refusal Supabase Auth should pass on to the app. Auth reads a hook's body only when
 * the hook answers 200 (or 202): any other status becomes a bare 500 for the app, and a
 * 400 shows up as "Invalid payload sent to hook" with our message thrown away. So the
 * HTTP status stays 200 and http_code inside the body carries the status the app gets.
 * Only used after the Standard Webhooks signature has been verified.
 */
function authError(httpCode: number, message: string): Response {
  return Response.json({ error: { http_code: httpCode, message } }, { status: 200 });
}

/** The Standard Webhooks key from "v1,whsec_<base64>", or null when it is unset or empty. */
function hookKey(raw: string | undefined): string | null {
  const key = (raw ?? "").trim().replace(/^v1,whsec_/, "");
  return key.length > 0 ? key : null;
}

async function verifiedPayload(req: Request, key: string): Promise<HookPayload | null> {
  const body = await req.text();
  try {
    return new Webhook(key).verify(body, Object.fromEntries(req.headers)) as HookPayload;
  } catch {
    return null;
  }
}

/** Template language codes such as "en", "ar" or "de_DE"; null when any entry is malformed. */
function parseLanguages(raw: string | undefined): readonly string[] | null {
  if (!raw?.trim()) return DEFAULT_LANGUAGES;
  const codes = raw.split(",").map((entry) => entry.trim());
  return codes.every((code) => /^[a-z]{2,3}(_[A-Z]{2})?$/.test(code)) ? codes : null;
}

/** A Config, or the problem to log (setting names only, never values). */
function readConfig(getEnv: SendSmsDeps["getEnv"]): Config | string {
  const missing = REQUIRED_SETTINGS.filter((name) => !getEnv(name)?.trim());
  if (missing.length > 0) return `missing settings ${missing.join(", ")}`;
  const value = (name: Setting) => getEnv(name)!.trim();

  const phoneNumberId = value("KAPSO_PHONE_NUMBER_ID");
  if (!/^\d+$/.test(phoneNumberId)) return "KAPSO_PHONE_NUMBER_ID must be digits only";
  const languages = parseLanguages(getEnv("KAPSO_OTP_LANGUAGES"));
  if (!languages) return "KAPSO_OTP_LANGUAGES must be comma-separated codes such as en,ar";
  const countries = parseCountryList(getEnv("WHATSAPP_OTP_COUNTRIES"));
  if (!countries) return "WHATSAPP_OTP_COUNTRIES must be comma-separated calling codes such as 20,44";

  return { apiKey: value("KAPSO_API_KEY"), phoneNumberId, template: value("KAPSO_OTP_TEMPLATE"), languages, countries };
}

/** The approved template language matching the app language the guest chose, else the first. */
function templateLanguage(payload: HookPayload, languages: readonly string[]): string {
  const locale = payload.user?.user_metadata?.locale;
  const wanted = typeof locale === "string" ? locale.toLowerCase().slice(0, 2) : "";
  return languages.find((code) => code.split("_")[0] === wanted) ?? languages[0];
}

export async function handleSendSms(req: Request, deps: SendSmsDeps): Promise<Response> {
  const log = deps.log ?? (() => {});
  if (req.method !== "POST") return hookError(405, "Method not allowed");

  // Authenticate before revealing anything: this URL is public (--no-verify-jwt).
  const key = hookKey(deps.getEnv("SEND_SMS_HOOK_SECRET"));
  if (!key) {
    log("send-sms-hook: missing settings SEND_SMS_HOOK_SECRET");
    return hookError(500, UNAVAILABLE);
  }
  const payload = await verifiedPayload(req, key);
  if (!payload) return hookError(401, "Invalid hook signature");

  const config = readConfig(deps.getEnv);
  if (typeof config === "string") {
    log(`send-sms-hook: ${config}`);
    return authError(500, UNAVAILABLE);
  }

  // Never guess the destination from the user record: during a phone change
  // user.phone is the OLD number, so a guess could hand the code to someone else.
  const destination = payload.sms?.phone?.trim() ?? "";
  if (!destination) {
    log("send-sms-hook: payload has no sms.phone; nothing sent");
    return authError(500, UNAVAILABLE);
  }
  const otp = payload.sms?.otp ?? "";
  if (!/^\d{4,10}$/.test(otp)) return authError(400, "Invalid sign-in code");
  const to = toWhatsAppNumber(destination);
  if (!to) return authError(400, "Please enter your full phone number with its country code.");
  if (!isAllowedCountry(to, config.countries)) {
    return authError(400, "Phone sign-in isn't available for this country yet. You can still order as a guest.");
  }

  const result = await sendKapsoOtp({
    apiKey: config.apiKey,
    phoneNumberId: config.phoneNumberId,
    template: config.template,
    language: templateLanguage(payload, config.languages),
    to,
    otp,
    timeoutMs: PROVIDER_TIMEOUT_MS,
  }, deps.fetch);

  switch (result.kind) {
    case "sent":
      return Response.json({});
    case "busy":
      // Not retried automatically (no retry-after): a retry can't fit Supabase's 5 s
      // budget after the provider wait, and could send the code twice.
      log(`send-sms-hook: Kapso busy, not retried (${result.detail})`);
      return authError(502, "We couldn't send the code right now. Please try again shortly.");
    case "refused":
      log(`send-sms-hook: Kapso refused the code (${result.detail})`);
      return authError(502, "We couldn't send the code right now. Please try again shortly.");
    case "unreachable":
      log(`send-sms-hook: Kapso unreachable (${result.detail})`);
      return authError(502, "The WhatsApp service is unreachable. Please try again.");
  }
}
