export interface RewardCode {
  code: string;
  valueEgp: number;
}

export function readRewardCodes(data: unknown): RewardCode[] {
  if (!Array.isArray(data)) throw new Error('INVALID_REWARDS_RESPONSE');
  const codes = new Map<string, RewardCode>();
  for (const row of data) {
    if (typeof row?.code !== 'string' || !/^(LOY|CR)-[A-Z0-9]{1,64}$/.test(row.code)
      || !Number.isSafeInteger(row.value_egp) || row.value_egp <= 0) continue;
    codes.set(row.code, {code: row.code, valueEgp: row.value_egp});
  }
  return [...codes.values()];
}

/** Short reference for receipts and checkout. The complete code stays available via Copy. */
export function rewardLabel(code: string) {
  return /^(?:LOY|CR|REF)-/i.test(code) ? code.split('-')[0] + '-…' + code.slice(-4) : code;
}
