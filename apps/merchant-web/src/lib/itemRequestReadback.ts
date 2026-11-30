// A reload can happen after the service commits a kitchen request but before the
// browser receives its reply. Persist only the ticket needing confirmation.
const prefix = 'sharmeats.pending-kitchen-request.';

export function needsItemRequestReadback(orderId: string): boolean {
  try { return typeof window !== 'undefined' && window.sessionStorage.getItem(prefix + orderId) === '1'; }
  catch { return false; }
}

export function setItemRequestReadback(orderId: string, pending: boolean) {
  try {
    if (pending) window.sessionStorage.setItem(prefix + orderId, '1');
    else window.sessionStorage.removeItem(prefix + orderId);
  } catch { /* The active ticket still holds its in-memory state. */ }
}
