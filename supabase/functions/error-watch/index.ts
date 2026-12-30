import { createClient } from "jsr:@supabase/supabase-js@2";
import { appErrors, QUERY, type SentryIssue } from "./rules.ts";

// Called every 5 minutes by private.tick_error_watch(). Reads the last 24 hours
// of Sharm Eats problems from Sentry and hands the serious ones to the database,
// which decides what is new and puts it in the Telegram feed.
//
// SENTRY_READ_TOKEN: a Sentry token that can only read (org, project, event).
// Until it is set this does nothing.

const ISSUES = "https://de.sentry.io/api/0/organizations/beyond-mngmt/issues/";
const PROJECTS = [
  "4511775703171152", // sharmeats-customer
  "4511775709397072", // sharmeats-driver
  "4511775715098704", // sharmeats-restaurant
  "4512522295443536", // sharmeats-merchant-web
  "4512522277224528", // sharmeats-admin-web
];

function sameSecret(left: string, right: string) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** The problems, or null when Sentry could not be read. */
async function readSentry(token: string): Promise<SentryIssue[] | null> {
  const url = new URL(ISSUES);
  for (const project of PROJECTS) url.searchParams.append("project", project);
  url.searchParams.set("query", QUERY);
  url.searchParams.set("statsPeriod", "24h");
  url.searchParams.set("sort", "date");
  url.searchParams.set("limit", "100");
  try {
    const answer = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const body = answer.ok ? await answer.json() : null;
    if (Array.isArray(body)) return body as SentryIssue[];
    console.error(`error-watch: Sentry answered ${answer.status}`);
  } catch (error: unknown) {
    console.error(`error-watch: Sentry unreachable (${error instanceof Error ? error.name : "unknown"})`);
  }
  return null;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const expected = Deno.env.get("PUSH_INTERNAL_SECRET");
  if (!expected) return new Response(null, { status: 503 });
  if (!sameSecret(request.headers.get("x-internal-secret") ?? "", expected)) {
    return new Response(null, { status: 401 });
  }
  const token = Deno.env.get("SENTRY_READ_TOKEN")?.trim();
  if (!token) return Response.json({ configured: false });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return new Response(null, { status: 503 });

  const issues = await readSentry(token);
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const report = await admin.rpc("error_watch_report", { p_errors: issues && appErrors(issues) });
  if (report.error) return Response.json({ error: "report_failed" }, { status: 503 });
  return Response.json({ configured: true, read: issues?.length ?? null, told: report.data });
});
