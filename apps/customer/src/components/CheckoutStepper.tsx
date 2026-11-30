import { IconLabel } from './IconLabel';
import type { IconName } from './Icon';
import { useDirection } from '../lib/direction';
import { View } from 'react-native';
import { font } from '../theme';
import { makeStyles } from '../themeProvider';
import { useT } from '../i18n';

/**
 * Static progress indicator. Checkout IS the "Details" step — Cart and
 * Payment are the prior/next screens in the existing flow. Purely visual;
 * carries no navigation or state of its own.
 */
export function CheckoutStepper() {
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={[styles.row, dir.row]}>
      <Step icon="cart" label={t('checkout.stepperCart')} current />
      <View style={styles.line} />
      <Step icon="doc" label={t('checkout.stepperDetails')} current />
      <View style={styles.line} />
      <Step icon="card" label={t('checkout.stepperPayment')} />
    </View>
  );
}

function Step({ icon, label, current = false }: { icon: IconName; label: string; current?: boolean }) {
  const styles = useStyles();
  return <IconLabel icon={icon} size={18} style={[styles.label, current ? styles.labelFilled : styles.labelEmpty]}>{label}</IconLabel>;
}

const useStyles = makeStyles((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    backgroundColor: colors.bgSoft,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  label: { fontSize: font.sizes.xs, flexShrink: 1 },
  labelFilled: { color: colors.ink2, fontWeight: font.weights.bold },
  labelEmpty: { color: colors.ink3 },
  line: { width: 16, height: 1, backgroundColor: colors.line, marginHorizontal: 6 },
}));
