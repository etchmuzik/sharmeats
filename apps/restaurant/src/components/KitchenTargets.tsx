import { Text, View } from 'react-native';
import { kitchenReadyBy, kitchenStartAt } from '@sharmeats/kitchen-queue';
import { kitchenTime } from '../kitchenTime';
import { useLocale } from '../locale';
import type { RestaurantOrder } from '../orders';
import { font, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

export function KitchenTargets({ order }: { order: RestaurantOrder }) {
  const { locale, direction, t } = useLocale();
  const colors = useThemeColors();
  const start = kitchenStartAt(order);
  const ready = kitchenReadyBy(order);
  if (start === null && ready === null) return null;
  const style = { fontSize: font.sizes.sm, color: colors.ink, writingDirection: direction };
  return <View testID={'kitchen-targets-' + order.id} style={{ gap: spacing.xs }}>
    {start !== null && <Text style={style}>{t('order.prepStart', { time: kitchenTime(start, locale, true) })}</Text>}
    {ready !== null && <Text style={style}>{t('order.readyBy', { time: kitchenTime(ready, locale, true) })}</Text>}
  </View>;
}
