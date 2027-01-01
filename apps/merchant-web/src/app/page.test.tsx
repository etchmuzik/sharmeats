import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from './MerchantLanguage';
import DashboardPage from './page';

const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ auth }) }));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(location.search) }));

it('offers an Arabic retry after a thrown startup error and rechecks the session automatically on reconnect', async () => {
  localStorage.setItem('sharmeats.merchant.language', 'ar');
  let rejectFirst!: (error: Error) => void;
  auth.getSession.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockResolvedValueOnce({ data: { session: null }, error: null });
  try {
    render(<MerchantLanguageProvider><DashboardPage /></MerchantLanguageProvider>);
    expect(await screen.findByLabelText('جارٍ تحميل لوحة الطلبات')).toHaveAttribute('dir', 'rtl');
    await act(async () => rejectFirst(new Error('Connection reset')));
    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل لوحة الطلبات' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeEnabled();
    expect(screen.getByRole('main')).toHaveAttribute('dir', 'rtl');
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledExactlyOnceWith('/login'));
    expect(auth.getSession).toHaveBeenCalledTimes(2);
  } finally { localStorage.removeItem('sharmeats.merchant.language'); }
});
