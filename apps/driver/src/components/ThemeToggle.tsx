import { Pressable } from 'react-native';
import { radius } from '../theme';
import { useThemeColors, useThemeMode, type ThemeMode } from '../themeProvider';
import { useI18n } from '../i18n-context';
import { Icon, type IconName } from './Icon';
import { selection } from '../lib/haptics';

const icon: Record<ThemeMode, IconName> = { system: 'themeAuto', light: 'themeLight', dark: 'themeDark' };
const next: Record<ThemeMode, ThemeMode> = { system: 'light', light: 'dark', dark: 'system' };

export function ThemeToggle() {
  const colors = useThemeColors();
  const { mode, cycleMode } = useThemeMode();
  const { t } = useI18n();
  return (
    <Pressable
      onPress={() => { selection(); cycleMode(); }}
      accessibilityRole="button"
      accessibilityLabel={t('theme.current', { mode: t(`theme.${mode}`) })}
      accessibilityHint={t('theme.next', { mode: t(`theme.${next[mode]}`) })}
      style={({ pressed }) => ({
        minHeight: 44, minWidth: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line,
        backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon name={icon[mode]} size={20} color={colors.ink2} />
    </Pressable>
  );
}
