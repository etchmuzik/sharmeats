import { Text, View } from 'react-native';
import { kitchenReadyBy, kitchenStartAt } from '@sharmeats/kitchen-queue';
import { kitchenTime } from '../kitchenTime';
import { useLocale } from '../locale';
import type { RestaurantOrder } from '../orders';
import { font, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

export function KitchenTargets({ order, now }: { order: RestaurantOrder; now?: number }) {
  const { locale, direction, t } = useLocale();
  const colors = useThemeColors();
  const start = kitchenStartAt(order);
  const ready = kitchenReadyBy(order);
  if (start === null && ready === null) return null;
  const remaining = ready !== null && now !== undefined ? ready - now : null;
  const style = { fontSize: font.sizes.sm, color: colors.ink, writingDirection: direction };
  return <View testID={'kitchen-targets-' + order.id} style={{ gap: spacing.xs }}>
    {start !== null && <Text style={style}>{t('order.prepStart', { time: kitchenTime(start, locale, true) })}</Text>}
    {ready !== null && <Text style={style}>{t('order.readyBy', { time: kitchenTime(ready, locale, true) })}</Text>}
    {remaining !== null && <Text style={[style, { fontWeight: '700', color: remaining < 0 ? colors.amberText : colors.ink }]}>
      {t(remaining < 0 ? 'order.overdue' : 'order.remaining', { minutes: Math.ceil(Math.abs(remaining) / 60_000) })}
    </Text>}
  </View>;
}
