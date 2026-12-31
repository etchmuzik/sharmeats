import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHAT_POLL_MS, chatSync, retryableSend, whenSignedIn } from '@sharmeats/order-chat';

interface Row { id: string; mine?: boolean }

function openChat(server: Row[]) {
  const seen = new Set<string>();
  const io = {
    list: vi.fn(async () => [...server]),
    markRead: vi.fn(async () => {}),
    isMine: (row: Row) => !!row.mine,
    isVisible: vi.fn(() => true),
    onMessages: vi.fn((rows: Row[]) => rows.forEach((row) => seen.add(row.id))),
    onFirstReadFailed: vi.fn(),
  };
  return { io, seen, sync: chatSync(io) };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('chatSync', () => {
  it.each(['customer/app/order', 'driver/app/job', 'restaurant/app/order'])(
    'isolates %s chat state by order and binds subscriptions to navigation focus',
    screen => {
      const source = readFileSync(new URL(`../../../${screen}/[id]/chat.tsx`, import.meta.url), 'utf8');
      expect(source).toContain('<Thread key={id}');
      // The old screen stays mounted when a notification opens another order.
      const start = source.indexOf('useFocusEffect(');
      expect(start).toBeGreaterThan(-1);
      const effect = source.slice(start, source.indexOf('}, [', start));
      expect(effect).toContain('chatSync(');
      expect(effect).toContain('sync.stop()');
      expect(effect).toContain('wake.remove()');
      expect(effect).toMatch(/unsub(?:scribe)?\(\)/);
    },
  );

  it('ignores late events while another chat covers this one and catches up on refocus', async () => {
    const server = [{ id: 'old' }];
    const { io, seen, sync } = openChat(server);
    await settle();
    const next = { id: 'while-covered' };
    sync.stop();
    server.push(next);
    sync.receive([next]);
    sync.refresh(); // an already queued wake/reconnect
    await vi.advanceTimersByTimeAsync(CHAT_POLL_MS * 2);
    expect(io.list).toHaveBeenCalledTimes(1);
    expect(io.markRead).toHaveBeenCalledTimes(1);
    expect([...seen]).toEqual(['old']);

    io.list.mockRejectedValueOnce(new Error('offline'));
    const reopened = chatSync(io);
    await settle();
    expect(io.onFirstReadFailed).toHaveBeenCalledTimes(1);
    expect([...seen]).toEqual(['old']);
    reopened.refresh();
    await settle();
    expect([...seen]).toEqual(['old', 'while-covered']);
    expect(io.markRead).toHaveBeenCalledTimes(2);
    reopened.stop();
  });

  it('shows a message that no live event ever announced', async () => {
    const server: Row[] = [{ id: 'a' }];
    const { io, seen, sync } = openChat(server);
    await settle();
    server.push({ id: 'b' });
    await vi.advanceTimersByTimeAsync(CHAT_POLL_MS);
    expect([...seen]).toEqual(['a', 'b']);
    expect(io.markRead).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('marks nothing read for own or already shown messages', async () => {
    const { io, sync } = openChat([{ id: 'a' }, { id: 'mine', mine: true }]);
    await settle();
    sync.receive([{ id: 'mine-2', mine: true }]);
    sync.receive([{ id: 'a' }]);
    expect(io.markRead).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it('leaves a message unread until the app is in front', async () => {
    const { io, sync } = openChat([]);
    await settle();
    io.isVisible.mockReturnValue(false);
    sync.receive([{ id: 'late' }]);
    expect(io.markRead).not.toHaveBeenCalled();
    io.isVisible.mockReturnValue(true);
    sync.receive([{ id: 'late' }]);
    expect(io.markRead).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it('reports only a failed first read, then recovers by itself', async () => {
    const { io, seen, sync } = openChat([{ id: 'a' }]);
    io.list.mockRejectedValueOnce(new Error('offline'));
    sync.stop();
    const second = chatSync(io);
    await settle();
    expect(io.onFirstReadFailed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHAT_POLL_MS);
    expect(seen.has('a')).toBe(true);
    io.list.mockRejectedValueOnce(new Error('offline'));
    await vi.advanceTimersByTimeAsync(CHAT_POLL_MS);
    expect(io.onFirstReadFailed).toHaveBeenCalledTimes(1);
    second.stop();
  });

  it('ignores answers that arrive after the chat is closed', async () => {
    const { io, sync } = openChat([{ id: 'a' }]);
    sync.stop();
    await settle();
    await vi.advanceTimersByTimeAsync(CHAT_POLL_MS * 2);
    expect(io.onMessages).not.toHaveBeenCalled();
    expect(io.list).toHaveBeenCalledTimes(1);
  });
});

describe('retryableSend', () => {
  it('keeps the id while the same text is retried, and changes it after success or an edit', () => {
    const attempt = retryableSend();
    const first = attempt.idFor('مرحبا');
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(attempt.idFor('مرحبا')).toBe(first);
    expect(attempt.idFor('مرحبا!')).not.toBe(first);
    const again = attempt.idFor('ok');
    attempt.sent();
    expect(attempt.idFor('ok')).not.toBe(again);
  });
});

describe('whenSignedIn', () => {
  it('opens live updates only after the saved sign-in is attached', async () => {
    let attached!: () => void;
    const close = vi.fn();
    const open = vi.fn(() => close);
    const stop = whenSignedIn({ setAuth: () => new Promise<void>(done => { attached = done; }) }, open);
    expect(open).not.toHaveBeenCalled();
    attached();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    stop();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('opens nothing when the screen closed first, and still opens when the sign-in check fails', async () => {
    const closedEarly = vi.fn(() => () => {});
    whenSignedIn({ setAuth: async () => {} }, closedEarly)();
    const open = vi.fn(() => () => {});
    whenSignedIn({ setAuth: () => Promise.reject(new Error('offline')) }, open);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(closedEarly).not.toHaveBeenCalled();
  });
});
