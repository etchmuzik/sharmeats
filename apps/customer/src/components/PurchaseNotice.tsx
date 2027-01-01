import { Text, View } from 'react-native';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { isIndependentPurchase } from '../lib/independentPurchase';
import { font, radius } from '../theme';
import { makeStyles } from '../themeProvider';

interface Props {
  restaurantId?: string | null;
  variant?: 'badge' | 'detail' | 'receipt';
}

/** Menu prices already contain the markup. Never compute it again here. */
export function PurchaseNotice({ restaurantId, variant = 'detail' }: Props) {
  const styles = useStyles();
  const dir = useDirection();
  const t = useT();
  if (!isIndependentPurchase(restaurantId)) return null;
  if (variant === 'badge') return <Text style={[styles.badge, dir.text]}>{t('purchase.badge')}</Text>;
  return (
    <View style={styles.panel}>
      <Text style={[styles.text, dir.text, styles.bold]}>{t('purchase.service')}</Text>
      <Text style={[styles.text, dir.text]}>{t('purchase.pricing')}</Text>
      {variant === 'detail' && <Text style={[styles.text, dir.text]}>{t('purchase.terms')}</Text>}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  panel: { backgroundColor: colors.bgSoft, borderRadius: radius.md, padding: 12, marginVertical: 10, gap: 5 },
  text: { fontSize: font.sizes.md, color: colors.ink },
  bold: { fontWeight: font.weights.semibold },
  badge: { fontSize: font.sizes.sm, color: colors.ink2, fontWeight: font.weights.semibold, flexShrink: 1 },
}));
