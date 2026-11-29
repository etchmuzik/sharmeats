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
  normalizeLocale,
  translate,
  type RestaurantLocale,
  type TranslationKey,
  type TranslationParams,
} from './i18n';
import { shouldApplyPersistedLocale } from './localePersistence';
import { syncLocaleToProfile } from './localeSync';

const LOCALE_STORAGE_KEY = 'restaurant:locale';

type LocaleState = {
  locale: RestaurantLocale;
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
  const [locale, setLocaleState] = useState<RestaurantLocale>('en');
  const userSelectedRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(LOCALE_STORAGE_KEY)
      .then((stored) => {
        if (shouldApplyPersistedLocale(mounted, userSelectedRef.current)) {
          const restored = normalizeLocale(stored);
          setLocaleState(restored);
          // Backfill: staff who chose Arabic before locale sync shipped have the
          // right value on the tablet and the wrong one on the server, and would
          // only be corrected by tapping the switch again. Only sync a locale
          // the staffer actually picked — `stored === null` normalizes to 'en',
          // and writing that would overwrite a good server value with a default.
          if (stored) void syncLocaleToProfile(restored);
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
    setLocaleState(next);
    // The server composes every push from public.users.locale, so the choice
    // has to reach the column as well as the tablet. Fire-and-forget: a failed
    // sync must never block the switch mid-service.
    void syncLocaleToProfile(next);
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
      isRtl: direction === 'rtl',
      direction,
      setLocale,
      toggleLocale,
      t,
    }),
    [locale, direction, setLocale, toggleLocale, t],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleState {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('useLocale must be used within LocaleProvider');
  return context;
}

/**
 * Non-throwing read, for code that can mount ABOVE LocaleProvider. Today that is
 * only the root route's ErrorBoundary: expo-router renders a layout's boundary
 * in place of the layout, so the providers it declares are absent. Returns null
 * there and the caller falls back to English — the same degradation
 * useThemeColors() gets from its context default. Do not use this to dodge the
 * provider anywhere else; useLocale()'s throw is what catches a missing one.
 */
export function useOptionalLocale(): LocaleState | null {
  return useContext(LocaleContext);
}
