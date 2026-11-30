import type { SupabaseClient } from '@supabase/supabase-js';

let sequence = 0;

/** Re-read on join or changes; poll through socket loss or a failed HTTP read. */
export function watchDriverRows(
  client: SupabaseClient,
  sources: ReadonlyArray<{ table: string; filter: string }>,
  refresh: () => Promise<void>,
  shouldPoll: () => boolean = () => true,
): () => void {
  const channel = client.channel(`driver:work:${++sequence}`);
  let closed = false;
  let connected = false;
  let lastVerifiedAt: number | null = null;
  let pending = false;
  let again = false;

  async function sync() {
    if (closed) return;
    if (pending) {
      again = true;
      return;
    }
    pending = true;
    do {
      again = false;
      try {
        await refresh();
        lastVerifiedAt = Date.now();
      } catch {
        lastVerifiedAt = null;
      }
    } while (!closed && again);
    pending = false;
  }

  for (const { table, filter } of sources) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter }, () => void sync());
  }
  channel.subscribe((status) => {
    connected = status === 'SUBSCRIBED';
    if (connected) void sync();
  });
  // An offer normally lasts 45 seconds. A closed socket must not make
  // receiving the next offer depend on the driver leaving this screen.
  const timer = setInterval(() => {
    // A subscribed socket may silently miss an order update. Reconcile the
    // assigned job and offers before even a normal 45-second offer expires.
    if (!shouldPoll()) return;
    if (!connected || lastVerifiedAt === null || Date.now() - lastVerifiedAt >= 36_000) void sync();
  }, 12_000);
  return () => {
    closed = true;
    clearInterval(timer);
    void client.removeChannel(channel);
  };
}
