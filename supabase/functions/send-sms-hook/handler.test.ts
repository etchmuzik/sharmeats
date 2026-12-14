// Tests for the Supabase Auth "Send SMS" hook that delivers sign-in codes on WhatsApp via Kapso.
// Run: deno test supabase/functions/send-sms-hook/
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { Webhook } from "npm:standardwebhooks@1.0.0";
import { handleSendSms, PROVIDER_TIMEOUT_MS } from "./handler.ts";

const SECRET_B64 = btoa("test-hook-secret-0123456789abcdef");
const API_KEY = "kapso-key-do-not-leak";
const ENV: Record<string, string> = {
  SEND_SMS_HOOK_SECRET: `v1,whsec_${SECRET_B64}`,
  KAPSO_API_KEY: API_KEY,
  KAPSO_PHONE_NUMBER_ID: "647015955153740",
  KAPSO_OTP_TEMPLATE: "sharmeats_login_code",
};
const SENT = () =>
  Response.json({
    messaging_product: "whatsapp",
    contacts: [{ input: "x", wa_id: "x" }],
    messages: [{ id: "wamid.HBgM-test", message_status: "accepted" }],
  });

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function harness(
  providerReply: () => Response | Promise<Response> = SENT,
  env: Record<string, string> = ENV,
) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const deps = {
    getEnv: (name: string) => env[name],
    fetch: async (input: string, init: RequestInit) => {
      calls.push({ url: input, init, body: JSON.parse(String(init.body ?? "{}")) });
      return await providerReply();
    },
    log: (line: string) => logs.push(line),
  };
  return { deps, calls, logs };
}

function payload(sms: Record<string, unknown>, user: Record<string, unknown> = {}) {
  return JSON.stringify({
    user: { id: "user-1", phone: "", is_anonymous: false, user_metadata: {}, ...user },
    sms: { otp: "561166", ...sms },
  });
}

function signedRequest(body: string, signedAt = new Date()): Request {
  const id = "msg_test_1";
  const signature = new Webhook(SECRET_B64).sign(id, signedAt, body);
  return new Request("http://localhost/send-sms-hook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(Math.floor(signedAt.getTime() / 1000)),
      "webhook-signature": signature,
    },
    body,
  });
}

/**
 * A refusal meant for the app. Supabase Auth reads a hook's body only on HTTP 200/202;
 * any other status reaches the app as a bare 500 ("Invalid payload sent to hook" for a
 * 400) and the message is lost. So refusals answer 200 with the app's status inside.
 */
async function refusal(res: Response): Promise<{ http_code: number; message: string }> {
  assertEquals(res.status, 200, "Supabase Auth only reads the error body of a 200");
  const body = await res.json();
  assert(body.error, "a refusal carries an error object");
  assertEquals(typeof body.error.message, "string");
  return body.error;
}

type Template = {
  name: string;
  language: { code: string };
  components: Array<{ type: string; sub_type?: string; index?: string; parameters: Array<{ text: string }> }>;
};

Deno.test("a signed request sends the code as a WhatsApp authentication template", async () => {
  const { deps, calls } = harness();
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {});
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, "https://api.kapso.ai/meta/whatsapp/v24.0/647015955153740/messages");
  const headers = new Headers(calls[0].init.headers);
  assertEquals(headers.get("x-api-key"), API_KEY);
  assertEquals(headers.get("content-type"), "application/json");
  assertEquals(calls[0].init.method, "POST");
  assertEquals(calls[0].body, {
    messaging_product: "whatsapp",
    to: "201001234567",
    type: "template",
    template: {
      name: "sharmeats_login_code",
      language: { code: "en" },
      components: [
        { type: "body", parameters: [{ type: "text", text: "561166" }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "561166" }] },
      ],
    },
  });
});

Deno.test("tourist numbers in the allowlist go to WhatsApp too", async () => {
  const { deps, calls } = harness();
  const res = await handleSendSms(signedRequest(payload({ phone: "+447700900123" })), deps);
  assertEquals(res.status, 200);
  assertEquals(calls[0].body.to, "447700900123");
});

Deno.test("a message held for Meta's quality check still counts as sent", async () => {
  const { deps } = harness(() => Response.json({ messages: [{ id: "wamid.x", message_status: "held_for_quality_assessment" }] }));
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 200);
});

