import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DRIVER_LOCALE_STORAGE_KEY,
  isSupportedLocale,
  localeDirection,
  localizedOperationalError,
  translate,
  type Locale,
  type OperationalFailure,
  type TranslationKey,
} from './i18n';
import { syncLocaleToProfile } from './localeSync';

type Translate = (
  key: TranslationKey,
  params?: Record<string, string | number>,
) => string;

type I18nValue = {
  locale: Locale;
  isRTL: boolean;
  direction: ReturnType<typeof localeDirection>;
  setLocale: (locale: Locale) => Promise<void>;
  toggleLocale: () => Promise<void>;
  errorMessage: (failure: OperationalFailure, error: unknown) => string;
  t: Translate;
};

const I18nContext = createContext<I18nValue | null>(null);

export function LanguageProvider({ children }: PropsWithChildren) {
  const [locale, setLocaleState] = useState<Locale>('en');
  const userSelectedRef = useRef(false);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(DRIVER_LOCALE_STORAGE_KEY)
      .then((saved) => {
        if (active && !userSelectedRef.current && isSupportedLocale(saved)) {
          setLocaleState(saved);
          // Backfill: a driver who chose Arabic before locale sync shipped has
          // the right value on the device and the wrong one on the server, and
          // would only be corrected by tapping the switch again. Push the
          // restored choice once on start so their pushes localize.
          void syncLocaleToProfile(saved);
        }
      })
      .catch(() => {
        // Language persistence is a convenience; it must never block a shift.
      });
    return () => {
      active = false;
    };
  }, []);

  const setLocale = useCallback(async (next: Locale) => {
    userSelectedRef.current = true;
    setLocaleState(next);
    // The server composes every push from public.users.locale, so the choice
    // has to reach the column as well as the device. Fire-and-forget: a failed
    // sync must never block the switch mid-shift.
    void syncLocaleToProfile(next);
    try {
      await AsyncStorage.setItem(DRIVER_LOCALE_STORAGE_KEY, next);
    } catch {
      // Keep the in-memory choice even if device storage is unavailable.
    }
  }, []);

  const toggleLocale = useCallback(
    () => setLocale(locale === 'en' ? 'ar' : 'en'),
    [locale, setLocale],
  );

  const value = useMemo<I18nValue>(
    () => ({
      locale,
      isRTL: locale === 'ar',
      direction: localeDirection(locale),
      setLocale,
      toggleLocale,
      errorMessage: (failure, error) =>
        localizedOperationalError(locale, failure, error),
      t: (key, params) => translate(locale, key, params),
    }),
    [locale, setLocale, toggleLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Same as useI18n, but null outside LanguageProvider (error screens can mount above it). */
export function useOptionalI18n(): I18nValue | null {
  return useContext(I18nContext);
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside LanguageProvider');
  return value;
}
