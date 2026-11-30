import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { HandoffRequest } from './HandoffRequest';
import { LanguageSwitch, MerchantLanguageProvider } from './MerchantLanguage';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));

it('reads the server receipt after a lost acknowledgment and does not send another reply', async () => {
  const issue = { id: 'hold', kind: 'restaurant_closed', status: 'awaiting_response', response: null,
    deadline_at: '2026-11-30T14:00:00Z', actions: ['available', 'need_help'] };
  let received = false;
  rpc.mockImplementation(async (name: string) => {
    if (name === 'get_order_handoff_issue') return { data: received
      ? { ...issue, status: 'contact_available', response: 'available', actions: [] } : issue, error: null };
    received = true;
    throw new Error('Reply saved, connection lost');
  });
  render(<MerchantLanguageProvider><LanguageSwitch/><HandoffRequest orderId="ticket" issueId="hold"/></MerchantLanguageProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Staff can meet the driver' }));
  expect(rpc).toHaveBeenCalledWith('respond_order_handoff_issue', { p_issue_id: 'hold', p_action: 'available' });
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Staff can meet the driver' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh request' }));
  await screen.findByText(/Driver notified/);
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('status')).toHaveTextContent('تم إبلاغ السائق');
  expect(rpc.mock.calls.filter(([name]) => name === 'respond_order_handoff_issue')).toHaveLength(1);
});
