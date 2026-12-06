// Supabase Edge Function — Auth "Send SMS" hook (phone sign-in codes on WhatsApp via Kapso).
//
// Supabase Auth calls this without a user JWT, so deploy it with --no-verify-jwt.
// Every call is authenticated by its Standard Webhooks signature instead; see handler.ts.

import { handleSendSms } from "./handler.ts";

Deno.serve((req) =>
  handleSendSms(req, {
    getEnv: Deno.env.get.bind(Deno.env),
    fetch: (input, init) => fetch(input, init),
    log: (line) => console.error(line),
  })
);
