import { useRouter } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useI18n } from '../i18n-context';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

export function DemoShiftLink() {
  const router = useRouter();
  const colors = useThemeColors();
  const { direction, t } = useI18n();
  const label = t('demo.open');

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID="driver-demo-link"
      onPress={() => router.push('/demo')}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
        gap: spacing.sm, minHeight: 48, borderWidth: 1, borderColor: colors.line,
        borderRadius: radius.lg, paddingHorizontal: spacing.lg, opacity: pressed ? 0.7 : 1,
      })}
    >
      <Icon name="compass" color={colors.accentDark} />
      <Text style={{ color: colors.accentDark, fontSize: font.sizes.base, fontWeight: '700', writingDirection: direction.writingDirection }}>{label}</Text>
    </Pressable>
  );
}
