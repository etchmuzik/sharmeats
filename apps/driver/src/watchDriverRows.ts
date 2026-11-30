import type { SupabaseClient } from '@supabase/supabase-js';

let sequence = 0;

/** Re-read on join or changes; poll through socket loss or a failed HTTP read. */
export function watchDriverRows(
  client: SupabaseClient,
  sources: ReadonlyArray<{ table: string; filter: string }>,
  refresh: () => Promise<void>,
): () => void {
  const channel = client.channel(`driver:work:${++sequence}`);
  let closed = false;
  let connected = false;
  let verified = false;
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
        verified = true;
      } catch {
        verified = false;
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
    if (!connected || !verified) void sync();
  }, 12_000);
  return () => {
    closed = true;
    clearInterval(timer);
    void client.removeChannel(channel);
  };
}
