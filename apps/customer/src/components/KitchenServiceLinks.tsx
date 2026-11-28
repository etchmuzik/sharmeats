import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';

const services = [
  { service: 'meals', icon: 'basket-outline', label: 'kitchens.meals', hint: 'kitchens.mealsHint' },
  { service: 'chef', icon: 'restaurant-outline', label: 'kitchens.chef', hint: 'kitchens.chefHint' },
] as const;

export function KitchenServiceLinks() {
  const t = useT();
  const router = useRouter();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  return (
    <View style={[styles.row, dir.row]}>
      {services.map(({ service, icon, label, hint }) => (
        <Pressable key={service} testID={`kitchens-open-${service}`} accessibilityRole="button"
          accessibilityLabel={t(label)} accessibilityHint={t(hint)}
          onPress={() => router.push({ pathname: '/kitchens', params: { service } })}
          style={({ pressed }) => [styles.card, { alignItems: dir.alignStart, opacity: pressed ? 0.72 : 1 }]}>
          <Ionicons name={icon} size={22} color={service === 'meals' ? colors.accent : colors.sea} />
          <Text style={[styles.label, dir.text]}>{t(label)}</Text>
          <Text style={[styles.hint, dir.text]}>{t(hint)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function KitchenBookingLink() {
  const t = useT();
  const router = useRouter();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  return (
    <Pressable accessibilityRole="button" testID="kitchen-bookings" style={[styles.history, dir.row]}
      onPress={() => router.push({ pathname: '/kitchens', params: { view: 'bookings' } })}>
      <Ionicons name="calendar-outline" size={20} color={colors.sea} />
      <Text style={[styles.historyText, dir.text]}>{t('kitchens.bookings')}</Text>
      <Ionicons name={dir.isRtl ? 'chevron-back' : 'chevron-forward'} size={18} color={colors.ink2} />
    </Pressable>
  );
}

const useStyles = makeStyles(colors => ({
  row: { gap: 10, paddingHorizontal: 20, paddingTop: 14 },
  card: {
    flex: 1, padding: 13, gap: 4, borderWidth: 1, borderColor: colors.line,
    borderRadius: radius.lg, backgroundColor: colors.surface,
  },
  label: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  hint: { fontSize: font.sizes.sm, color: colors.ink2 },
  history: {
    alignItems: 'center', gap: 10, minHeight: 48, borderBottomWidth: 1,
    borderColor: colors.line, paddingHorizontal: 4, marginBottom: 8,
  },
  historyText: { flex: 1, fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.semibold },
}));
