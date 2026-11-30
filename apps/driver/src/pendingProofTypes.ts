export interface ProofCapture {
  uri: string;
  mime?: string | null;
  size?: number | null;
  capturedAt: number;
}

export interface PendingProof {
  orderId: string;
  uri: string;
  mime: string;
  size: number;
  capturedAt: number;
}

export const proofRetentionMs = 7 * 24 * 60 * 60 * 1000;

export function checkProofOwner(profileId: string, orderId?: string): void {
  // Production IDs are UUIDs. A filename component may never contain a path
  // separator, escape sequence or dot.
  if (![profileId, ...(orderId === undefined ? [] : [orderId])].every(id => /^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
    throw new Error('Invalid proof owner or order');
  }
}

export function checkCaptureTime(capturedAt: number): void {
  if (!Number.isSafeInteger(capturedAt) || capturedAt <= Date.now() - proofRetentionMs || capturedAt > Date.now()) {
    throw new Error('Invalid or expired capture timestamp');
  }
}
