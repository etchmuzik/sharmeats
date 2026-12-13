export const languages = [
  { value: '', label: 'All languages' },
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'Arabic' },
  { value: 'ru', label: 'Russian' },
  { value: 'it', label: 'Italian' },
  { value: 'de', label: 'German' },
];

export const destinations = [
  { value: '/', label: 'Home' },
  { value: '/browse', label: 'Browse' },
  { value: '/saved', label: 'Saved' },
  { value: '/rewards', label: 'Rewards' },
];

export const exclusions = [
  ['suppressed_no_consent', 'No marketing consent'],
  ['suppressed_quiet_hours', 'Quiet hours'],
  ['suppressed_active_order', 'Active order'],
  ['suppressed_cap', 'Weekly limit reached'],
  ['suppressed_holdout', 'Control group'],
  ['suppressed_no_token', 'No eligible device or destination'],
] as const;

type Exclusions = Record<(typeof exclusions)[number][0], number>;
export type CampaignResult = Exclusions & {
  campaign_id: string | null;
  segment_size: number;
  recipients: number;
  dry_run: boolean;
};

export type Restaurant = { id: string; name: string };

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export function destinationName(route: string, restaurants: Restaurant[]): string | undefined {
  return destinations.find(d => d.value === route)?.label ??
    restaurants.find(r => uuid.test(r.id) && route === '/restaurant/' + r.id)?.name;
}

export function excludedCount(result: CampaignResult) {
  return exclusions.reduce((total, [key]) => total + result[key], 0);
}

/** Never treat an empty, stale or partially upgraded RPC response as a
 * successful send. Unconfigured transport can return zero despite eligibility. */
export function campaignResult(data: unknown, preview: boolean): CampaignResult {
  const raw = Array.isArray(data) ? data.length === 1 ? data[0] : null : data;
  const row = raw as CampaignResult | null;
  if (!row || row.dry_run !== preview ||
      (preview ? row.campaign_id !== null : !row.campaign_id) ||
      ![row.recipients, row.segment_size, ...exclusions.map(([key]) => row[key])]
        .every(count => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error('INVALID_CAMPAIGN_RESULT');
  }
  const available = row.segment_size - excludedCount(row);
  if (available < 0 || (row.recipients !== available && (preview || row.recipients !== 0))) {
    throw new Error('INVALID_CAMPAIGN_RESULT');
  }
  return row;
}
