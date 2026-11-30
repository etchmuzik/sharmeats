import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BusyPrep } from './BusyPrep';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), single: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => db }));
beforeEach(() => {
  const query = { select: () => query, eq: () => query, single: db.single };
  db.from.mockReturnValue(query);
  db.single.mockReset().mockResolvedValue({ data: { busy_until: null, busy_extra_minutes: 0 }, error: null });
  db.rpc.mockReset();
});
afterEach(() => vi.useRealTimers());

it('reads back the busy window after an ambiguous update before offering another change', async () => {
  render(<BusyPrep restaurantId="coral" editable />);
  const summary = await screen.findByText(/Kitchen prep time · Standard/);
  fireEvent.click(summary);
  db.rpc.mockResolvedValue({ error: { message: 'response lost' } });
  db.single.mockResolvedValue({ data: { busy_until: new Date(Date.now() + 3600000).toISOString(), busy_extra_minutes: 30 }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Add 30 min for one hour' }));
  await screen.findByText(/Kitchen prep time · Adding 30 min until/);
  expect(db.rpc).toHaveBeenCalledExactlyOnceWith('set_busy_mode', { p_restaurant_id: 'coral', p_extra_minutes: 30, p_duration_minutes: 60 });
  expect(screen.getByRole('alert')).toHaveTextContent('Change not confirmed');
  db.rpc.mockResolvedValue({ error: null });
  db.single.mockResolvedValue({ data: { busy_until: null, busy_extra_minutes: 0 }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Return to standard prep time now' }));
  await waitFor(() => expect(summary).toHaveTextContent('Standard prep time'));
  expect(db.rpc).toHaveBeenLastCalledWith('set_busy_mode', { p_restaurant_id: 'coral', p_extra_minutes: 0, p_duration_minutes: 60 });
});

it('shows a staff account the current window, then returns to standard at expiry without writing', async () => {
  vi.useFakeTimers();
  const end = new Date(Date.now() + 3000).toISOString();
  db.single.mockResolvedValue({ data: { busy_until: end, busy_extra_minutes: 15 }, error: null });
  await act(async () => { render(<BusyPrep restaurantId="coral" editable={false} />); });
  expect(screen.getByText(/Adding 15 min until/)).toBeInTheDocument();
  expect(screen.queryByText('Add 15 min for one hour')).not.toBeInTheDocument();
  await act(async () => vi.advanceTimersByTimeAsync(3100));
  expect(screen.getByText(/Standard prep time/)).toBeInTheDocument();
  expect(db.rpc).not.toHaveBeenCalled();
});
