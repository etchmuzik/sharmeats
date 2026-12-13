import { readRewardCodes, type RewardCode } from '../../lib/rewardCodes';
import { getSupabase } from './client';
import { rowToRewardsHistoryEntry, rowToRewardsStatus } from './mappers';
import type { RewardsHistoryEntry, RewardsStatus } from '../types';

export const rewardsRepoSupabase = {
  async listCodes(): Promise<RewardCode[] | null> {
    // No client-supplied owner and no direct promo_codes reads. Null denotes
    // a server still on the previous version. Manual entry stays available.
    const { data, error } = await getSupabase().rpc('my_reward_codes');
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error) throw error;
    return readRewardCodes(data);
  },

  async getStatus(): Promise<RewardsStatus> {
    const { data, error } = await getSupabase().rpc('my_loyalty_status');
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { tier: 'bronze', pointsBalance: 0, pointsRolling12mo: 0 };
    return rowToRewardsStatus(row);
  },

  async listHistory(limit = 20): Promise<RewardsHistoryEntry[]> {
    const { data, error } = await getSupabase().rpc('my_loyalty_history', { p_limit: limit });
    if (error) throw error;
    return (data ?? []).map(rowToRewardsHistoryEntry);
  },

  async redeem(points: number): Promise<string> {
    const { data, error } = await getSupabase().rpc('redeem_points', { p_points: points });
    if (error) throw error;
    if (typeof data !== 'string' || data.length === 0) throw new Error('Redeem failed');
    return data;
  },

  // Credit wallet (refunds, goodwill, and the automatic SLA late-credit — mig 062).
  async getCreditBalanceEgp(): Promise<number> {
    const { data, error } = await getSupabase().rpc('my_credit_balance');
    if (error) throw error;
    return typeof data === 'number' ? data : 0;
  },

  async redeemCredit(amountEgp: number): Promise<string> {
    const { data, error } = await getSupabase().rpc('redeem_credit', { p_amount_egp: amountEgp });
    if (error) throw error;
    if (typeof data !== 'string' || data.length === 0) throw new Error('Redeem failed');
    return data;
  },
};
