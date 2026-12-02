// Supabase Auth "Send SMS" hook: delivers phone sign-in codes through SMS Misr, an
// Egyptian gateway with local routes and registered sender names. Egyptian operators
// filter texts from unregistered senders, which is why the built-in international
// providers were not used.
//
// Supabase Auth signs each call with Standard Webhooks (SEND_SMS_HOOK_SECRET); an
// unsigned, tampered or replayed request sends nothing. Only Egyptian mobiles are
// accepted: SMS Misr is a local gateway, and refusing foreign numbers also blocks SMS
// pumping fraud. Neither the code, the number nor the credentials are ever logged.

import { Webhook } from "npm:standardwebhooks@1.0.0";

export const SMSMISR_OTP_URL = "https://smsmisr.com/api/OTP/";
/** SMS Misr's documented success code for the OTP endpoint. */
const SMSMISR_OTP_SENT = "4901";
const PROVIDER_TIMEOUT_MS = 10_000;

const UNAVAILABLE = "Phone sign-in is temporarily unavailable. Please try again later.";

const REQUIRED_SETTINGS = [
  "SMSMISR_USERNAME",
  "SMSMISR_PASSWORD",
  "SMSMISR_SENDER",
  "SMSMISR_OTP_TEMPLATE",
  "SMSMISR_ENVIRONMENT",
] as const;
type Setting = typeof REQUIRED_SETTINGS[number];

/** SMS Misr environments: 1 is live, 2 is their test mode. */
const SMSMISR_ENVIRONMENTS = new Set(["1", "2"]);

export interface SendSmsDeps {
  getEnv: (name: string) => string | undefined;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
}

interface HookPayload {
  user?: { phone?: string; new_phone?: string };
  sms?: { otp?: string; phone?: string };
}

/**
 * Convert a typed or stored number to SMS Misr's format (20 + 10 digits), or null when
 * it is not an Egyptian mobile (010, 011, 012 or 015).
 */
export function toEgyptianMobile(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("200")) digits = "20" + digits.slice(3);
  else if (digits.startsWith("0")) digits = "20" + digits.slice(1);
  return /^201[0125]\d{8}$/.test(digits) ? digits : null;
}

function hookError(httpCode: number, message: string): Response {
  return Response.json({ error: { http_code: httpCode, message } }, { status: httpCode });
}

function readSettings(getEnv: SendSmsDeps["getEnv"]): Record<Setting, string> | Setting[] {
  const missing = REQUIRED_SETTINGS.filter((name) => !getEnv(name)?.trim());
  if (missing.length > 0) return missing;
  return Object.fromEntries(REQUIRED_SETTINGS.map((name) => [name, getEnv(name)!.trim()])) as Record<
    Setting,
    string
  >;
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

/** sms.phone is the destination Supabase chose (the new number during a phone change). */
function destination(payload: HookPayload): string {
  return payload.sms?.phone || payload.user?.new_phone || payload.user?.phone || "";
}

async function providerCode(res: Response): Promise<string> {
  try {
    const reply = await res.json() as { Code?: unknown; code?: unknown };
    return String(reply.Code ?? reply.code ?? `HTTP ${res.status}`);
  } catch {
    return `HTTP ${res.status}`;
  }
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

  // Setting names go to the log only; the message reaches the customer's screen.
  const settings = readSettings(deps.getEnv);
  if (Array.isArray(settings)) {
    log(`send-sms-hook: missing settings ${settings.join(", ")}`);
    return hookError(500, UNAVAILABLE);
  }
  if (!SMSMISR_ENVIRONMENTS.has(settings.SMSMISR_ENVIRONMENT)) {
    log("send-sms-hook: SMSMISR_ENVIRONMENT must be 1 (live) or 2 (test)");
    return hookError(500, UNAVAILABLE);
  }

  const otp = payload.sms?.otp ?? "";
  const mobile = toEgyptianMobile(destination(payload));
  if (!mobile) {
    return hookError(400, "Phone sign-in currently supports Egyptian mobile numbers only.");
  }
  if (!/^\d{4,10}$/.test(otp)) return hookError(400, "Invalid sign-in code");

  const form = new URLSearchParams({
    environment: settings.SMSMISR_ENVIRONMENT,
    username: settings.SMSMISR_USERNAME,
    password: settings.SMSMISR_PASSWORD,
    sender: settings.SMSMISR_SENDER,
    template: settings.SMSMISR_OTP_TEMPLATE,
    mobile,
    otp,
  });

  let code: string;
  try {
    const res = await deps.fetch(SMSMISR_OTP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      // The body carries the SMS Misr password; never let a redirect forward it.
      redirect: "error",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    code = await providerCode(res);
  } catch (error: unknown) {
    log(`send-sms-hook: SMS Misr unreachable (${error instanceof Error ? error.name : "unknown"})`);
    return hookError(502, "The SMS service is unreachable. Please try again.");
  }

  if (code !== SMSMISR_OTP_SENT) {
    log(`send-sms-hook: SMS Misr refused the code (provider code ${code})`);
    return hookError(502, "We couldn't send the code right now. Please try again shortly.");
  }
  return Response.json({});
}
