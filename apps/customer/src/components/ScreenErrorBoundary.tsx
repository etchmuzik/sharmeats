import { useDirection } from '../lib/direction';
import { IconLabel } from './IconLabel';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ErrorBoundaryProps } from 'expo-router';
import { font, radius } from '../theme';
import { makeStyles } from '../themeProvider';
import { useT } from '../i18n';
import { captureError } from '../lib/analytics';
import { customerErrorKey } from '../lib/customerError';
import { Icon } from './Icon';

/**
 * Per-route error fallback for Expo Router. Export it as `ErrorBoundary` from a
 * route file and any error thrown while that screen renders is caught here —
 * the user sees a friendly retry screen and the error is reported, instead of
 * the whole app white-screening/crashing.
 *
 * Expo Router calls this with { error, retry }. We also report to Sentry via
 * captureError so a real on-device crash becomes a visible, diagnosable event.
 */
export function ScreenErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const styles = useStyles();
  const t = useT();
  const dir = useDirection();
  const router = useRouter();
  captureError(error, { where: 'ScreenErrorBoundary' });

  return (
    <View style={styles.wrap}>
      <View style={styles.statusMark} accessible={false}>
        <Icon name="warning" size={24} />
      </View>
      <Text style={styles.msg}>{t(customerErrorKey(error, 'screen'))}</Text>
      <View style={[styles.row, dir.row]}>
        <Pressable
          onPress={retry}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
          style={styles.primary}>
          <IconLabel icon="refresh" style={styles.primaryText}>{t('common.retry')}</IconLabel>
        </Pressable>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/home'))}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          style={styles.secondary}>
          <IconLabel icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} style={styles.secondaryText}>{t('common.back')}</IconLabel>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg, padding: 32, gap: 16 },
  statusMark: { width: 52, height: 52, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sand },
  msg: { fontSize: font.sizes.lg, color: colors.ink2, textAlign: 'center', lineHeight: 24 },
  row: { flexDirection: 'row', gap: 12, marginTop: 8 },
  primary: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: radius.pill, backgroundColor: colors.ink },
  primaryText: { color: colors.onInk, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  secondary: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line },
  secondaryText: { color: colors.ink, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
}));
