// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCallback, useState } from 'react';
import { CaseConversation } from './CaseConversation';
import type { SupportCase } from './caseLabels';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), range: vi.fn(), from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
}));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => db }));

const row: SupportCase = { case_id: 'case-1', customer_id: 'customer', customer_name: 'Test', order_code: 'ABC',
  reason_code: 'payment', priority: 'normal', status: 'waiting_ops', owner_id: 'operator', owner_name: null,
  response_due_at: null, resolution_due_at: null, first_responded_at: null, resolution_code: null, resolution_note: null,
  unread: 0, last_body: null, last_at: '2027-01-01T10:00:00Z' };
const first = { id: 'm1', body: 'First question', from_support: false, read_at: 'seen', created_at: row.last_at };
const second = { ...first, id: 'm2', body: 'Second question' };
const automatic = { ...first, id: 'm3', body: 'Auto reply', automatic: true, from_support: true };
const resolved = vi.fn();
function Conversation() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n+1), []);
  return <CaseConversation row={row} actor="operator" ar={false} revision={revision} refresh={refresh} onResolved={resolved} />;
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('keeps both drafts and requires reviewing a follow-up before retrying with its ID', async () => {
  db.range.mockResolvedValueOnce({ data: [first] }).mockResolvedValue({ data: [automatic, second, first] });
  db.rpc.mockResolvedValueOnce({ error: { message: 'NEW_MESSAGE' } }).mockResolvedValue({ error: null });
  render(<Conversation />);
  await screen.findByText('First question');
  fireEvent.click(screen.getByText('Record resolution'));
  fireEvent.change(screen.getByLabelText('Reply to customer'), { target: { value: 'Unsent reply' } });
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'explained' } });
  fireEvent.change(screen.getByLabelText('Action taken'), { target: { value: 'Checked payment' } });
  fireEvent.click(screen.getByText('Resolve case'));
  await screen.findByText('Second question');
  expect(db.rpc).toHaveBeenCalledWith('resolve_support_case', { p_case_id: row.case_id, p_resolution_code: 'explained',
    p_seen_message_id: first.id, p_note: 'Checked payment' });
  expect(resolved).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Unsent reply')).toBeTruthy();
  expect(screen.getByDisplayValue('Checked payment')).toBeTruthy();
  expect((screen.getByText('Resolve case') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('I reviewed the latest message'));
  fireEvent.click(screen.getByText('Resolve case'));
  await waitFor(() => expect(resolved).toHaveBeenCalledTimes(1));
  expect(db.rpc.mock.calls[1][1].p_seen_message_id).toBe(second.id);
});

it('does not resolve against a missing history', async () => {
  db.range.mockResolvedValue({ error: { message: 'Offline' } });
  render(<Conversation />);
  await screen.findByText(/Conversation or read status could not refresh/);
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'explained' } });
  fireEvent.click(screen.getByText('Resolve case'));
  expect(db.rpc).not.toHaveBeenCalled();
});
