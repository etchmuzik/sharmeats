import { useEffect, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { captureError } from '../lib/crash';
import { useLocale } from '../locale';
import { openOrderAlertSettings, registerForPush, type KitchenAlertStatus } from '../push';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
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

  if (status === 'registered' || status === 'unsupported') return null;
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
    backgroundColor: colors.amberSoft, paddingHorizontal: spacing.md, paddingTop: spacing.md,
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
