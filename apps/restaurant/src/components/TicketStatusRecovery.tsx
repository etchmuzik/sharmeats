import { Pressable, Text, View } from 'react-native';
import { useLocale } from '../locale';
import { ticketActions } from '../ticketActions';
import { useThemeColors } from '../themeProvider';
import { font, spacing } from '../theme';

export function TicketStatusRecovery({ id, checking }: { id: string; checking: boolean }) {
  const { t, direction } = useLocale();
  const colors = useThemeColors();
  return <View testID={'kitchen-status-recovery-' + id} style={{ gap: spacing.xs }}>
    <Text accessibilityLiveRegion="polite" style={{ color: colors.ink, writingDirection: direction }}>{t('queue.verifyMessage')}</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: checking, busy: checking }}
      disabled={checking} onPress={() => void ticketActions.check(id)} style={{ minHeight: 48, justifyContent: 'center' }}>
      <Text style={{ fontSize: font.sizes.base, fontWeight: '700', color: colors.accentText }}>{t('queue.checkStatus')}</Text>
    </Pressable>
  </View>;
}
