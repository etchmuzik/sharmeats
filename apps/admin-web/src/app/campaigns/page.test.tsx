// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CampaignsPage from './page';
import { campaignResult, destinationName, emptyAudienceReason } from './targeting';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn() },
  toast: vi.fn(), send: vi.fn(), history: vi.fn(), session: vi.fn(), role: vi.fn(), restaurantFilter: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../SignOutButton', () => ({ SignOutButton: () => null }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: mocks.session },
    from: (name: string) => ({
      select: () => ({
        eq: name === 'restaurants' ? mocks.restaurantFilter : () => ({ single: mocks.role }),
      }),
    }),
    rpc: (name: string, args: unknown) => name === 'recent_push_campaigns' ? mocks.history() : mocks.send(args),
  }),
}));

const venue = { id: '464d7767-2a21-4abb-8a78-08fea0d85568', name: 'Test Kitchen' };
const route = '/restaurant/' + venue.id;
const result = {
  campaign_id: null, dry_run: true, segment_size: 9, recipients: 3,
  suppressed_no_consent: 1, suppressed_quiet_hours: 1, suppressed_active_order: 1,
  suppressed_cap: 1, suppressed_holdout: 1, suppressed_no_token: 1,
};
const sent = { ...result, dry_run: false, campaign_id: 'campaign-1' };
const empty = {
  ...result, segment_size: 0, recipients: 0, suppressed_no_consent: 0, suppressed_quiet_hours: 0,
  suppressed_active_order: 0, suppressed_cap: 0, suppressed_holdout: 0, suppressed_no_token: 0,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ data: { session: { user: { id: 'admin' } } } });
  mocks.role.mockResolvedValue({ data: { role: 'admin' } });
  mocks.restaurantFilter.mockReturnValue({ order: async () => ({ data: [venue] }) });
  mocks.history.mockResolvedValue({ data: [] });
  mocks.send.mockResolvedValue({ data: [result] });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const preview = () => fireEvent.click(screen.getByRole('button', { name: 'Preview audience' }));
const sendButton = () => screen.getByRole('button', { name: 'Send push' }) as HTMLButtonElement;
const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function compose() {
  render(<CampaignsPage />);
  await screen.findByRole('option', { name: venue.name });
  edit('Title', 'A new menu');
  edit('Message', 'Browse the menu.');
}
async function checkReach() {
  preview();
  await screen.findByText('3 of 9 customers eligible');
}

it('limits the composer to admins and fetches no campaign data for other accounts', async () => {
  mocks.role.mockResolvedValue({ data: { role: 'dispatcher' } });
  render(<CampaignsPage />);
  expect(await screen.findByText('Admin only')).toBeTruthy();
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.restaurantFilter).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it('previews language and restaurant targeting, invalidates changed previews and confirms the final request', async () => {
  await compose();
  expect(mocks.restaurantFilter).toHaveBeenCalledWith('is_active', true);
  expect(sendButton().disabled).toBe(false);
  edit('Customer language', 'ar');
  edit('Open on tap', route);
  await checkReach();
  expect(mocks.send).toHaveBeenLastCalledWith(expect.objectContaining({
    p_dry_run: true, p_locale: 'ar', p_destination: route, p_idempotency_key: null,
  }));
  for (const reason of ['No marketing consent', 'Quiet hours', 'Weekly limit reached', 'Control group',
    'Active order', 'No eligible device or destination']) expect(screen.getByText(reason)).toBeTruthy();
  edit('Message', 'Edited message');
  expect(screen.queryByRole('status')).toBeNull();
  await checkReach();
  edit('Customer language', '');
  expect(screen.queryByRole('status')).toBeNull();
  await checkReach();
  edit('Open on tap', '/saved');
  expect(screen.queryByRole('status')).toBeNull();
  await checkReach();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(sendButton());
  expect(mocks.send).toHaveBeenCalledTimes(4);
  mocks.send.mockResolvedValueOnce({ data: [sent] });
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Queued for 3'), 'success'));
  expect(mocks.send).toHaveBeenLastCalledWith(expect.objectContaining({
    p_dry_run: false, p_locale: null, p_destination: '/saved', p_body: 'Edited message', p_idempotency_key: expect.any(String),
  }));
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
});

it('keeps the draft when eligibility changes between preview and send and never labels exclusions as opt-outs', async () => {
  mocks.history.mockResolvedValue({ data: [{ id: 'campaign', title: 'Old', body: 'Message', recipients: 1,
    segment: 'all', suppressed_count: 6, created_at: '2026-12-13T12:00:00Z', delivery_status: 'provider_accepted' }] });
  await compose();
  expect(screen.getByText('1 eligible · 6 excluded')).toBeTruthy();
  expect(screen.queryByText(/opted out/i)).toBeNull();
  await checkReach();
  mocks.send.mockResolvedValueOnce({ data: [{ ...sent, recipients: 0, suppressed_active_order: 4 }] });
  fireEvent.click(sendButton());
  await screen.findByText('No push was queued.');
  expect(sendButton().disabled).toBe(true);
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('A new menu');
  mocks.send.mockResolvedValueOnce({ data: [{ ...result, recipients: 0, suppressed_cap: 4 }] });
  preview();
  await screen.findByText('0 of 9 customers eligible');
  expect(sendButton().disabled).toBe(true);
});

it('preserves a failed draft and distinguishes unavailable transport from no eligible audience', async () => {
  await compose();
  await checkReach();
  mocks.send.mockResolvedValueOnce({ data: [{ ...sent, recipients: 0 }] });
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('configuration'), 'error'));
  expect(screen.queryByRole('status')).toBeNull();
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Browse the menu.');
});

