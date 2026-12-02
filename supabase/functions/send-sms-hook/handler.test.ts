// Tests for the Supabase Auth "Send SMS" hook that delivers sign-in codes via SMS Misr.
// Run: deno test supabase/functions/send-sms-hook/
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { Webhook } from "npm:standardwebhooks@1.0.0";
import { handleSendSms, SMSMISR_OTP_URL, toEgyptianMobile } from "./handler.ts";

const SECRET_B64 = btoa("test-hook-secret-0123456789abcdef");
const ENV: Record<string, string> = {
  SEND_SMS_HOOK_SECRET: `v1,whsec_${SECRET_B64}`,
  SMSMISR_USERNAME: "misr-user",
  SMSMISR_PASSWORD: "misr-pass-do-not-leak",
  SMSMISR_SENDER: "sender-token",
  SMSMISR_OTP_TEMPLATE: "template-token",
  SMSMISR_ENVIRONMENT: "1",
};

interface Call {
  url: string;
  body: URLSearchParams;
}

function harness(
  providerReply: () => Response | Promise<Response> = () => Response.json({ Code: "4901" }),
  env: Record<string, string> = ENV,
) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const deps = {
    getEnv: (name: string) => env[name],
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), body: new URLSearchParams(String(init?.body ?? "")) });
      return await providerReply();
    },
    log: (line: string) => logs.push(line),
  };
  return { deps, calls, logs };
}

function payload(sms: Record<string, unknown>, user: Record<string, unknown> = {}) {
  return JSON.stringify({
    user: { id: "user-1", phone: "", is_anonymous: false, ...user },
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

Deno.test("toEgyptianMobile accepts the ways Egyptians write a mobile number", () => {
  for (
    const input of [
      "+201001234567",
      "201001234567",
      "01001234567",
      "+20 100 123 4567",
      "00201001234567",
      "+2001001234567",
    ]
  ) {
    assertEquals(toEgyptianMobile(input), "201001234567", input);
  }
  assertEquals(toEgyptianMobile("+201112345678"), "201112345678");
  assertEquals(toEgyptianMobile("+201212345678"), "201212345678");
  assertEquals(toEgyptianMobile("+201512345678"), "201512345678");
});

Deno.test("toEgyptianMobile rejects foreign, landline and malformed numbers", () => {
  for (const input of ["+447700900123", "+12025550123", "+20223456789", "+2010012345", "", "abc"]) {
    assertEquals(toEgyptianMobile(input), null, input);
  }
});

Deno.test("a signed request sends the code through the SMS Misr OTP template", async () => {
  const { deps, calls } = harness();
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {});
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, SMSMISR_OTP_URL);
  const sent = Object.fromEntries(calls[0].body);
  assertEquals(sent, {
    environment: "1",
    username: "misr-user",
    password: "misr-pass-do-not-leak",
    sender: "sender-token",
    template: "template-token",
    mobile: "201001234567",
    otp: "561166",
  });
});

Deno.test("a numeric 4901 from SMS Misr also counts as sent", async () => {
  const { deps } = harness(() => Response.json({ Code: 4901 }));
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 200);
});

Deno.test("the destination comes from sms.phone, which is the NEW number when a guest adds one", async () => {
  const { deps, calls } = harness();
  await handleSendSms(
    signedRequest(payload({ phone: "201112345678" }, { phone: "", new_phone: "201001234567", is_anonymous: true })),
    deps,
  );
  assertEquals(calls[0].body.get("mobile"), "201112345678");
});

Deno.test("without sms.phone it falls back to the pending new number, then the account number", async () => {
  const pending = harness();
  await handleSendSms(signedRequest(payload({}, { phone: "", new_phone: "201001234567" })), pending.deps);
  assertEquals(pending.calls[0].body.get("mobile"), "201001234567");

  const existing = harness();
  await handleSendSms(signedRequest(payload({}, { phone: "201212345678" })), existing.deps);
  assertEquals(existing.calls[0].body.get("mobile"), "201212345678");
});

