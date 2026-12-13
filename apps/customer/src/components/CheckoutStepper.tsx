import { Pressable, View } from 'react-native';
import { IconLabel } from './IconLabel';
import { useDirection } from '../lib/direction';
import { font, radius } from '../theme';
import { makeStyles } from '../themeProvider';
import { useT } from '../i18n';

type Destination = 'address' | 'contact' | 'cash';

/** Shortcuts within the checkout form, never a promise that an order is placed. */
export function CheckoutStepper({ onJump, selected }: {
  onJump: (key: Destination) => void;
  selected: Destination | null;
}) {
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  const steps = [
    { key: 'address', icon: 'location', label: t('checkout.deliverTo') },
    { key: 'contact', icon: 'phone', label: t('checkout.contactTitle') },
    { key: 'cash', icon: 'wallet', label: t('checkout.stepperPayment') },
  ] as const;
  return (
    <View style={[styles.row, dir.row]}>
      {steps.map(step => (
        <Pressable key={step.key} accessibilityRole="button" accessibilityLabel={step.label}
          style={[styles.step, selected === step.key && styles.next]} onPress={() => onJump(step.key)}>
          <IconLabel icon={step.icon} size={16} style={styles.label}>{step.label}</IconLabel>
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  row: {
    flexWrap: 'wrap',
    gap: 4,
    justifyContent: 'center',
    paddingVertical: 4,
    paddingHorizontal: 8,
    backgroundColor: colors.bgSoft,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  step: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 5 },
  next: { backgroundColor: colors.accentSoft, borderRadius: radius.md },
  label: { fontSize: font.sizes.sm, fontWeight: font.weights.semibold, color: colors.ink },
}));
