import { ActivityIndicator, Pressable, Text } from 'react-native';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

export function DeliveryAction({
  label,
  busy = false,
  disabled = false,
  onPress,
}: {
  label: string;
  busy?: boolean;
  /** Not allowed YET (e.g. a required photo is missing) — distinct from `busy`. */
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useThemeColors();
  const blocked = busy || disabled;
  return (
    <Pressable
      onPress={onPress}
      disabled={blocked}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: blocked, busy }}
      style={{ backgroundColor: colors.accent, borderRadius: radius.lg, paddingVertical: spacing.lg, alignItems: 'center', opacity: blocked ? 0.6 : 1 }}
    >
      {busy ? <ActivityIndicator color={colors.onAccent} /> : <Text style={{ color: colors.onAccent, fontSize: font.sizes.lg, fontWeight: '700' }}>{label}</Text>}
    </Pressable>
  );
}
