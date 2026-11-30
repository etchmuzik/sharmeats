interface FullRefundRequest {
  orderId: string;
  reason: string | null;
}

/**
 * Refunds move real money, so an admin role alone is insufficient. The caller's
 * token has already been validated with auth.getUser(); this predicate binds
 * that identity to Supabase's current authenticator assurance result.
 */
export function hasAdminRefundAuthority(
  role: string | null | undefined,
  currentLevel: string | null | undefined,
  nextLevel: string | null | undefined,
): boolean {
  return role === "admin" && currentLevel === "aal2" && nextLevel === "aal2";
}

export function parseFullRefundRequest(input: unknown): FullRefundRequest {
  if (!input || typeof input !== "object") throw new Error("ORDER_ID_REQUIRED");
  const body = input as Record<string, unknown>;
  if ("amountEgp" in body || "amountCents" in body) {
    throw new Error("FULL_REFUNDS_ONLY");
  }

  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  if (!orderId) throw new Error("ORDER_ID_REQUIRED");

  if (body.reason != null && typeof body.reason !== "string") {
    throw new Error("INVALID_REASON");
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length > 500) throw new Error("REASON_TOO_LONG");

  return { orderId, reason: reason || null };
}

/** An ambiguous result keeps the unique requested claim until reconciliation. */
export function classifyRefundResponse(
  httpStatus: number,
  payload: unknown,
  cents: number,
): {
  state: "confirmed" | "uncertain" | "rejected";
  reference: string | null;
} {
  const body = payload && typeof payload === "object"
    ? payload as Record<string, unknown>
    : {};
  const reference = (typeof body.id === "string" || typeof body.id === "number")
    ? String(body.id).trim() || null
    : null;
  const uncertain = { state: "uncertain" as const, reference };
  if (
    httpStatus >= 500 || [408, 409, 425, 429].includes(httpStatus) ||
    (body.pending != null && body.pending !== false)
  ) return uncertain;
  if (body.success === false && httpStatus >= 200 && httpStatus < 500) {
    return { state: "rejected", reference };
  }
  if (
    httpStatus < 200 || httpStatus >= 300 || body.success !== true ||
    !reference ||
    (body.amount_cents != null && Number(body.amount_cents) !== cents) ||
    (body.currency != null && body.currency !== "EGP") ||
    (body.is_refund != null && body.is_refund !== true)
  ) return uncertain;
  return { state: "confirmed", reference };
}
