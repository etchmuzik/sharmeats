import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { captureError } from '../lib/crash';
import { translate, type TranslationKey } from '../i18n';
import { useOptionalLocale } from '../locale';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

/** Route-level recovery instead of losing the kitchen queue to a white screen. */
export function ScreenErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // Expo-router can mount this ABOVE the layout that provides the theme, in
  // which case the context default (light) applies — the intended degradation.
  const colors = useThemeColors();
  // The locale follows the same rule, and must: useLocale() THROWS without its
  // provider, so calling it here would make every crash crash this screen too
  // — trading a recoverable error for the white screen this exists to prevent.
  // useOptionalLocale() returns null above the provider and we fall back to
  // English from the same table, so there is still one source for every string.
  const localeState = useOptionalLocale();
  const t = (key: TranslationKey): string =>
    localeState ? localeState.t(key) : translate('en', key);
  const router = useRouter();
  useEffect(() => {
    captureError(error, { where: 'restaurant.ScreenErrorBoundary' });
  }, [error]);

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.bg,
        padding: spacing.xxl,
        gap: spacing.md,
        direction: localeState?.direction ?? 'ltr',
      }}
    >
      <Text style={{ color: colors.ink, fontSize: font.sizes.xl, fontWeight: '800' }}>
        {t('errorBoundary.title')}
      </Text>
      <Text style={{ color: colors.ink2, textAlign: 'center' }}>
        {t('errorBoundary.body')}
      </Text>
      <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm }}>
        <Pressable
          onPress={retry}
          accessibilityRole="button"
          style={{
            backgroundColor: colors.accent,
            borderRadius: radius.lg,
            paddingHorizontal: spacing.xl,
            paddingVertical: spacing.md,
          }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>
            {t('errorBoundary.retry')}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => router.replace('/home')}
          accessibilityRole="button"
          style={{
            borderColor: colors.line,
            borderWidth: 1,
            borderRadius: radius.lg,
            paddingHorizontal: spacing.xl,
            paddingVertical: spacing.md,
          }}
        >
          <Text style={{ color: colors.ink, fontWeight: '700' }}>{t('errorBoundary.home')}</Text>
        </Pressable>
      </View>
    </View>
  );
}
