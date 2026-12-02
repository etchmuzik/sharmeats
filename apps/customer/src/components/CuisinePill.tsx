import { Text } from 'react-native';
import { radius, font } from '../theme';
import { useDirection } from '../lib/direction';
import { makeStyles } from '../themeProvider';
import { Icon, type IconName } from './Icon';
import { PressableScale } from './PressableScale';

type Props = {
  label: string;
  icon: IconName;
  active?: boolean;
  onPress: () => void;
};

export function CuisinePill({ label, icon, active, onPress }: Props) {
  const styles = useStyles();
  const dir = useDirection();
  return (
    <PressableScale
      haptic="selection"
      onPress={onPress}
      accessibilityRole="button"
      aria-pressed={Boolean(active)}
      accessibilityLabel={label}
      accessibilityState={{ selected: Boolean(active) }}
      style={[styles.pill, dir.row, active && styles.active]}>
      <Icon name={icon} size={20} color={active ? styles.labelActive.color : styles.label.color} />
      <Text style={[styles.label, dir.text, active && styles.labelActive]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const useStyles = makeStyles((colors) => ({
  pill: {
    minHeight: 44,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  active: { backgroundColor: colors.ink, borderColor: colors.ink },
  label: { fontSize: font.sizes.md, fontWeight: font.weights.semibold, color: colors.ink },
  labelActive: { color: colors.onInk },
}));
