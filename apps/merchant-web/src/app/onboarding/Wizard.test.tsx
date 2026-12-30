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
  expect(await screen.findByRole('alert')).toHaveTextContent('No delivery zones could be loaded');
  expect(screen.getByLabelText('Delivery zone')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload delivery zones' }));
  await waitFor(() => expect(screen.getByRole('option', { name: 'Hadaba' })).toBeVisible());
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('option', { name: 'الهضبة' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  fireEvent.change(screen.getByLabelText('Delivery zone'), { target: { value: 'hadaba' } });
  fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '27.91' } });
  fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '34.33' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mobile wallet' }));
  fireEvent.change(screen.getByLabelText('Wallet number (+20…)'), { target: { value: '01000000000' } });
  fireEvent.change(screen.getByLabelText('Account holder name'), { target: { value: 'Fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByRole('button', { name: 'Submit application' })).toBeVisible();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  apply.mockResolvedValueOnce('fixture-id');
  fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  expect(apply.mock.calls[0][1]).toMatchObject({ zone: 'hadaba', payoutMethod: 'wallet', payoutWallet: '01000000000' });
});
