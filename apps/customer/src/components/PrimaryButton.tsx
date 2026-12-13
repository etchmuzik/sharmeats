import { ActivityIndicator, Platform, Pressable, Text, View, ViewStyle, StyleProp } from 'react-native';
import { radius, font } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { press } from '../haptics';
import { useDirection } from '../lib/direction';
import { Icon, type IconName } from './Icon';
import { GlassActionDock } from './GlassSurface';

type Props = {
  label: string;
  onPress: () => void;
  icon?: IconName;
  variant?: 'primary' | 'secondary' | 'ghost' | 'floating';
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
  const isDisabled = Boolean(disabled || loading);
  const primary = variant === 'primary' || variant === 'floating';
  const dock = variant === 'floating' && Platform.OS === 'ios';
  const floating = dock && !isDisabled;
  const foreground = dock && isDisabled && !loading ? colors.bg : floating ? colors.white : primary ? colors.onAccent : variant === 'secondary' ? colors.ink : colors.ink2;
  const content = (
    <>
      {loading
        ? <ActivityIndicator size="small" color={foreground} />
        : icon && <Icon name={icon} size={20} color={foreground} />}
      <Text style={[styles.label, dir.text, { color: foreground }]}>
        {label}
      </Text>
    </>
  );

  // The dock owns the touch target and haptic. Keep the solid state during
  // submission, including the item's brief full-opacity "Added" confirmation.
  if (floating) {
    return (
      <GlassActionDock
        testID={testID}
        accessibilityLabel={label}
        accessibilityState={{ disabled: false, busy: false }}
        haptic="press"
        onPress={onPress}
        style={[styles.dock, style]}>
        <View style={[styles.base, styles.dockRow, dir.row]}>{content}</View>
      </GlassActionDock>
    );
  }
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
        primary && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'ghost' && styles.ghost,
        dock && styles.dock,
        dock && styles.dockRow,
        dock && isDisabled && !loading && styles.idleDock,
        !dock && isDisabled && !loading && { opacity: 0.5 },
        pressed && !isDisabled && { opacity: 0.9, transform: [{ scale: 0.985 }] },
        style,
      ]}>
      {content}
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
  dock: { borderRadius: radius.pill },
  idleDock: { backgroundColor: colors.ink2 },
  dockRow: { minHeight: 56 },
  secondary: { backgroundColor: colors.sand },
  ghost: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.line },
  label: { flexShrink: 1, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
}));
