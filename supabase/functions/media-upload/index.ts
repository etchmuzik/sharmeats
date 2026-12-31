// Supabase Edge Function: catalog photo uploads into the S3 media bucket.
//
// Deploy normally (JWT verified at the gateway): `supabase functions deploy media-upload`.
// Every call is checked again against Postgres with the caller's own JWT, so it stays
// safe even if it is ever deployed with --no-verify-jwt. Setup and the bucket layout
// are in docs/S3-MEDIA.md.

import { handleMediaUpload } from "./handler.ts";

Deno.serve((req) =>
  handleMediaUpload(req, {
    getEnv: Deno.env.get.bind(Deno.env),
    fetch: (input, init) => fetch(input, init),
    log: (line) => console.error(line),
  })
);