it('explains zero overlap without reading tokens, confirming or sending', async () => {
  await compose();
  mocks.send.mockResolvedValueOnce({ data: [{
    ...empty, segment_size: 12, suppressed_no_consent: 9, suppressed_no_token: 3,
  }] });
  fireEvent.click(sendButton());
  await screen.findByText('0 of 12 customers eligible');
  expect(screen.getByText('3 customers opted in to offers. No account in this audience has both consent and an eligible device for this destination.')).toBeTruthy();
  expect(screen.getByText('Preview only. No push was queued.')).toBeTruthy();
  fireEvent.click(screen.getByText('Which devices qualify?'));
  expect(screen.getByText(/must also be able to view the restaurant/)).toBeTruthy();
  expect(screen.getByText(/Older registrations without an app label can still qualify/)).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  expect(window.confirm).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ p_dry_run: true }));
  edit('Customer language', 'en');
  expect(screen.queryByText('Which devices qualify?')).toBeNull();
});

it('does not infer that opted-in customers lack devices when other checks ran first', () => {
  const mixed = { ...empty, segment_size: 5, suppressed_no_consent: 2, suppressed_no_token: 1, suppressed_quiet_hours: 2 };
  expect(emptyAudienceReason(mixed)).toMatch(/^3 customers opted in to offers\. Each customer/);
  expect(emptyAudienceReason(result)).toBeNull();
  expect(emptyAudienceReason({ ...sent, recipients: 0 })).toBeNull();
});

it.each([
  ['suppressed_no_consent', 'Nobody in this audience opted in'],
  ['suppressed_no_token', '1 customer opted in to offers. No account'],
  ['suppressed_active_order', 'active orders'],
  ['suppressed_quiet_hours', 'quiet hours'],
  ['suppressed_cap', 'weekly limit'],
  ['suppressed_holdout', 'control group'],
])('explains %s for an otherwise empty audience', (key, message) => {
  expect(emptyAudienceReason({ ...empty, segment_size: 1, [key]: 1 })).toContain(message);
});

it('suggests checking filters when nobody matched the segment', () => {
  expect(emptyAudienceReason(empty)).toContain('audience and language filters');
});

it('allows a fresh preview after consent excludes everyone without confirming or sending', async () => {
  await compose();
  mocks.send.mockResolvedValueOnce({ data: [{ ...empty, segment_size: 1, suppressed_no_consent: 1 }] });
  preview();
  await screen.findByText('0 of 1 customer eligible');
  expect(screen.getByText(/Nobody in this audience opted in/)).toBeTruthy();
  expect(screen.queryByText('Which devices qualify?')).toBeNull();
  expect(sendButton().disabled).toBe(true);
  await checkReach();
  expect(screen.queryByText(/Nobody in this audience opted in/)).toBeNull();
  expect(sendButton().disabled).toBe(false);
  expect(window.confirm).not.toHaveBeenCalled();
  expect(mocks.send.mock.calls.map(([params]) => params.p_dry_run)).toEqual([true, true]);
});

it('checks ambiguous writes in history, reusing the same key for an explicit retry only', async () => {
  await compose();
  await checkReach();
  mocks.send.mockRejectedValueOnce(new Error('sensitive detail'));
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('status unknown'), 'error'));
  expect(mocks.send).toHaveBeenCalledTimes(2);
  const key = mocks.send.mock.calls[1][0].p_idempotency_key;
  await checkReach();
  mocks.send.mockRejectedValueOnce(new Error('offline'));
  mocks.history.mockResolvedValueOnce({ data: [{
    id: 'campaign', title: 'A new menu', body: 'Browse the menu.', recipients: 3, segment: 'all',
    created_at: '2026-12-13T12:00:00Z', idempotency_key: key, delivery_status: 'dispatched',
  }] });
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Campaign recorded'), 'info'));
  expect(mocks.send.mock.calls[3][0].p_idempotency_key).toBe(key);
  expect(mocks.send).toHaveBeenCalledTimes(4);
});

