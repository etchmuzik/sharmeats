import { createClient } from "jsr:@supabase/supabase-js@2";
import { compose, type Job } from "./reply.ts";

// Called by private.tick_support_assistant() only, and only while
// platform_settings.support_assistant_enabled is true. The database checks the
// switch again before it hands out work and before it stores a reply.

function sameSecret(left: string, right: string) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const expected = Deno.env.get("PUSH_INTERNAL_SECRET");
  if (!expected) return new Response(null, { status: 503 });
  if (!sameSecret(request.headers.get("x-internal-secret") ?? "", expected)) {
    return new Response(null, { status: 401 });
  }
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return new Response(null, { status: 503 });
  const admin = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const result = await admin.rpc("support_assistant_claim", { p_limit: 12 });
  if (result.error) {
    return Response.json({ error: "claim_failed" }, { status: 503 });
  }
  const counts = { completed: 0, failed: 0, skipped: 0 };
  for (const job of (result.data ?? []) as Job[]) {
    // No customer data in logs or the response. An expired lease is retried.
    const reply = compose(job);
    const completion = await admin.rpc("support_assistant_finish", {
      p_message: job.message_id,
      p_lease: job.lease_token,
      p_body: reply.body,
      p_action: reply.action,
    });
    if (completion.error) counts.failed++;
    else if (completion.data === true) counts.completed++;
    else counts.skipped++;
  }
  return Response.json(counts, { status: counts.failed ? 503 : 200 });
});
