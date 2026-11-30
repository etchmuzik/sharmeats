import { Text, View } from 'react-native';
import { font, spacing } from '../theme';
import { makeStyles } from '../themeProvider';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';

export function CheckoutPromiseCard({ title }: { title: string }) {
  const styles = useStyles();
  const t = useT();
  const dir = useDirection();
  return (
    <View testID="checkout-delivery-preview" style={[styles.card, dir.row]}>
      <View style={styles.dot} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, dir.text]}>{title}</Text>
        <Text style={[styles.sub, dir.text]}>{t('checkout.confirmDeliveryTime')}</Text>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    // Design: color-mix(accent 9%, #fff). accentSoft is the app's coral tint.
    backgroundColor: colors.accentSoft,
    borderRadius: 20,
    padding: spacing.lg,
    marginBottom: 12,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: colors.accent,
    flexShrink: 0,
  },
  title: { fontSize: font.sizes['2xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  sub: { fontSize: font.sizes.md, color: colors.ink2, marginTop: 2 },
}));
