import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { Wizard } from './Wizard';

const zones = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    from: () => ({ select: () => ({ eq: zones }) }),
    auth: { signOut: vi.fn() },
  }),
}));
vi.mock('./MenuFiles', () => ({ MenuFiles: () => <p>Menu files box</p>, MenuSummary: () => <>Menu still to add</> }));
vi.mock('@/lib/onboarding', () => ({ applyAsRestaurant: apply }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

beforeEach(() => {
  localStorage.clear();
  zones.mockReset();
  apply.mockReset();
});

it('recovers a failed zone query, shows Arabic zone names and reaches review before submitting', async () => {
  zones.mockResolvedValueOnce({ data: null, error: { message: 'network' } })
    .mockResolvedValueOnce({ data: [{ id: 'hadaba', name_en: 'Hadaba', name_ar: 'الهضبة' }], error: null });
  render(<MerchantLanguageProvider><Wizard onSubmitted={vi.fn()} /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Restaurant name'), { target: { value: 'Fixture' } });
  fireEvent.change(screen.getByLabelText('Contact phone (+20…)'), { target: { value: '01000000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The areas could not be loaded');
  expect(screen.getByLabelText('Area')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload areas' }));
  await waitFor(() => expect(screen.getByRole('option', { name: 'Hadaba' })).toBeVisible());
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('option', { name: 'الهضبة' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'hadaba' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByText('Add your address, or put the pin on the map.')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '12 King Street' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mobile wallet' }));
  fireEvent.change(screen.getByLabelText('Wallet number (+20…)'), { target: { value: '01000000000' } });
  fireEvent.change(screen.getByLabelText('Account holder name'), { target: { value: 'Fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  // The menu step can be passed without sending anything.
  expect(screen.getByText('Menu files box')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
  expect(screen.getByRole('button', { name: 'Submit application' })).toBeVisible();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByText('Map pin still to add')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox'));
  apply.mockResolvedValueOnce('fixture-id');
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls[0][1]).toMatchObject({ zone: 'hadaba', address: '12 King Street', lat: null, lng: null, payoutMethod: 'wallet', payoutWallet: '01000000000' });
});

it('keeps a pasted Google Maps position through to the application', async () => {
  zones.mockResolvedValue({ data: [{ id: 'hadaba', name_en: 'Hadaba', name_ar: 'الهضبة' }], error: null });
  render(<MerchantLanguageProvider><Wizard onSubmitted={vi.fn()} /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Restaurant name'), { target: { value: 'Fixture' } });
  fireEvent.change(screen.getByLabelText('Contact phone (+20…)'), { target: { value: '01000000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('option', { name: 'Hadaba' });
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'hadaba' } });
  fireEvent.change(screen.getByLabelText('Or paste a Google Maps link'), { target: { value: '27.861, 34.301' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  expect(screen.getByText(/Pin set/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mobile wallet' }));
  fireEvent.change(screen.getByLabelText('Wallet number (+20…)'), { target: { value: '01000000000' } });
  fireEvent.change(screen.getByLabelText('Account holder name'), { target: { value: 'Fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
  expect(screen.getByText('Map pin set')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox'));
  apply.mockResolvedValueOnce('fixture-id');
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls[0][1]).toMatchObject({ lat: 27.861, lng: 34.301 });
});

it('sends the application now and leaves the payout details for later', async () => {
  zones.mockResolvedValue({ data: [{ id: 'hadaba', name_en: 'Hadaba', name_ar: 'الهضبة' }], error: null });
  render(<MerchantLanguageProvider><Wizard onSubmitted={vi.fn()} /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Restaurant name'), { target: { value: 'Fixture' } });
  fireEvent.change(screen.getByLabelText('Contact phone (+20…)'), { target: { value: '01000000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('option', { name: 'Hadaba' });
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'hadaba' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '12 King Street' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.change(screen.getByLabelText('Account holder name'), { target: { value: 'Half typed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add later' }));
  expect(screen.queryByLabelText('Account holder name')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
  fireEvent.click(screen.getByRole('checkbox'));
  apply.mockResolvedValueOnce('fixture-id');
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls[0][1]).toMatchObject({ payoutMethod: '', payoutHolder: '', payoutWallet: '', payoutIban: '', payoutBankName: '' });
});
