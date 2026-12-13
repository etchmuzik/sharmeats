import type { RewardCode } from '../../lib/rewardCodes';
import type { RewardsHistoryEntry, RewardsStatus } from '../types';

const delay = <T>(value: T, ms = 40): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

const startingStatus: RewardsStatus = { tier: 'silver', pointsBalance: 340, pointsRolling12mo: 620 };
let status = { ...startingStatus };
let creditEgp = 50; // demo: a prior late-delivery credit

const starterHistory: RewardsHistoryEntry[] = [
  { id: 'h1', deltaPoints: 25, reason: 'order_earn', refOrderId: 'order-1', createdAt: Date.now() - 86400000 },
  { id: 'h2', deltaPoints: -100, reason: 'redeem', refOrderId: null, createdAt: Date.now() - 172800000 },
];

let history = [...starterHistory];
const issued = new Map<string, number>();
let serial = 0;

// Like the rest of the demo, codes are memory-only. Never carry one into
// another mock session, including a guest who inherits the same device.
export function resetDemoRewards() {
  status = { ...startingStatus };
  creditEgp = 50;
  history = [...starterHistory];
  issued.clear();
}

function mint(kind: 'LOY' | 'CR', valueEgp: number) {
  const code = kind + '-DEMO' + String(++serial).padStart(4, '0');
  issued.set(code, valueEgp);
  return delay(code);
}

export function mockRewardValue(code: string, subtotal: number) {
  return Math.max(0, Math.min(subtotal, issued.get(code.trim().toUpperCase()) ?? 0));
}

export function consumeMockReward(code: string) {
  issued.delete(code.trim().toUpperCase());
}

export const rewardsRepo = {
  async listCodes(): Promise<RewardCode[]> {
    return delay([...issued].map(([code, valueEgp]) => ({ code, valueEgp })));
  },
  async getStatus(): Promise<RewardsStatus> {
    return delay(status);
  },
  async listHistory(limit = 20): Promise<RewardsHistoryEntry[]> {
    return delay(history.slice(0, limit));
  },
  async redeem(points: number): Promise<string> {
    if (points == null || points <= 0) throw new Error('INVALID_POINTS');
    if (points > status.pointsBalance) throw new Error('INSUFFICIENT_POINTS');
    status = { ...status, pointsBalance: status.pointsBalance - points };
    history.unshift({ id: `h${history.length + 1}`, deltaPoints: -points, reason: 'redeem', refOrderId: null, createdAt: Date.now() });
    return mint('LOY', Math.max(1, Math.floor(points * 10 / 100)));
  },
  async getCreditBalanceEgp(): Promise<number> {
    return delay(creditEgp);
  },
  async redeemCredit(amountEgp: number): Promise<string> {
    if (amountEgp == null || amountEgp <= 0) throw new Error('INVALID_AMOUNT');
    if (amountEgp > creditEgp) throw new Error('INSUFFICIENT_CREDIT');
    creditEgp -= amountEgp;
    return mint('CR', amountEgp);
  },
};
