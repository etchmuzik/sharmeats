import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ServiceSettings } from '@/lib/serviceHours';
import { ServiceHours } from './ServiceHours';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
let data: ServiceSettings;
const write = vi.fn();
let offline = false;

beforeEach(() => {
  data = { restaurant_id: 'coral', weekly_hours: null, revision: 0, paused_until: null, timezone: 'Africa/Cairo' };
  offline = false;
  write.mockReset();
  rpc.mockReset().mockImplementation(async (name, args) => {
    if (name === 'get_restaurant_availability') return { data: [{ restaurant_id: 'coral', is_open: true, reason: 'open', evaluated_at: new Date().toISOString() }] };
    if (name === 'get_restaurant_service_settings') {
      if (offline) throw new Error('Offline');
      return { data: structuredClone(data) };
    }
    if (name === 'set_restaurant_service_settings') return write(args);
    throw new Error(name);
  });
});

async function openHours(editable = true) {
  render(<ServiceHours restaurantId="coral" manualOpen editable={editable} />);
  const summary = (await screen.findByText('Accepting orders')).closest('summary')!;
  fireEvent.click(summary);
}

it('keeps split shifts while editing and verifies a committed schedule after the response is lost', async () => {
  write.mockImplementation(async args => {
    data = { ...data, weekly_hours: args.p_weekly_hours, revision: 1 };
    throw new Error('Response lost');
  });
  await openHours();
  const useHours = await screen.findByLabelText('Use weekly service hours');
  fireEvent.click(useHours);
  fireEvent.click(screen.getByRole('button', { name: 'Add period' }));
  fireEvent.change(screen.getByLabelText('Opening time'), { target: { value: '09:00' } });
  fireEvent.change(screen.getByLabelText('Closing time'), { target: { value: '13:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add period' }));
  fireEvent.change(screen.getAllByLabelText('Opening time')[1], { target: { value: '18:00' } });
  fireEvent.change(screen.getAllByLabelText('Closing time')[1], { target: { value: '02:00' } });
  fireEvent.click(useHours);
  fireEvent.click(useHours);
  expect(screen.getByText('Closes the following day')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '1' } });
  expect(screen.getByText(/previous day’s shift/)).toHaveTextContent('02:00');
  expect(screen.queryByText('Closed on this day')).toBeNull();
  const save = screen.getByRole('button', { name: 'Save hours' });
  fireEvent.click(save);
  fireEvent.click(save);
  await screen.findByText('Saved settings verified.');
  expect(write).toHaveBeenCalledExactlyOnceWith({ p_restaurant_id: 'coral', p_expected_revision: 0, p_paused_until: null, p_weekly_hours: [
    { weekday: 0, opens_at: '09:00', closes_at: '13:00' }, { weekday: 0, opens_at: '18:00', closes_at: '02:00' },
  ] });
});

it('checks a pending pause without repeating the save after reconnect', async () => {
  write.mockImplementation(async args => {
    data = { ...data, paused_until: args.p_paused_until, revision: 1 };
    offline = true;
    throw new Error('Offline after commit');
  });
  await openHours();
  fireEvent.click(await screen.findByRole('button', { name: 'Pause 15 min' }));
  const check = await screen.findByRole('button', { name: 'Check saved settings' });
  expect(screen.getByRole('button', { name: 'Pause 30 min' })).toBeDisabled();
  offline = false;
  fireEvent.click(check);
  await screen.findByText('Saved settings verified.');
  expect(screen.getByRole('button', { name: 'End timed pause' })).toBeVisible();
  expect(write).toHaveBeenCalledTimes(1);
});

it('shows the recorded schedule after a concurrent manager edit', async () => {
  write.mockImplementation(async () => {
    data = { ...data, revision: 1, weekly_hours: [{ weekday: 0, opens_at: '10:00', closes_at: '20:00' }] };
    return { error: { message: 'SERVICE_SETTINGS_CHANGED' } };
  });
  await openHours();
  fireEvent.click(await screen.findByLabelText('Use weekly service hours'));
  fireEvent.click(screen.getByRole('button', { name: 'Save · closed all week' }));
  await screen.findByText(/Another change was saved/);
  expect(screen.getByLabelText('Closing time')).toHaveValue('20:00');
  expect(write).toHaveBeenCalledTimes(1);
});

it('allows read-only staff to see availability without requesting manager settings', async () => {
  await openHours(false);
  await waitFor(() => expect(screen.getByText('Accepting orders')).toBeVisible());
  expect(screen.queryByRole('button', { name: 'Pause 15 min' })).toBeNull();
  expect(rpc.mock.calls.every(([name]) => name === 'get_restaurant_availability')).toBe(true);
});
