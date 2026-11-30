// Moving between queue columns remounts a ticket. Keep its ID until the cook can
// see the decision, including when the original request lost its response.
const prefix = 'sharmeats.pending-kitchen-request.';
const pendingInTab = new Set<string>();

export function needsItemRequestReadback(orderId: string): boolean {
  if (pendingInTab.has(orderId)) return true;
  try { return typeof window !== 'undefined' && window.sessionStorage.getItem(prefix + orderId) === '1'; }
  catch { return false; }
}

export function setItemRequestReadback(orderId: string, pending: boolean) {
  try {
    if (pending) window.sessionStorage.setItem(prefix + orderId, '1');
    else window.sessionStorage.removeItem(prefix + orderId);
    pendingInTab.delete(orderId);
  } catch {
    if (pending) pendingInTab.add(orderId);
    else pendingInTab.delete(orderId);
  }
}