Deno.test("an unsigned or tampered request is refused before anything is sent", async () => {
  const { deps, calls } = harness();
  const good = signedRequest(payload({ phone: "201001234567" }));
  const tampered = new Request(good.url, {
    method: "POST",
    headers: good.headers,
    body: payload({ phone: "201001234567", otp: "000000" }),
  });
  const res = await handleSendSms(tampered, deps);
  assertEquals(res.status, 401);
  assertEquals(calls.length, 0);

  const unsigned = new Request(good.url, { method: "POST", body: payload({ phone: "201001234567" }) });
  assertEquals((await handleSendSms(unsigned, deps)).status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("a replayed request signed ten minutes ago is refused", async () => {
  const { deps, calls } = harness();
  const old = new Date(Date.now() - 10 * 60 * 1000);
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" }), old), deps);
  assertEquals(res.status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("a non-Egyptian number gets a clear refusal and costs nothing", async () => {
  const { deps, calls } = harness();
  const res = await handleSendSms(signedRequest(payload({ phone: "447700900123" })), deps);
  assertEquals(res.status, 400);
  const body = await res.json();
  assertEquals(body.error.http_code, 400);
  assert(/Egyptian mobile/.test(body.error.message));
  assertEquals(calls.length, 0);
});

Deno.test("an SMS Misr rejection logs its code but never the credentials, number or code", async () => {
  const { deps, logs } = harness(() => Response.json({ Code: "4903" }));
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 502);
  const body = await res.json();
  assertEquals(body.error.http_code, 502);
  assertFalse(body.error.message.includes("4903"));
  assert(logs.some((line) => line.includes("4903")));
  const everything = JSON.stringify(body) + logs.join("\n");
  assertFalse(everything.includes("misr-pass-do-not-leak"));
  assertFalse(everything.includes("561166"));
  assertFalse(everything.includes("201001234567"));
});

Deno.test("a network failure or non-JSON reply from SMS Misr is a 502, not a crash", async () => {
  const down = harness(() => Promise.reject(new TypeError("connection reset")));
  assertEquals((await handleSendSms(signedRequest(payload({ phone: "201001234567" })), down.deps)).status, 502);

  const html = harness(() => new Response("<html>maintenance</html>", { status: 503 }));
  assertEquals((await handleSendSms(signedRequest(payload({ phone: "201001234567" })), html.deps)).status, 502);
});

Deno.test("missing configuration fails closed; only the log names the setting", async () => {
  const env = { ...ENV };
  delete env.SMSMISR_OTP_TEMPLATE;
  const { deps, calls, logs } = harness(undefined, env);
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 500);
  const body = await res.json();
  assertFalse(JSON.stringify(body).includes("SMSMISR"));
  assert(logs.some((line) => line.includes("SMSMISR_OTP_TEMPLATE")));
  assertFalse(logs.join("\n").includes("misr-pass-do-not-leak"));
  assertEquals(calls.length, 0);
});

Deno.test("an unauthenticated caller learns nothing about the configuration", async () => {
  const env = { ...ENV };
  delete env.SMSMISR_PASSWORD;
  const { deps } = harness(undefined, env);
  const unsigned = new Request("http://localhost/send-sms-hook", {
    method: "POST",
    body: payload({ phone: "201001234567" }),
  });
  const res = await handleSendSms(unsigned, deps);
  assertEquals(res.status, 401);
  assertFalse(JSON.stringify(await res.json()).includes("SMSMISR"));
});

Deno.test("a hook secret that is only the prefix is treated as unset, never as an empty key", async () => {
  const { deps, calls } = harness(undefined, { ...ENV, SEND_SMS_HOOK_SECRET: "v1,whsec_" });
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 500);
  assertEquals(calls.length, 0);
});

Deno.test("the provider call refuses redirects, so the password cannot be forwarded", async () => {
  let redirect: RequestRedirect | undefined;
  const { deps } = harness();
  const spying = {
    ...deps,
    fetch: (input: string, init: RequestInit) => {
      redirect = init.redirect;
      return deps.fetch(input, init);
    },
  };
  await handleSendSms(signedRequest(payload({ phone: "201001234567" })), spying);
  assertEquals(redirect, "error");
});

Deno.test("an environment other than live (1) or test (2) is refused", async () => {
  const { deps, calls } = harness(undefined, { ...ENV, SMSMISR_ENVIRONMENT: "live" });
  const res = await handleSendSms(signedRequest(payload({ phone: "201001234567" })), deps);
  assertEquals(res.status, 500);
  assertEquals(calls.length, 0);
});

Deno.test("only POST is accepted", async () => {
  const { deps } = harness();
  const res = await handleSendSms(new Request("http://localhost/send-sms-hook"), deps);
  assertEquals(res.status, 405);
});
