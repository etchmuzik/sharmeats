import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { captureError } from '../lib/crash';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { translate, type TranslationKey } from '../i18n';
import { useOptionalI18n } from '../i18n-context';

/** Route-level recovery instead of a white screen during an active delivery. */
export function ScreenErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // Expo-router can mount this ABOVE the layout that provides the theme, in
  // which case the context default (light) applies. That is the intended
  // degradation — a themed error screen is not worth a crash inside a crash.
  const colors = useThemeColors();
  const router = useRouter();
  // Like the theme, the language provider may sit below this boundary; fall
  // back to English rather than throwing inside an error screen.
  const i18n = useOptionalI18n();
  const t = (key: TranslationKey) => (i18n ? i18n.t(key) : translate('en', key));
  useEffect(() => {
    captureError(error, { where: 'driver.ScreenErrorBoundary' });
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
      }}
    >
      <Text style={{ color: colors.ink, fontSize: font.sizes.xl, fontWeight: '800' }}>
        {t('error.screenTitle')}
      </Text>
      <Text style={{ color: colors.ink2, textAlign: 'center' }}>
        {t('error.screenBody')}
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
          <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{t('common.retry')}</Text>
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
          <Text style={{ color: colors.ink, fontWeight: '700' }}>{t('error.screenHome')}</Text>
        </Pressable>
      </View>
    </View>
  );
}
