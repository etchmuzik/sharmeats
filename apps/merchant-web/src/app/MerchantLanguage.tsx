'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

type Language = 'en' | 'ar';
const storageKey = 'sharmeats.merchant.language';
const MerchantLanguage = createContext({ language: 'en' as Language, change: (_value: Language) => {} });

export function MerchantLanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>('en');
  useEffect(() => {
    let preferred = navigator.language.startsWith('ar') ? 'ar' : 'en';
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'ar' || saved === 'en') preferred = saved;
    } catch { /* Browser storage can be unavailable on shared kiosks. */ }
    const lang = new URLSearchParams(location.search).get('lang');
    if (lang === 'ar' || lang === 'en') preferred = lang;
    else if (/^https:\/\/(www\.)?sharmeats\.online\/ar(?:[/?#]|$)/.test(document.referrer)) preferred = 'ar';
    try { localStorage.setItem(storageKey, preferred); } catch { /* Session only. */ }
    setLanguage(preferred === 'ar' ? 'ar' : 'en');
  }, []);
  function change(value: Language) {
    setLanguage(value);
    try { localStorage.setItem(storageKey, value); } catch { /* This session still switches. */ }
  }
  return <MerchantLanguage.Provider value={{ language, change }}>{children}</MerchantLanguage.Provider>;
}

export function useMerchantLanguage() {
  const { language, change } = useContext(MerchantLanguage);
  const ar = language === 'ar';
  const text = useCallback((en: string, arabic: string) => ar ? arabic : en, [ar]);
  return { language, direction: ar ? 'rtl' as const : 'ltr' as const, text, change };
}

export function LanguageSwitch() {
  const { language, change } = useMerchantLanguage();
  const target = language === 'en' ? 'ar' : 'en';
  return <button type="button" lang={target} onClick={() => change(target)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">{target === 'ar' ? 'العربية' : 'English'}</button>;
}
