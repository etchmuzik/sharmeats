// Sends a sign-in code as a WhatsApp authentication template through Kapso's proxy of
// the WhatsApp Cloud API. Docs: https://docs.kapso.ai/docs/whatsapp/templates/authentication

export const KAPSO_API_BASE = "https://api.kapso.ai/meta/whatsapp/v24.0";

/**
 * Kapso/Meta statuses that mean "busy, try again shortly": a send already in flight,
 * a project hold or a rate limit. Reported separately so the log says so, but never
 * retried automatically: Kapso documents no idempotency key for sends.
 */
const BUSY_STATUSES = new Set([409, 423, 429]);

export interface KapsoTemplateSend {
  apiKey: string;
  phoneNumberId: string;
  template: string;
  language: string;
  to: string;
  otp: string;
  timeoutMs: number;
}

export type KapsoResult =
  | { kind: "sent" }
  | { kind: "busy"; detail: string }
  | { kind: "refused"; detail: string }
  | { kind: "unreachable"; detail: string };

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

function templateBody(send: KapsoTemplateSend): string {
  const code = [{ type: "text", text: send.otp }];
  return JSON.stringify({
    messaging_product: "whatsapp",
    to: send.to,
    type: "template",
    template: {
      name: send.template,
      language: { code: send.language },
      // Authentication templates take the code twice: in the body and in the copy-code button.
      // Meta stores a copy-code button as a URL button, so sub_type must be "url". Kapso's
      // docs show "otp", which Meta rejects (HTTP 400, code 100).
      components: [
        { type: "body", parameters: code },
        { type: "button", sub_type: "url", index: "0", parameters: code },
      ],
    },
  });
}

/**
 * The provider's error code only: Meta's error messages can quote the recipient number,
 * so the message text is never logged.
 */
function errorCode(reply: unknown): string {
  if (typeof reply !== "object" || reply === null) return "none";
  const { error, code } = reply as { error?: unknown; code?: unknown };
  const nested = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const raw = nested ?? code;
  if (typeof raw !== "string" && typeof raw !== "number") return "none";
  return String(raw).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64) || "none";
}

function hasMessageId(reply: unknown): boolean {
  const messages = (reply as { messages?: Array<{ id?: unknown }> } | null)?.messages;
  return Array.isArray(messages) && typeof messages[0]?.id === "string" && messages[0].id.length > 0;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function sendKapsoOtp(send: KapsoTemplateSend, fetch: Fetch): Promise<KapsoResult> {
  let res: Response;
  try {
    res = await fetch(`${KAPSO_API_BASE}/${send.phoneNumberId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": send.apiKey },
      body: templateBody(send),
      // The request carries the API key; never let a redirect forward it.
      redirect: "error",
      signal: AbortSignal.timeout(send.timeoutMs),
    });
  } catch (error: unknown) {
    return { kind: "unreachable", detail: error instanceof Error ? error.name : "unknown" };
  }

  const reply = await readJson(res);
  if (res.ok && hasMessageId(reply)) return { kind: "sent" };
  const detail = `HTTP ${res.status}, code ${errorCode(reply)}`;
  return BUSY_STATUSES.has(res.status) ? { kind: "busy", detail } : { kind: "refused", detail };
}
