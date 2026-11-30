import { describe, expect, it, vi } from 'vitest';
import { createTicketActions } from './ticketActions';
import { normalizeRestaurantOrder } from './orders';

vi.mock('./lib/crash', () => ({ captureError: vi.fn() }));

const ticket = normalizeRestaurantOrder({ id: 'one', status: 'accepted', payment_method: 'cash_on_delivery',
  payment_status: 'pending', placed_at: '2026-01-01T08:00:00Z', scheduled_for: null });

describe('verified kitchen actions', () => {
  it('sends one physical action, then only reads after the acknowledgement and the first status read are lost', async () => {
    const prepared = { ...ticket, status: 'preparing' as const };
    const read = vi.fn().mockResolvedValueOnce(ticket).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(prepared);
    let finish: (() => void) | undefined;
    const write = vi.fn(() => new Promise<void>((_, reject) => { finish = () => reject(new Error('lost reply')); }));
    const actions = createTicketActions(read, write);
    const receipts = vi.fn();
    actions.onReceipt(receipts);
    const first = actions.advance(ticket, 'preparing');
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(await actions.advance(ticket, 'preparing')).toBe('busy');
    finish?.();
    expect(await first).toBe('unconfirmed');
    expect(actions.snapshot().get(ticket.id)).toBe('unconfirmed');
    expect(await actions.advance(ticket, 'preparing')).toBe('busy');
    expect(await actions.check(ticket.id)).toBe('changed');
    expect(receipts).toHaveBeenLastCalledWith(prepared);
    expect(write).toHaveBeenCalledTimes(1);
    expect(actions.snapshot().has(ticket.id)).toBe(false);
  });

  it('keeps a manual retry available only after checking a rejected, unchanged ticket', async () => {
    const actions = createTicketActions(vi.fn().mockResolvedValue(ticket), vi.fn().mockRejectedValue(new Error('could not commit')));
    expect(await actions.advance(ticket, 'preparing')).toBe('unchanged');
    expect(actions.snapshot().has(ticket.id)).toBe(false);
  });

  it('refuses stale, held and future actions after reading their latest state', async () => {
    const write = vi.fn();
    const read = vi.fn().mockResolvedValueOnce({ ...ticket, status: 'ready' })
      .mockResolvedValueOnce({ ...ticket, item_recovery_id: 'request' })
      .mockResolvedValueOnce({ ...ticket, kitchen_start_at: new Date(Date.now() + 60_000).toISOString() });
    const actions = createTicketActions(read, write);
    for (let i = 0; i < 3; i++) expect(await actions.advance(ticket, 'preparing')).toBe('changed');
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps a failed preflight read-only until the exact ticket can be read again', async () => {
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ ...ticket, id: 'another' }).mockResolvedValueOnce(ticket);
    const write = vi.fn();
    const actions = createTicketActions(read, write);
    expect(await actions.advance(ticket, 'preparing')).toBe('unconfirmed');
    expect(await actions.check(ticket.id)).toBe('unconfirmed');
    expect(await actions.check(ticket.id)).toBe('changed');
    expect(write).not.toHaveBeenCalled();
  });
});
