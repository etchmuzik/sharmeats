import { useEffect, useState } from 'react';
import { getSupabase } from './supabase';

/**
 * Whether drivers may start before we have seen their papers, as it is set right
 * now. Until the answer is here, or without one, the pages ask for papers first.
 */
export function useDriverPapersLater(): boolean {
  const [later, setLater] = useState(false);
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const { data, error } = await getSupabase().rpc('partner_rules');
        if (!gone && !error) setLater((data as { driver_papers_first?: unknown } | null)?.driver_papers_first === false);
      } catch { /* papers first */ }
    })();
    return () => { gone = true; };
  }, []);
  return later;
}
