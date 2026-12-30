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

// The same move must not throw away a request the cook is still filling in.
export interface ItemRequestDraft { line: number; choice: string }
const draftPrefix = 'sharmeats.item-request-draft.';

export function readItemRequestDraft(orderId: string): ItemRequestDraft | null {
  try {
    const draft = JSON.parse(window.sessionStorage.getItem(draftPrefix + orderId) ?? 'null');
    return Number.isInteger(draft?.line) && draft.line >= 0 && typeof draft.choice === 'string' ? draft : null;
  } catch { return null; }
}

export function saveItemRequestDraft(orderId: string, draft: ItemRequestDraft | null) {
  try {
    if (draft) window.sessionStorage.setItem(draftPrefix + orderId, JSON.stringify(draft));
    else window.sessionStorage.removeItem(draftPrefix + orderId);
  } catch { /* No storage: a moved ticket opens empty, as before. */ }
}
