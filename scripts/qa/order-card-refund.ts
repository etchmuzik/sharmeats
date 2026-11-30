// Local acceptance for a legacy card order. Real signed role APIs and payment
// handlers, with a synthetic capture message and an in-process refund provider.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHmac, randomUUID } from "node:crypto";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleFullRefund } from "../../supabase/functions/paymob-refund/handler.ts";
import { handlePaymobWebhook } from "../../supabase/functions/paymob-webhook/handler.ts";
import { buildHmacString } from "../../supabase/functions/paymob-webhook/verify.ts";

const config = await new Response(Deno.stdin.readable).json();
const api = new URL(config.url);
assert.equal(api.origin, "http://127.0.0.1:54321");
const settings = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};
const client = (key: string) => createClient(api.origin, key, settings);
const service = client(config.service);
async function data<R extends { data: unknown; error: unknown }>(
  result: PromiseLike<R>,
  stage: string,
): Promise<NonNullable<R["data"]>> {
  const r = await result;
  if (r.error) {
    throw new Error(
      stage + " failed (" +
        String((r.error as { code?: string }).code || "request") + ")",
    );
  }
  return r.data as NonNullable<R["data"]>;
}
async function signed(name: string) {
  const db = client(config.anon);
  const { email, password } = config.accounts[name];
  await data(
    db.auth.signInWithPassword({ email, password }),
    "Sign in " + name,
  );
  return db;
}
const [buyer, cook, admin] = await Promise.all(
  ["customer_en", "cook", "refund_admin"].map(signed),
);
const fixture = (n: number) =>
  "e2e10000-0000-4000-8000-" + String(n).padStart(12, "0");
const venue = fixture(1),
  address = fixture(7),
  original = fixture(21),
  alternative = fixture(23);
const [quote] = await data(
  buyer.rpc("quote_checkout", {
    p_restaurant_id: venue,
    p_address_id: address,
    p_subtotal_egp: 100,
  }),
  "Quote",
);
const place = {
  p_restaurant_id: venue,
  p_address_id: address,
  p_cart: [{
    item_id: original,
    quantity: 1,
    modifier_option_ids: [],
    expected_item_name: "Plain falafel",
    expected_base_price_egp: 100,
  }],
  p_customer_phone: "+201000000000",
  p_idempotency_key: randomUUID(),
  p_payment_method: "card",
  p_expected_total_egp: quote.total_egp,
};
async function checkGate() {
  const denied = await buyer.rpc("place_order", {
    ...place,
    p_idempotency_key: randomUUID(),
  });
  assert.match(denied.error?.message || "", /CARD_PAYMENTS_DISABLED/);
}
await checkGate();
const [placed] = await data(
  buyer.rpc("place_order", { ...place, p_payment_method: "cash_on_delivery" }),
  "Place synthetic order",
);
const id = placed.id,
  providerOrder = randomUUID(),
  txn = randomUUID(),
  reference = randomUUID(),
  secret = randomUUID();
const psql = new Deno.Command("psql", {
  args: [
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "-Xq",
    "-v",
    "order_id=" + id,
    "-v",
    "buyer=" + config.accounts.customer_en.id,
    "-v",
    "refund_admin=" + config.accounts.refund_admin.id,
    "-v",
    "provider_order=" + providerOrder,
    "-f",
    "scripts/qa/legacy-card-order.sql",
  ],
  stdout: "null",
  stderr: "inherit",
});
assert.equal((await psql.output()).code, 0);
await checkGate();

const env: Record<string, string> = {
  SUPABASE_URL: api.origin,
  SUPABASE_ANON_KEY: config.anon,
  SUPABASE_SERVICE_ROLE_KEY: config.service,
  PAYMOB_SECRET_KEY: "in-process-only",
  PAYMOB_HMAC_SECRET: secret,
  PAYMOB_INTEGRATION_ID: "fixture-integration",
};
const obj = {
  id: txn,
  order: { id: providerOrder },
  amount_cents: quote.total_egp * 100,
  integration_id: env.PAYMOB_INTEGRATION_ID,
  currency: "EGP",
  success: true,
  pending: false,
  is_refunded: false,
};
const signature = createHmac("sha512", secret).update(buildHmacString(obj))
  .digest("hex");
let captureNotices = 0;
const capture = () =>
  handlePaymobWebhook(
    new Request(api.origin + "/fixture/capture?hmac=" + signature, {
      method: "POST",
      body: JSON.stringify({ obj }),
    }),
    {
      getEnv: (key) => env[key],
      createAdmin: () => service,
      sendPush: () => {
        captureNotices++;
      },
    },
  );
assert.equal((await capture()).status, 200);
assert.equal((await capture()).status, 200);
assert.equal(captureNotices, 1);
await data(
  cook.rpc("advance_order_status", {
    p_order_id: id,
    p_new_status: "accepted",
    p_note: null,
  }),
  "Kitchen accept",
);
const order = () =>
  data(
    buyer.from("orders").select("items,status,payment_status,total_egp").eq(
      "id",
      id,
    ).single(),
    "Customer order",
  );
const accepted = await order();
assert.equal(accepted.payment_status, "paid");
const propose = () =>
  data(
    cook.rpc("propose_order_item_recovery", {
      p_order_id: id,
      p_line_index: 0,
      p_expected_line: accepted.items[0],
      p_replacement_id: alternative,
      p_previous_id: null,
    }),
    "Kitchen proposal",
  );
await propose(); // discard the simulated lost response and read the authenticated state
const recovery = () =>
  data(
    buyer.rpc("get_order_item_recovery", { p_order_id: id }),
    "Customer recovery",
  );
