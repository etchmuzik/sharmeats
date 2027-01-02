// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PartnerInquiries from './page';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn(), level = vi.fn();
  const router = { replace: vi.fn() };
  const client = { rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'boss' } } }, error: null }), mfa: { getAuthenticatorAssuranceLevel: level } },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'admin', display_name: 'Boss' }, error: null }) }) }) }) };
  return { rpc, level, router, client };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));
const row = { id: 'i1', kind: 'grocery', contact_name: 'Test Person', phone: '+201000000000', area: 'old_market', status: 'new', created_at: '2026-12-30T12:00:00Z', same_number: 1 };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.level.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === 'admin_partner_inquiries_page' ? { total: 1, waiting: 1, items: [row] } : null, error: null }));
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/partner-inquiries/'); });

it('shows who to call and marks them contacted', async () => {
  render(<PartnerInquiries />);
  expect(await screen.findByText('Supermarket or grocery · old market')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('tel:+201000000000');
  expect(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')).toContain('wa.me/201000000000');
  expect(decodeURIComponent(screen.getByRole('link', { name: 'WhatsApp' }).getAttribute('href')!)).not.toContain('health certificate');
  fireEvent.click(screen.getByRole('button', { name: 'Mark contacted' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_set_partner_inquiry', { p_id: 'i1', p_status: 'contacted' }));
  expect(await screen.findByText('Test Person: contacted.')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show closed ones' }));
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('admin_partner_inquiries_page', { p_include_closed: true, p_page: 0 }));
});

it('reads nothing without the authenticator code, and does not call a failure an empty list', async () => {
  mocks.level.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
  render(<PartnerInquiries />);
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalled());
  expect(mocks.rpc).not.toHaveBeenCalled();
  cleanup();
  mocks.level.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  mocks.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
  render(<PartnerInquiries />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('Nobody is waiting for a call.')).toBeNull();
});

it('tells a cook that papers come before the first job, not before applying', async () => {
  mocks.rpc.mockResolvedValue({ data: { total: 1, waiting: 1, items: [{ ...row, kind: 'home_cook' }] }, error: null });
  render(<PartnerInquiries />);
  const text = decodeURIComponent((await screen.findByRole('link', { name: 'WhatsApp' })).getAttribute('href')!);
  expect(text).toContain('No papers now. Before your first job');
  expect(text).toContain('الشهادة الصحية');
});

it('keeps the full waiting total on a page of contacted inquiries', async () => {
  window.history.replaceState(null, '', '/partner-inquiries/?page=9');
  mocks.rpc.mockResolvedValue({ data: { total: 201, waiting: 1, items: [{ ...row, status: 'contacted' }] }, error: null });
  render(<PartnerInquiries />);
  expect(await screen.findByText('1 waiting for a call')).toBeTruthy();
  expect(screen.getByText(/201–201 of 201/)).toBeTruthy();
  expect(screen.queryByText('Nobody is waiting for a call.')).toBeNull();
});
