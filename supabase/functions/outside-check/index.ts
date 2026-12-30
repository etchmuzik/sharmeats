import { createClient } from "jsr:@supabase/supabase-js@2";

// What a watcher outside Supabase calls (Sentry's uptime monitor and
// .github/workflows/outside-watch.yml). Deploy with --no-verify-jwt: it takes no
// key, and answers only whether the database replies, its scheduled jobs run and
// Telegram accepts its alerts. 200 when all three hold, 503 when one does not.

const WATCHERS = new Set(["sentry", "github"]);

Deno.serve(async (request) => {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  const from = new URL(request.url).searchParams.get("from") ?? "";
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let state: { database: boolean; jobs?: boolean; alerts?: boolean } = { database: false };
  try {
    const { data, error } = await admin
      .rpc("outside_watch_ping", { p_from: WATCHERS.has(from) ? from : "" })
      .abortSignal(AbortSignal.timeout(10_000));
    if (!error && data) state = data;
  } catch { /* No answer in time is the answer. */ }
  const well = state.database && state.jobs !== false && state.alerts !== false;
  return Response.json(state, { status: well ? 200 : 503, headers: { "Cache-Control": "no-store" } });
});