const decision = await recovery();
assert.equal(decision.id, (await propose()).id);
assert.equal(decision.mode, "cancel_reorder");
const cancel = () =>
  data(
    buyer.rpc("decide_order_item_recovery", {
      p_proposal_id: decision.id,
      p_decision: "cancel_order",
    }),
    "Customer cancellation",
  );
await cancel();
assert.equal((await recovery()).refund_status, "review_required");
assert.equal((await cancel()).refund_status, "review_required");
assert.equal((await order()).status, "cancelled");
assert.equal((await order()).payment_status, "paid");

let calls = 0;
let resolveProvider: (r: Response) => void = () => {};
const delayResponse = new Promise<Response>((resolve) => {
  resolveProvider = resolve;
});
let providerEntered: () => void = () => {};
const called = new Promise<void>((resolve) => {
  providerEntered = resolve;
});
const refundAtProvider = (_secret: string, t: string, c: number) => {
  assert.equal(t, txn);
  assert.equal(c, quote.total_egp * 100);
  calls++;
  providerEntered();
  return delayResponse;
};
const submit = async (db: typeof buyer) => {
  const { session } = await data(
    db.auth.getSession(),
    "Authenticated refund session",
  );
  return handleFullRefund(
    new Request(api.origin + "/fixture/refund", {
      method: "POST",
      headers: { Authorization: "Bearer " + session!.access_token },
      body: JSON.stringify({
        orderId: id,
        reason: "Order cancelled after an item became unavailable",
      }),
    }),
    { getEnv: (key) => env[key], createClient, refundAtProvider },
  );
};
assert.equal((await submit(buyer)).status, 403);
assert.equal((await submit(admin)).status, 403);
const factor = await data(
  admin.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Synthetic refund approval",
  }),
  "Enroll refund fixture authenticator",
);
const base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const bits = [...factor.totp.secret].map((c) =>
  base32.indexOf(c).toString(2).padStart(5, "0")
).join("");
const key = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
const count = Buffer.alloc(8);
count.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
const digest = createHmac("sha1", key).update(count).digest();
const code = String(
  (digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fffffff) % 1000000,
).padStart(6, "0");
const challenge = await data(
  admin.auth.mfa.challenge({ factorId: factor.id }),
  "Challenge refund fixture authenticator",
);
await data(
  admin.auth.mfa.verify({
    factorId: factor.id,
    challengeId: challenge.id,
    code,
  }),
  "Verify refund fixture authenticator",
);
const first = submit(admin);
await Promise.race([
  called,
  first.then(async (response) => {
    throw Error(
      "Provider not reached: " + response.status + " " +
        (await response.json()).error,
    );
  }),
]);
assert.equal((await recovery()).refund_status, "processing");
assert.equal((await submit(admin)).status, 409);
assert.equal(calls, 1);
resolveProvider(
  Response.json({
    id: reference,
    success: true,
    pending: false,
    is_refund: true,
    amount_cents: quote.total_egp * 100,
    currency: "EGP",
  }),
);
assert.equal((await first).status, 200); // lose the body, then read the signed customer status
assert.equal((await recovery()).refund_status, "refunded");
assert.equal((await (await submit(admin)).json()).alreadyRefunded, true);
assert.equal(calls, 1);
const ledger = await data(
  service.from("order_refunds").select(
    "id,status,amount_egp,actor_id,provider_ref",
  ).eq("order_id", id),
  "Refund ledger",
);
assert.equal(ledger.length, 1);
assert.equal(ledger[0].amount_egp, quote.total_egp);
assert.equal(ledger[0].provider_ref, reference);
assert.equal(ledger[0].actor_id, config.accounts.refund_admin.id);
assert.equal(ledger[0].status, "succeeded");
assert.equal(
  await data(
    service.rpc("finalize_full_card_refund", {
      p_refund_id: ledger[0].id,
      p_provider_ref: reference,
      p_provider_detail: null,
    }),
    "Replay provider settlement",
  ),
  id,
);
// The original capture and an older unsuccessful attempt may be replayed after settlement.
assert.equal((await capture()).status, 200);
const lateFailure = { ...obj, id: randomUUID(), success: false };
const lateSignature = createHmac("sha512", secret).update(
  buildHmacString(lateFailure),
).digest("hex");
const replay = await handlePaymobWebhook(
  new Request(api.origin + "/fixture/capture?hmac=" + lateSignature, {
    method: "POST",
    body: JSON.stringify({ obj: lateFailure }),
  }),
  {
    getEnv: (k) => env[k],
    createAdmin: () => service,
    sendPush: () => {
      captureNotices++;
    },
  },
);
assert.equal(replay.status, 200);
assert.equal(captureNotices, 1);
const originalCapture = await data(
  service.from("payment_attempts").select("status,provider_txn_id").eq(
    "order_id",
    id,
  ).single(),
  "Read original capture",
);
assert.equal(originalCapture.status, "paid");
assert.equal(originalCapture.provider_txn_id, txn);
const messages = await data(
  service.from("push_messages").select("route,recipient_user_ids").eq(
    "event",
    "order_refunded",
  ).eq("order_id", id),
  "Refund notification",
);
assert.equal(messages.length, 1);
assert.deepEqual(messages[0].recipient_user_ids, [
  config.accounts.customer_en.id,
]);
assert.equal(messages[0].route, "/order/" + id);
const saved = await order();
assert.equal(saved.payment_status, "refunded");
assert.equal(saved.status, "cancelled");
assert.equal(saved.total_egp, quote.total_egp);
console.log(
  JSON.stringify({
    orderId: id,
    launchGate: "cash_only",
    capture: "simulated_signed_webhook",
    refundProvider: "in_process",
    providerCalls: calls,
    refundClaims: ledger.length,
    refundNotifications: messages.length,
    payment: saved.payment_status,
    order: saved.status,
  }),
);
