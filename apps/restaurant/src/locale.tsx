import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  localeDirection,
  nextLocale,
  translate,
  type RestaurantLocale,
  type TranslationKey,
  type TranslationParams,
} from './i18n';
import { shouldApplyPersistedLocale } from './localePersistence';

const LOCALE_STORAGE_KEY = 'restaurant:locale';

type LocaleState = {
  locale: RestaurantLocale;
  preferredLocale: RestaurantLocale | null;
  isRtl: boolean;
  direction: 'ltr' | 'rtl';
  setLocale: (locale: RestaurantLocale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
};

const LocaleContext = createContext<LocaleState | null>(null);

/**
 * Restaurant locale is an app-local preference. We deliberately avoid
 * I18nManager.forceRTL(): forcing the native process direction requires a full
 * reload and can interrupt an active kitchen ticket. Operational screens opt
 * into the provider's direction immediately, while codes/money stay LTR.
 */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [preferredLocale, setPreferredLocale] = useState<RestaurantLocale | null>(null);
  const locale = preferredLocale ?? 'en';
  const userSelectedRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(LOCALE_STORAGE_KEY)
      .then((stored) => {
        if (shouldApplyPersistedLocale(mounted, userSelectedRef.current) && (stored === 'en' || stored === 'ar')) {
          setPreferredLocale(stored);
        }
      })
      .catch(() => {
        // English remains the fail-safe locale if storage is unavailable.
      });
    return () => {
      mounted = false;
    };
  }, []);

  const setLocale = useCallback((next: RestaurantLocale) => {
    userSelectedRef.current = true;
    setPreferredLocale(next);
    AsyncStorage.setItem(LOCALE_STORAGE_KEY, next).catch(() => {
      // The in-memory switch remains useful for this shift even if persistence
      // fails; there is no safe operational reason to block the UI.
    });
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(nextLocale(locale));
  }, [locale, setLocale]);

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) => translate(locale, key, params),
    [locale],
  );
  const direction = localeDirection(locale);

  const value = useMemo<LocaleState>(
    () => ({
      locale,
      preferredLocale,
      isRtl: direction === 'rtl',
      direction,
      setLocale,
      toggleLocale,
      t,
    }),
    [locale, preferredLocale, direction, setLocale, toggleLocale, t],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleState {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('useLocale must be used within LocaleProvider');
  return context;
}
