'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { allRestaurantsClosed } from '@/lib/restaurantStatus';
import type { Lang } from './search/routes';

const messages: Record<Lang, { check: string; closed: string }> = {
  en: { check: 'Check delivery to your address in the app.', closed: 'No restaurants are open right now.' },
  ar: { check: 'اتأكّد من التوصيل لعنوانك في التطبيق.', closed: 'مفيش مطاعم مفتوحة دلوقتي.' },
  ru: { check: 'Проверьте доставку по адресу в приложении.', closed: 'Сейчас все рестораны закрыты.' },
  it: { check: 'Verifica la consegna al tuo indirizzo nell’app.', closed: 'Al momento tutti i ristoranti sono chiusi.' },
  de: { check: 'Prüfe in der App, ob an deine Adresse geliefert wird.', closed: 'Zurzeit sind alle Restaurants geschlossen.' },
};

const Closed = createContext(false);

// One check per page, shared by the visible and deep-linked download options.
export function RestaurantStatusProvider({ children }: { children: ReactNode }) {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      try {
        const { getSupabase } = await import('@/lib/supabase');
        if (controller.signal.aborted) return;
        const confirmed = await allRestaurantsClosed(getSupabase(), controller.signal);
        if (confirmed && !controller.signal.aborted) {
          setClosed(true);
          // Drop old results without polling while the tab stays open.
          expiry = setTimeout(() => setClosed(false), 60_000);
        }
      } catch {
        // Missing browser configuration and offline visits keep the static guidance.
      } finally {
        clearTimeout(timeout);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timeout); clearTimeout(expiry); };
  }, []);
  return <Closed.Provider value={closed}>{children}</Closed.Provider>;
}

export function RestaurantStatus({ lang, intro, announce = false }: {
  lang: Lang; intro?: string; announce?: boolean;
}) {
  const closed = useContext(Closed);
  const text = messages[lang];
  return <span role={announce ? 'status' : undefined} data-restaurant-status="">
    {closed ? text.closed : (intro ?? text.check)}
  </span>;
}
