'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadThreads, newlyUnread, watchMessages, type ChatThread } from '@/lib/orderChat';

/**
 * Keeps the list of order chats current: on every live message, every 30 seconds,
 * and when the page or the connection comes back. `changed` goes up each time a
 * chat may have something new, so an open chat reads itself again.
 */
export function useOrderChats(supabase: SupabaseClient, onArrival: (thread: ChatThread) => void) {
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [changed, setChanged] = useState(0);
  const latest = useRef<ChatThread[] | null>(null);
  const arrival = useRef(onArrival);
  arrival.current = onArrival;
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++request.current;
    try {
      const rows = await loadThreads(supabase);
      if (mine !== request.current) return;
      for (const thread of newlyUnread(latest.current, rows)) arrival.current(thread);
      latest.current = rows;
      setThreads(rows);
    } catch { /* Keep the last list. The next check is at most 30 seconds away. */ }
  }, [supabase]);

  useEffect(() => {
    const update = () => {
      if (!navigator.onLine) return;
      setChanged(count => count + 1);
      void refresh();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') update(); };
    const stop = watchMessages(supabase, update);
    const timer = setInterval(update, 30_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', update);
    return () => {
      request.current++;
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', update);
    };
  }, [supabase, refresh]);

  return { threads, changed, refresh };
}
