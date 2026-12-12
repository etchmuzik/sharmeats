import { createClient } from "jsr:@supabase/supabase-js@2";
import { compose, type Job } from "./reply.ts";

function sameSecret(left: string, right: string) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function classify(signals: readonly string[]): Promise<string | null> {
  const key = Deno.env.get("SUPPORT_AI_OPENAI_KEY");
  const model = Deno.env.get("SUPPORT_AI_OPENAI_MODEL");
  if (!key || !model) return null;
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(4_000),
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_completion_tokens: 32,
      store: false,
      messages: [
        {
          role: "system",
          content:
            "Select one provided support category, or unknown if ambiguous. Guest enrollment takes priority over standard ordering; coverage takes priority over general checkout; an unrankable tie is unknown. Output just the category label.",
        },
        { role: "user", content: JSON.stringify(signals) },
      ],
    }),
  });
  if (!response.ok) return null;
  const value = (await response.json())?.choices?.[0]?.message?.content;
  return typeof value === "string" ? value.trim().toLowerCase() : null;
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
  const result = await admin.rpc("support_ai_claim", { p_limit: 12 });
  if (result.error) {
    return Response.json({ error: "claim_failed" }, { status: 503 });
  }
  const jobs = (result.data ?? []) as Job[];
  const modelEnabled = Deno.env.get("SUPPORT_AI_USE_MODEL") === "true";
  const counts = { completed: 0, failed: 0, skipped: 0 };
  for (const job of jobs) {
    try {
      const reply = await compose(job, modelEnabled ? classify : undefined);
      const completion = await admin.rpc("support_ai_finish", {
        p_message: job.message_id,
        p_lease: job.lease_token,
        p_body: reply.body,
        p_action: reply.action,
      });
      if (completion.error) counts.failed++;
      else if (completion.data === true) counts.completed++;
      else counts.skipped++;
    } catch {
      counts.failed++; // No customer data in logs or HTTP response. Lease expiry permits retry.
    }
  }
  return Response.json(counts, { status: counts.failed ? 503 : 200 });
});
