import { Icon } from './Icon';
import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { font } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';

export function KitchenBookingLink() {
  const t = useT();
  const router = useRouter();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  return (
    <Pressable accessibilityRole="button" testID="kitchen-bookings" style={[styles.history, dir.row]}
      onPress={() => router.push({ pathname: '/kitchens', params: { view: 'bookings' } })}>
      <Icon name="calendar" size={20} color={colors.sea} />
      <Text style={[styles.historyText, dir.text]}>{t('kitchens.bookings')}</Text>
      <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} color={colors.ink2} />
    </Pressable>
  );
}

const useStyles = makeStyles(colors => ({
  history: {
    alignItems: 'center', gap: 10, minHeight: 48, borderBottomWidth: 1,
    borderColor: colors.line, paddingHorizontal: 4, marginBottom: 8,
  },
  historyText: { flex: 1, fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.semibold },
}));
