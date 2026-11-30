import { expect, it } from 'vitest';
import { cashEntryKey, pendingCashEntry, saveCashEntry } from './cashEntry';

function testStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

it('keeps the same identity after a lost response and gives a later identical payment a new identity', () => {
  const storage = testStorage();
  const key = cashEntryKey('cashier-1', 'driver-1', 'hand_in');
  const first = saveCashEntry(storage, key, 20);
  expect(pendingCashEntry(storage, key)).toEqual(first);
  expect(pendingCashEntry(storage, cashEntryKey('cashier-2', 'driver-1', 'hand_in'))).toBeNull();
  expect(pendingCashEntry(storage, cashEntryKey('cashier-1', 'driver-1', 'adjustment'))).toBeNull();
  storage.removeItem(key);
  expect(saveCashEntry(storage, key, 20).id).not.toBe(first.id);
});

it('fails visibly when the saved cash action cannot be recovered', () => {
  const storage = testStorage();
  storage.setItem('receipt', '{"id":null}');
  expect(() => pendingCashEntry(storage, 'receipt')).toThrow();
});