it('rejects unknown routes, unlisted restaurants and malformed or stale RPC responses', () => {
  expect(destinationName('/signin', [])).toBeUndefined();
  expect(destinationName(route, [])).toBeUndefined();
  expect(destinationName('/restaurant/../signin', [{ id: '../signin', name: 'unsafe' }])).toBeUndefined();
  expect(destinationName(route, [venue])).toBe(venue.name);
  for (const row of [[], [sent], null, { ...result, recipients: 4 }, { ...result, suppressed_holdout: null }]) {
    expect(() => campaignResult(row, true)).toThrow('INVALID_CAMPAIGN_RESULT');
  }
});

it('automatically previews direct sends and stops without confirmation when nobody is eligible', async () => {
  await compose();
  mocks.send.mockResolvedValueOnce({ data: [{ ...result, recipients: 0, suppressed_no_consent: 4 }] });
  fireEvent.click(sendButton());
  await screen.findByText('0 of 9 customers eligible');
  expect(window.confirm).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledTimes(1);
  edit('Customer language', 'it');
  mocks.send.mockResolvedValueOnce({ data: [result] }).mockResolvedValueOnce({ data: [sent] });
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Queued for 3'), 'success'));
  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(mocks.send.mock.calls.map(([params]) => [params.p_dry_run, params.p_locale]))
    .toEqual([[true, null], [true, 'it'], [false, 'it']]);
});

it.each(['Preview', 'Send'])('unlocks a stalled preview from %s and ignores its late eligible result', async action => {
  await compose();
  edit('Customer language', 'ar');
  edit('Open on tap', route);
  let finish!: (value: unknown) => void;
  mocks.send.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  vi.useFakeTimers();
  try {
    if (action === 'Send') fireEvent.click(sendButton());
    else preview();
    await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
    expect(sendButton().disabled).toBe(true);
    expect(mocks.toast).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Audience preview timed out'), 'error');
    expect(sendButton().disabled).toBe(false);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Browse the menu.');
    expect(screen.queryByRole('status')).toBeNull();
    expect(mocks.send).toHaveBeenCalledTimes(1);

    mocks.send.mockResolvedValueOnce({ data: [empty] });
    await act(async () => { preview(); });
    expect(screen.getByText('No customers match this audience.')).toBeTruthy();
    await act(async () => { finish({ data: [result] }); });
    expect(screen.getByText('No customers match this audience.')).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledTimes(2);
    for (const [args] of mocks.send.mock.calls) {
      expect(args).toMatchObject({ p_locale: 'ar', p_destination: route, p_dry_run: true, p_idempotency_key: null });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('ignores a late preview for an edited draft without ever sending', async () => {
  await compose();
  let resolve!: (value: unknown) => void;
  mocks.send.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  fireEvent.click(sendButton());
  edit('Message', 'Revised text');
  resolve({ data: [result] });
  await screen.findByRole('button', { name: 'Preview audience' });
  expect(screen.queryByRole('status')).toBeNull();
  expect(window.confirm).not.toHaveBeenCalled();
  expect(mocks.send).toHaveBeenCalledTimes(1);
});

it.each([
  ['unconfirmed', 'Push service response unconfirmed', 'The request may have gone through. Do not resend this campaign.'],
  ['partly_accepted', 'Partly accepted by push service', 'The service accepted some requests. Device delivery is unknown. Do not resend the whole campaign.'],
])('shows %s in history and after a lost reply without retrying or reporting delivery', async (delivery_status, label, warning) => {
  await compose();
  await checkReach();
  mocks.send.mockImplementationOnce(async ({ p_idempotency_key }) => {
    mocks.history.mockResolvedValueOnce({ data: [{
      id: 'campaign', title: 'A new menu', body: 'Browse the menu.', segment: 'all', recipients: 3,
      created_at: '2026-12-13T12:00:00Z', idempotency_key: p_idempotency_key, delivery_status,
    }] });
    throw new Error('Timeout');
  });
  fireEvent.click(sendButton());
  expect(await screen.findByText(label)).toBeTruthy();
  expect(screen.getByText(warning)).toBeTruthy();
  expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining(warning), 'info');
  expect(screen.queryByText(/^Delivered$/i)).toBeNull();
  expect(sendButton().disabled).toBe(true);
  expect(mocks.send).toHaveBeenCalledTimes(2);
});
