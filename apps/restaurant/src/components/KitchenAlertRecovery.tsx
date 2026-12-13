import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Text, View } from 'react-native';
import { captureError } from '../lib/crash';
import { useLocale } from '../locale';
import { openOrderAlertSettings, registerForPush, testKitchenAlerts, type KitchenAlertStatus } from '../push';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { Icon } from './Icon';
import { useToast } from './Toast';

/** Background order alerts are independent of the kitchen's in-app bell. */
export function KitchenAlertRecovery({ staffId }: { staffId: string }) {
  const colors = useThemeColors();
  const { t, direction } = useLocale();
  const { toast } = useToast();
  const [status, setStatus] = useState<KitchenAlertStatus>('unsupported');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      const next = await registerForPush(staffId, false);
      if (mounted) setStatus(next);
    };
    void check();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void check();
    });
    return () => { mounted = false; listener.remove(); };
  }, [staffId]);

  if (status === 'unsupported') return null;
  if (status === 'registered') {
    const testAlerts = async () => {
      if (busy) return;
      setBusy(true);
      try {
        const { status: next, result } = await testKitchenAlerts(staffId);
        setStatus(next);
        if (next === 'registered' || result === 'unregistered') {
          toast(t(`alerts.test.${result}`), result === 'queued' || result === 'rate_limited' ? 'info' : 'error');
        }
      } finally {
        setBusy(false);
      }
    };
    return <Pressable testID="kitchen-test-alerts" accessibilityRole="button" accessibilityHint={t('alerts.testHint')}
      disabled={busy} accessibilityState={{ busy, disabled: busy }} onPress={testAlerts}
      style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
      {busy ? <ActivityIndicator color={colors.accentText} /> : <Icon name="bell" size={17} color={colors.accentText} />}
      <Text style={{ color: colors.accentText, fontSize: font.sizes.sm, fontWeight: '700', writingDirection: direction, flexShrink: 1 }}>
        {t('alerts.test')}
      </Text>
    </Pressable>;
  }
  const channel = status === 'channel' || status === 'quiet';
  const settings = status === 'disabled' || channel;
  const action = settings ? 'alerts.settings' : status === 'permission' ? 'alerts.allow' : 'alerts.retry';
  const recover = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (settings) {
        await openOrderAlertSettings(channel);
      } else {
        const next = await registerForPush(staffId, true);
        setStatus(next);
        if (next === 'unavailable') toast(t('alerts.unavailable'), 'error');
      }
    } catch (error) {
      captureError(error, { where: 'restaurant.orderAlertSettings' });
      toast(t('alerts.settingsHelp'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return <View testID="kitchen-alert-recovery" style={{
    width: '100%', backgroundColor: colors.amberSoft, paddingHorizontal: spacing.md, paddingTop: spacing.md,
    marginBottom: spacing.md, borderRadius: radius.md,
  }}>
    <Text accessibilityLiveRegion="polite" style={{ color: colors.amberText, writingDirection: direction }}>
      {t(`alerts.${status}`)}
    </Text>
    <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{ busy, disabled: busy }}
      onPress={recover} style={{ minHeight: 48, justifyContent: 'center' }}>
      <Text style={{ color: colors.ink, fontSize: font.sizes.base, fontWeight: '700', writingDirection: direction }}>
        {t(action)}
      </Text>
    </Pressable>
  </View>;
}
