// The production adapter has a fixed Paymob endpoint. The acceptance fixture injects its own in-memory provider.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { handleFullRefund } from "./handler.ts";

Deno.serve((req) =>
  handleFullRefund(req, {
    createClient,
    getEnv: (name) => Deno.env.get(name),
    refundAtProvider: (secret, transaction, cents) =>
      fetch("https://accept.paymob.com/api/acceptance/void_refund/refund", {
        method: "POST",
        headers: {
          Authorization: `Token ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          transaction_id: transaction,
          amount_cents: cents,
        }),
        signal: AbortSignal.timeout(15_000),
      }),
  })
);
