export type CashReason = 'hand_in' | 'adjustment';
export type CashEntry = { id: string; amount: number };

export function cashEntryKey(operatorId: string, driverId: string, reason: CashReason): string {
  return `sharmeats:cash:v1:${operatorId}:${driverId}:${reason}`;
}

// Save the identity before sending. Keep it across reloads and lost responses.
export function pendingCashEntry(storage: Storage, key: string): CashEntry | null {
  const saved = storage.getItem(key);
  if (saved === null) return null;
  const entry = JSON.parse(saved) as CashEntry;
  if (typeof entry.id !== 'string' || !Number.isSafeInteger(entry.amount)) {
    throw new Error('Invalid pending cash entry');
  }
  return entry;
}

export function saveCashEntry(storage: Storage, key: string, amount: number): CashEntry {
  const entry = { id: crypto.randomUUID(), amount };
  storage.setItem(key, JSON.stringify(entry));
  return entry;
}
