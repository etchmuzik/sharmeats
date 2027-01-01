// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PickupPayout } from './PickupPayout';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));
afterEach(() => { cleanup(); rpc.mockReset(); vi.restoreAllMocks(); });

function openForm() {
  const onSaved = vi.fn();
  const app = render(<PickupPayout restaurantId="one" label="Mart · Nabq" onSaved={onSaved} />);
  fireEvent.click(screen.getByText('Add company payout details'));
  fireEvent.change(screen.getByLabelText('Company account holder'), { target: { value: '  Test Company ' } });
  fireEvent.change(screen.getByLabelText('Payout method'), { target: { value: 'wallet' } });
  fireEvent.change(screen.getByLabelText('Wallet mobile'), { target: { value: '01000001234' } });
  return { app, onSaved };
}

it('asks for the specific branch, masks the account and refreshes only on success', async () => {
  const { onSaved } = openForm();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  rpc.mockResolvedValue({ error: null });
  const submit = screen.getByText('Save company account');
  fireEvent.click(submit);
  expect(rpc).not.toHaveBeenCalled();
  expect(confirm.mock.calls[0][0]).toContain('Mart · Nabq');
  expect(confirm.mock.calls[0][0]).toContain('1234');
  expect(confirm.mock.calls[0][0]).not.toContain('01000001234');
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(rpc).toHaveBeenCalledWith('admin_set_store_pickup_payee', {
    p_restaurant_id: 'one', p_holder: 'Test Company', p_wallet: '01000001234', p_iban: null, p_bank_name: null,
  });
  expect(screen.queryByLabelText('Wallet mobile')).toBeNull();
});

it('drops stale wallet values and never shows server details on failure', async () => {
  const { onSaved } = openForm();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  rpc.mockResolvedValue({ error: { message: 'sensitive error' } });
  const iban = 'EG' + '0'.repeat(27);
  fireEvent.change(screen.getByLabelText('Payout method'), { target: { value: 'bank' } });
  fireEvent.change(screen.getByLabelText('Bank name'), { target: { value: 'Example Bank' } });
  fireEvent.change(screen.getByLabelText('Egyptian IBAN'), { target: { value: iban } });
  fireEvent.click(screen.getByText('Save company account'));
  expect((await screen.findByRole('alert')).textContent).not.toContain('sensitive');
  expect(onSaved).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith('admin_set_store_pickup_payee', {
    p_restaurant_id: 'one', p_holder: 'Test Company', p_wallet: null, p_iban: iban, p_bank_name: 'Example Bank',
  });
});

it('clears account inputs when changing pickup sites', () => {
  const { app, onSaved } = openForm();
  app.rerender(<PickupPayout restaurantId="two" label="Mart · Naama" onSaved={onSaved} />);
  expect((screen.getByLabelText('Company account holder') as HTMLInputElement).value).toBe('');
  expect(screen.queryByLabelText('Wallet mobile')).toBeNull();
});
