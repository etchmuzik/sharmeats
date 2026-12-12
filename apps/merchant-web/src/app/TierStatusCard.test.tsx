import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TierStatusCard } from './TierStatusCard';

vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    rpc: vi.fn().mockResolvedValue({
      data: [{ restaurant_id: 'other', tier: 'gold', commission_pct: 14 }, { restaurant_id: 'cafe', tier: 'silver', orders_rolling_90d: 62, commission_pct: 11.0, featured: false }],
      error: null,
    }),
  }),
}));

describe('TierStatusCard', () => {
  it('renders the fetched tier status', async () => {
    render(<TierStatusCard restaurantId="cafe" />);
    await waitFor(() => screen.getByText(/silver/i));
    expect(screen.getByText(/62/)).toBeInTheDocument();
    expect(screen.getByText(/11(\.0)?%/)).toBeInTheDocument();
  });
});

it('does not substitute a different restaurant when the requested tier is missing', async () => {
  render(<TierStatusCard restaurantId="unlinked" />);
  await waitFor(() => expect(screen.queryByText('Loading tier…')).toBeNull());
  expect(screen.queryByText(/silver|gold/i)).toBeNull();
});
