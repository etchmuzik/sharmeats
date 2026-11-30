// Exercises the real chat RPC, PostgreSQL dispatcher, edge handler and attempt settlement.
// The Expo POST is captured in this process. Deno permits network access only to local Supabase.
import assert from "node:assert/strict";
import { createClient } from "jsr:@supabase/supabase-js@2";

const config = await new Response(Deno.stdin.readable).json();
const api = new URL(config.url);
assert.equal(api.origin, "http://127.0.0.1:54321");
const orderId: string = config.orderId;
const token = (surface: string) => "ExpoPushToken[qa-chat-" + surface + "]";
const clients = Object.fromEntries(
  Object.entries(config.sessions).map((
    [role, jwt],
  ) => [
    role,
    createClient(api.origin, config.anon, {
      global: { headers: { Authorization: "Bearer " + jwt } },
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  ]),
);
const admin = createClient(api.origin, config.service, {
  auth: { persistSession: false, autoRefreshToken: false },
});
async function rpc(role: string, name: string, args: Record<string, unknown>) {
  const { data, error } = await clients[role].rpc(name, args);
  assert.equal(
    error?.code,
    undefined,
    role + " " + name + " " + (error?.code ?? ""),
  );
  return data;
}

for (
  const [role, surface, key, project] of [
    ["cook", "restaurant", "kitchen", "b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0"],
    [
      "cook",
      "customer",
      "kitchen-personal",
      "d3628b78-b35a-4d15-a48a-c12b9579b682",
    ],
    ["driver_b", "driver", "rider", "85b2822a-7672-4a68-b7af-364773c5500c"],
    [
      "customer_en",
      "customer",
      "sender",
      "d3628b78-b35a-4d15-a48a-c12b9579b682",
    ],
  ]
) {
  await rpc(role, "register_app_push_token", {
    p_token: token(key),
    p_platform: "ios",
    p_app_surface: surface,
    p_project_id: project,
  });
}
await rpc("driver_b", "set_notification_prefs", { p_transactional: false });
const messages = [];
for (const body of ["Private chat detail one", "Private chat detail two"]) {
  const message = await rpc("customer_en", "send_order_message", {
    p_order_id: orderId,
    p_body: body,
  });
  assert.equal(message.body, body);
  messages.push(message.id);
}
assert.notEqual(messages[0], messages[1]);
const capture = await new Deno.Command("psql", {
  args: [
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "-XAtq",
    "-v",
    "order_id=" + orderId,
    "-v",
    "first_id=" + messages[0],
    "-v",
    "second_id=" + messages[1],
    "-f",
    "scripts/qa/capture-order-chat-dispatch.sql",
  ],
  stderr: "inherit",
}).output();
assert.equal(capture.code, 0);
const envelopes: Array<
  {
    enqueuedMessageId: string;
    messageId: string;
    event: string;
    orderId: string;
    recipientUserIds: string[];
  }
> = JSON.parse(new TextDecoder().decode(capture.stdout).trim());
assert.equal(envelopes.length, 2);
const expectedIds = envelopes.map((e) => e.enqueuedMessageId).sort();
assert.notEqual(expectedIds[0], expectedIds[1]);
for (const e of envelopes) {
  assert.ok(
    e.messageId && e.messageId === e.enqueuedMessageId &&
      e.event === "new_message" && e.orderId === orderId,
  );
  assert.ok(!("body" in e) && !("title" in e));
  assert.ok(
    e.recipientUserIds.includes(config.ids.cook) &&
      e.recipientUserIds.includes(config.ids.driver_b),
  );
  assert.ok(!e.recipientUserIds.includes(config.ids.customer_en));
}

const secret = crypto.randomUUID();
Deno.env.set("SUPABASE_URL", api.origin);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", config.service);
Deno.env.set("PUSH_INTERNAL_SECRET", secret);
let handler: (req: Request) => Promise<Response>;
const descriptor = Object.getOwnPropertyDescriptor(Deno, "serve")!;
Object.defineProperty(Deno, "serve", {
  configurable: true,
  value: (fn: typeof handler) => {
    handler = fn;
  },
});
try {
  await import("../../supabase/functions/expo-push/index.ts");
} finally {
  Object.defineProperty(Deno, "serve", descriptor);
}

const realFetch = globalThis.fetch;
const sent: Array<
  {
    to: string;
    title: string;
    body: string;
    data: { messageId: string; orderId: string; event: string };
  }
> = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.href === "https://exp.host/--/api/v2/push/send") {
    const batch = await new Response(init?.body).json();
    sent.push(...batch);
    return Response.json({
      data: batch.map(() => ({ status: "ok", id: crypto.randomUUID() })),
    });
  }
  assert.equal(url.origin, api.origin);
  return realFetch(input, init);
};
try {
  for (const envelope of envelopes) {
    const deliver = () =>
      handler(
        new Request(api.origin + "/functions/v1/expo-push", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-internal-secret": secret,
          },
          body: JSON.stringify(envelope),
        }),
      );
    const pair = await Promise.all([deliver(), deliver()]);
    assert.ok(pair.every((r) => r.ok));
  }
} finally {
  globalThis.fetch = realFetch;
}

assert.deepEqual(sent.map((m) => m.data.messageId).sort(), expectedIds);
for (const notification of sent) {
  assert.equal(notification.to, token("kitchen"));
  assert.ok(notification.title && notification.body);
  assert.ok(!JSON.stringify(notification).includes("Private chat detail"));
  assert.deepEqual(Object.keys(notification.data).sort(), [
    "event",
    "messageId",
    "orderId",
  ]);
  assert.equal(notification.data.orderId, orderId);
  assert.equal(notification.data.event, "new_message");
}
const { data: attempts, error } = await admin.from("push_attempts")
  .select("message_id,status,attempt_no").in("message_id", expectedIds);
assert.equal(error?.code, undefined);
assert.deepEqual(attempts?.map((a) => a.message_id).sort(), expectedIds);
assert.ok(
  attempts?.every((a) => a.status === "expo_accepted" && a.attempt_no === 1),
);
console.log(
  JSON.stringify({
    sourceMessages: 2,
    distinctNotifications: 2,
    edgeInvocations: 4,
    simulatedProviderSends: sent.length,
    recipientSurface: "restaurant",
    optedOutRiderSkipped: true,
    privateChatTextExcluded: true,
    firstAttempts: attempts?.length,
  }),
);
