import { ActivityIndicator, Pressable, Text, ViewStyle, StyleProp } from 'react-native';
import { radius, font } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { press } from '../haptics';
import { useDirection } from '../lib/direction';
import { Icon, type IconName } from './Icon';

type Props = {
  label: string;
  onPress: () => void;
  icon?: IconName;
  variant?: 'primary' | 'secondary' | 'ghost';
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function PrimaryButton({
  label,
  icon,
  onPress,
  variant = 'primary',
  disabled,
  loading = false,
  style,
  testID,
}: Props) {
  const colors = useThemeColors();
  const styles = useStyles();
  const dir = useDirection();
  const foreground = variant === 'primary' ? colors.onAccent : variant === 'secondary' ? colors.ink : colors.ink2;
  const isDisabled = Boolean(disabled || loading);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={isDisabled}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      onPress={() => {
        press();
        onPress();
      }}
      style={({ pressed }) => [
        styles.base,
        dir.row,
        variant === 'primary' && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'ghost' && styles.ghost,
        isDisabled && { opacity: 0.4 },
        pressed && !isDisabled && { opacity: 0.9, transform: [{ scale: 0.985 }] },
        style,
      ]}>
      {loading
        ? <ActivityIndicator size="small" color={foreground} />
        : icon && <Icon name={icon} size={20} color={foreground} />}
      <Text style={[styles.label, dir.text, { color: foreground }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  base: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.accent },
  secondary: { backgroundColor: colors.sand },
  ghost: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.line },
  label: { flexShrink: 1, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
}));
