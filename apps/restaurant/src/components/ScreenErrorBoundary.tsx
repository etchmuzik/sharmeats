import { useEffect } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { captureError } from '../lib/crash';
import { useLocale } from '../locale';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

/** Route-level recovery instead of losing the kitchen queue to a white screen. */
export function ScreenErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  // Expo-router can mount this ABOVE the layout that provides the theme, in
  // which case the context default (light) applies — the intended degradation.
  const colors = useThemeColors();
  const { t, direction } = useLocale();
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
        direction,
      }}
    >
      <Text style={{ writingDirection: direction, color: colors.ink, fontSize: font.sizes.xl, fontWeight: '800' }}>
        {t('errorBoundary.title')}
      </Text>
      <Text style={{ writingDirection: direction, color: colors.ink2, textAlign: 'center' }}>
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
          <Text style={{ writingDirection: direction, color: colors.onAccent, fontWeight: '700' }}>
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
          <Text style={{ writingDirection: direction, color: colors.ink, fontWeight: '700' }}>{t('errorBoundary.home')}</Text>
        </Pressable>
      </View>
    </View>
  );
}
