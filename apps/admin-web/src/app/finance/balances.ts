import { outstanding, type PaymentState } from '@/lib/settlement';
import type { SettlementStatus } from '@/lib/types';

type Statement = PaymentState & { status: SettlementStatus };

export function balances(rows: Statement[]) {
  let pay = 0, collect = 0, held = 0;
  for (const row of rows) {
    const amount = outstanding(row);
    if (amount === null) { held++; continue; }
    if (row.status === 'paid') continue;
    if (amount > 0) pay += amount;
    else collect -= amount;
  }
  return { pay, collect, held };
}

export function balanceLabel(row: Statement) {
  const amount = outstanding(row);
  if (amount === null) return 'Held for review';
  if (amount === 0 || row.status === 'paid') return 'No balance due';
  return (amount > 0 ? 'To pay' : 'To collect') + ' · ' + Math.abs(amount).toLocaleString('en-US') + ' EGP';
}
