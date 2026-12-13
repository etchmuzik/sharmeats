import { Icon } from './Icon';
import { Text, View } from 'react-native';
import { radius, font } from '../theme';
import { makeStyles } from '../themeProvider';
import { PressableScale } from './PressableScale';
import { tap } from '../haptics';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { formatNumber } from '../lib/format';
import { useSession } from '../store/session';

type Props = {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  label?: string;
  size?: 'sm' | 'md';
};

export function QuantityStepper({ value, onChange, min = 0, max = 99, label, size = 'md' }: Props) {
  const styles = useStyles();
  const t = useT();
  const forItem = (action: string) => label ? `${action} · ${label}` : action;
  const dir = useDirection();
  const displayValue = formatNumber(value, useSession(state => state.locale));
  const sm = size === 'sm';
  const canDecrease = value > min;
  const canIncrease = value < max;
  // The real controls stay 44 pt even when the compact outline is smaller.
  // A child hitSlop alone cannot extend outside its parent.
  return (
    <View style={[styles.wrap, dir.row]}>
      <View pointerEvents="none" style={[styles.outline, { top: sm ? 5 : 1, bottom: sm ? 5 : 1 }]} />
      <PressableScale
        haptic="none"
        disabled={!canDecrease}
        accessibilityRole="button"
        accessibilityLabel={forItem(t('quantity.decrease'))}
        accessibilityState={{ disabled: !canDecrease }}
        onPress={() => {
          if (canDecrease) {
            tap();
            onChange(value - 1);
          }
        }}
        style={[styles.btn, !canDecrease && styles.btnDisabled]}>
        <Icon name="remove" size={sm ? 16 : 20} />
      </PressableScale>
      <Text
        accessibilityLabel={forItem(t('quantity.value', { value: displayValue }))}
        style={[styles.v, { fontSize: sm ? font.sizes.lg : font.sizes['3xl'] }]}>
        {displayValue}
      </Text>
      <PressableScale
        haptic="none"
        disabled={!canIncrease}
        accessibilityRole="button"
        accessibilityLabel={forItem(t('quantity.increase'))}
        accessibilityState={{ disabled: !canIncrease }}
        onPress={() => {
          if (canIncrease) {
            tap();
            onChange(value + 1);
          }
        }}
        style={[styles.btn, !canIncrease && styles.btnDisabled]}>
        <Icon name="add" size={sm ? 16 : 20} />
      </PressableScale>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
  },
  outline: {
    position: 'absolute',
    left: 0, right: 0,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
  },
  btn: { alignItems: 'center', justifyContent: 'center', minHeight: 44, width: 44 },
  btnDisabled: { opacity: 0.35 },
  v: { minWidth: 24, textAlign: 'center', fontWeight: font.weights.bold, color: colors.ink },
}));
