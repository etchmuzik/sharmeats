import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useI18n } from '../i18n-context';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { openDriverApplication } from '../driverApplication';

/** A new rider applies on the public website. Only operations issues accounts;
 * this link neither creates credentials nor approves a rider. */
export function DriverApplicationLink() {
  const colors = useThemeColors();
  const { locale, direction, t } = useI18n();
  const [failed, setFailed] = useState(false);
  const textDirection = { textAlign: direction.textAlign, writingDirection: direction.writingDirection } as const;

  async function apply() {
    setFailed(false);
    setFailed(!(await openDriverApplication(locale)));
  }

  return (
    <View style={{ gap: spacing.sm }}>
      <Pressable
        testID="driver-apply-button"
        accessibilityRole="link"
        accessibilityLabel={t('signin.apply')}
        accessibilityHint={t('signin.applyHint')}
        onPress={() => void apply()}
        style={({ pressed }) => ({
          minHeight: 48,
          borderWidth: 1,
          borderColor: colors.accentText,
          borderRadius: radius.lg,
          justifyContent: 'center',
          alignItems: 'center',
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.md,
          opacity: pressed ? 0.8 : 1,
        })}
      >
        <Text style={{ color: colors.accentText, fontSize: font.sizes.lg, fontWeight: '700', textAlign: 'center', writingDirection: direction.writingDirection }}>
          {t('signin.apply')}
        </Text>
      </Pressable>
      <Text style={{ color: colors.ink2, fontSize: font.sizes.sm, ...textDirection }}>
        {t('signin.applyHint')}
      </Text>
      {failed && (
        <Text accessibilityRole="alert" style={{ color: colors.redText, fontSize: font.sizes.sm, ...textDirection }}>
          {t('signin.applyError')}
        </Text>
      )}
    </View>
  );
}
