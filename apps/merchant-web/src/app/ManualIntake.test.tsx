import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ManualIntake } from './ManualIntake';

const db = vi.hoisted(() => ({ from: vi.fn(), read: vi.fn(), write: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => db }));
const onConfirmed = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  db.from.mockReturnValue({
    select: () => ({ eq: () => ({ single: db.read }) }),
    update: (value: unknown) => ({ eq: () => ({ eq: (_column: string, before: boolean) => db.write(value, before) }) }),
  });
});

it('confirms a committed pause after a lost response and ignores a duplicate tap', async () => {
  db.read.mockResolvedValueOnce({ data: { is_open: true } }).mockResolvedValueOnce({ data: { is_open: false } });
  db.write.mockRejectedValue(new Error('Response lost after commit'));
  render(<ManualIntake restaurantId="coral" open editable onConfirmed={onConfirmed} />);
  const button = screen.getByRole('button', { name: 'Pause new orders' });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(false));
  expect(db.write).toHaveBeenCalledExactlyOnceWith({ is_open: false }, true);
  expect(screen.queryByText('Current intake needs verification.')).toBeNull();
});

it('recovers from a failed read with a status check and never repeats the write', async () => {
  db.read.mockResolvedValueOnce({ data: { is_open: true } }).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({ data: { is_open: false } });
  db.write.mockResolvedValue({});
  render(<ManualIntake restaurantId="coral" open editable onConfirmed={onConfirmed} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pause new orders' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check intake status' }));
  await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(false));
  expect(db.write).toHaveBeenCalledTimes(1);
});

it('shows the manual flag to read-only staff', () => {
  render(<ManualIntake restaurantId="coral" open={false} editable={false} onConfirmed={onConfirmed} />);
  expect(screen.getByText('Manually paused')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
  expect(db.from).not.toHaveBeenCalled();
});