Deno.test("the destination comes from sms.phone, which is the NEW number when a guest adds one", async () => {
  const { deps, calls } = harness();
  await handleSendSms(
    signedRequest(payload({ phone: "201112345678" }, { phone: "", new_phone: "201001234567", is_anonymous: true })),
    deps,
  );
  assertEquals(calls[0].body.to, "201112345678");
});

Deno.test("without sms.phone nothing is sent, even when the account has a number", async () => {
  // Supabase Auth always sets sms.phone to the intended destination. During a phone
  // change user.phone is the OLD number, so guessing from it could deliver the code
  // to the wrong person.
  for (const user of [{ phone: "201212345678" }, { phone: "201212345678", new_phone: "201001234567" }]) {
    const { deps, calls, logs } = harness();
    const res = await handleSendSms(signedRequest(payload({}, user)), deps);
    assertEquals((await refusal(res)).http_code, 500, JSON.stringify(user));
    assertEquals(calls.length, 0);
    assert(logs.some((line) => line.includes("sms.phone")));
    assertFalse(logs.join("\n").includes("201212345678"));
  }
});

Deno.test("the template language follows the app language when that translation is approved", async () => {
  const env = { ...ENV, KAPSO_OTP_LANGUAGES: "en,ar,de_DE" };
  const ar = harness(undefined, env);
  await handleSendSms(signedRequest(payload({ phone: "201001234567" }, { user_metadata: { locale: "ar" } })), ar.deps);
  assertEquals((ar.calls[0].body.template as Template).language.code, "ar");

  const de = harness(undefined, env);
  await handleSendSms(signedRequest(payload({ phone: "201001234567" }, { user_metadata: { locale: "de" } })), de.deps);
  assertEquals((de.calls[0].body.template as Template).language.code, "de_DE");

  const ru = harness(undefined, env);
  await handleSendSms(signedRequest(payload({ phone: "201001234567" }, { user_metadata: { locale: "ru" } })), ru.deps);
  assertEquals((ru.calls[0].body.template as Template).language.code, "en");
});

Deno.test("a number outside the country allowlist is refused and costs nothing", async () => {
  const { deps, calls } = harness(undefined, { ...ENV, WHATSAPP_OTP_COUNTRIES: "20,44" });
  const res = await handleSendSms(signedRequest(payload({ phone: "4915123456789" })), deps);
  const error = await refusal(res);
  assertEquals(error.http_code, 400);
  assert(error.message.includes("country"));
  assertEquals(calls.length, 0);
});

Deno.test("a malformed number or code is refused before calling Kapso", async () => {
  const bad = harness();
  const shortNumber = await refusal(await handleSendSms(signedRequest(payload({ phone: "12345" })), bad.deps));
  assertEquals(shortNumber.http_code, 400);
  assert(shortNumber.message.includes("country code"));
  const badCode = await refusal(await handleSendSms(signedRequest(payload({ phone: "201001234567", otp: "12ab" })), bad.deps));
  assertEquals(badCode.http_code, 400);
  assertEquals(bad.calls.length, 0);
});

