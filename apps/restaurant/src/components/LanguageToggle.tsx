/**
 * English ⇄ Arabic switch for the sign-in gate.
 *
 * Signed-in staff already have one: KitchenHeader's locale control, next to
 * Appearance. The gate had none, so a staffer who could not read the current
 * language had no way to change it before signing in. This is only for that
 * screen — the header keeps its own control; do not mount this beside it.
 *
 * The visible label is the TARGET language written in its own script, matching
 * the header control, so it is recognisable to someone who cannot read the
 * current UI. The full sentence ("Switch to Arabic") is the accessibility label.
 *
 * 48pt minimum: pressed with wet or gloved fingers on a counter tablet.
 */
import { Pressable, Text } from 'react-native';
import { Icon } from './Icon';
import { useLocale } from '../locale';
import { selection } from '../lib/haptics';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

export function LanguageToggle() {
  const colors = useThemeColors();
  const { locale, toggleLocale, t } = useLocale();
  const targetIsArabic = locale === 'en';

  return (
    <Pressable
      onPress={() => {
        selection();
        toggleLocale();
      }}
      accessibilityRole="button"
      accessibilityLabel={
        targetIsArabic ? t('locale.switchToArabic') : t('locale.switchToEnglish')
      }
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        minHeight: 48,
        minWidth: 72,
        paddingHorizontal: spacing.md,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        flexDirection: 'row',
        gap: 6,
        borderColor: colors.line,
        backgroundColor: colors.surface,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon name="language" size={16} color={colors.ink2} />
      <Text style={{ fontSize: font.sizes.sm, fontWeight: '700', color: colors.ink }}>
        {targetIsArabic ? t('locale.labelArabic') : t('locale.labelEnglish')}
      </Text>
    </Pressable>
  );
}