Deno.test("an unsigned or tampered request is refused before anything is sent", async () => {
  const { deps, calls } = harness();
  const good = signedRequest(payload({ phone: "201001234567" }));
  const tampered = new Request(good.url, {
    method: "POST",
    headers: good.headers,
    body: payload({ phone: "201001234567", otp: "000000" }),
  });
  assertEquals((await handleSendSms(tampered, deps)).status, 401);

  const unsigned = new Request(good.url, { method: "POST", body: payload({ phone: "201001234567" }) });
  assertEquals((await handleSendSms(unsigned, deps)).status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("a replayed request signed ten minutes ago is refused", async () => {
  const { deps, calls } = harness();
  const old = new Date(Date.now() - 10 * 60 * 1000);
  assertEquals((await handleSendSms(signedRequest(payload({ phone: "201001234567" }), old), deps)).status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("a Kapso rejection logs its status and code but never the key, number or code", async () => {
  const { deps, logs } = harness(() =>
    Response.json(
      { error: { message: "Recipient +201001234567 is not a valid WhatsApp user", code: 131026 } },
      { status: 400 },
    )
  );
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  const error = await refusal(res);
  assertEquals(error.http_code, 502);
  assertFalse(error.message.includes("131026"));
  assert(logs.some((line) => line.includes("131026") && line.includes("400")));
  const everything = JSON.stringify(error) + logs.join("\n");
  assertFalse(everything.includes(API_KEY));
  assertFalse(everything.includes("561166"));
  assertFalse(everything.includes("201001234567"));
});

Deno.test("Kapso rate limits and holds are not retried automatically, so no code is sent twice", async () => {
  // Supabase Auth retries only 429/503 answers that carry retry-after. Kapso documents
  // no idempotency key for sends, and a retry would not fit the 5 s hook budget after
  // a 3.5 s provider wait, so the customer taps Resend instead.
  for (const status of [409, 423, 429]) {
    const { deps, calls, logs } = harness(() => Response.json({ error: "slow down", code: "x" }, { status }));
    const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
    assertEquals(res.headers.get("retry-after"), null, String(status));
    assertEquals((await refusal(res)).http_code, 502, String(status));
    assertEquals(calls.length, 1);
    assert(logs.some((line) => line.includes(String(status))));
  }
});

Deno.test("a 200 without a message id is not treated as sent", async () => {
  const { deps } = harness(() => Response.json({ messages: [] }));
  assertEquals((await refusal(await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps))).http_code, 502);
});

Deno.test("a network failure or non-JSON reply from Kapso is a 502, not a crash", async () => {
  const down = harness(() => Promise.reject(new TypeError("connection reset")));
  assertEquals((await refusal(await handleSendSms(signedRequest(payload({ phone: "201001234567" })), down.deps))).http_code, 502);

  const html = harness(() => new Response("<html>maintenance</html>", { status: 502 }));
  assertEquals((await refusal(await handleSendSms(signedRequest(payload({ phone: "201001234567" })), html.deps))).http_code, 502);
});

Deno.test("missing configuration fails closed; only the log names the setting", async () => {
  const env = { ...ENV };
  delete env.KAPSO_OTP_TEMPLATE;
  const { deps, calls, logs } = harness(undefined, env);
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  const error = await refusal(res);
  assertEquals(error.http_code, 500);
  assertFalse(JSON.stringify(error).includes("KAPSO"));
  assert(logs.some((line) => line.includes("KAPSO_OTP_TEMPLATE")));
  assertFalse(logs.join("\n").includes(API_KEY));
  assertEquals(calls.length, 0);
});

Deno.test("invalid optional settings fail closed instead of widening or guessing", async () => {
  const invalid: Record<string, string>[] = [
    { WHATSAPP_OTP_COUNTRIES: "20,UK" },
    { KAPSO_OTP_LANGUAGES: "en,../x" },
    { KAPSO_PHONE_NUMBER_ID: "123/../../v1" },
  ];
  for (const extra of invalid) {
    const { deps, calls } = harness(undefined, { ...ENV, ...extra });
    const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
    assertEquals((await refusal(res)).http_code, 500, JSON.stringify(extra));
    assertEquals(calls.length, 0);
  }
});

Deno.test("an unauthenticated caller learns nothing about the configuration", async () => {
  const env = { ...ENV };
  delete env.KAPSO_API_KEY;
  const { deps } = harness(undefined, env);
  const unsigned = new Request("http://localhost/send-sms-hook", { method: "POST", body: payload({ phone: "201001234567" }) });
  const res = await handleSendSms(unsigned, deps);
  assertEquals(res.status, 401);
  assertFalse(JSON.stringify(await res.json()).includes("KAPSO"));
});

Deno.test("a hook secret that is only the prefix is treated as unset, never as an empty key", async () => {
  const { deps, calls } = harness(undefined, { ...ENV, SEND_SMS_HOOK_SECRET: "v1,whsec_" });
  assertEquals((await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps)).status, 500);
  assertEquals(calls.length, 0);
});

Deno.test("the Kapso call refuses redirects and stays inside Supabase's 5 s hook budget", async () => {
  const { deps, calls } = harness();
  await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(calls[0].init.redirect, "error");
  assert(calls[0].init.signal instanceof AbortSignal);
  assert(PROVIDER_TIMEOUT_MS <= 3_500);
});

Deno.test("only POST is accepted", async () => {
  const { deps } = harness();
  assertEquals((await handleSendSms(new Request("http://localhost/send-sms-hook"), deps)).status, 405);
});
