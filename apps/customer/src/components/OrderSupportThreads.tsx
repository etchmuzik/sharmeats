import { useCallback, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { db } from '../data';
import { useT } from '../i18n';
import { trackingCopy } from '../lib/trackingCopy';
import type { VerticalId } from '../data/types';
import { useDirection } from '../lib/direction';
import type { OrderSupportCase } from '../lib/orderSupport';
import { makeStyles } from '../themeProvider';
import { useSession } from '../store/session';
import { IconLabel } from './IconLabel';
import { font } from '../theme';

export function OrderSupportThreads({ orderId, verticalId }: { orderId?: string; verticalId?: VerticalId }) {
  const router = useRouter();
  const t = trackingCopy(useT(), verticalId);
  const dir = useDirection();
  const styles = useStyles();
  const locale = useSession(s => s.locale);
  const [rows, setRows] = useState<OrderSupportCase[]>([]);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(0);
  useFocusEffect(useCallback(() => {
    let active = true;
    async function refresh() {
      try {
        const uid = await db.auth.currentUserId();
        if (!uid) throw new Error('AUTH_REQUIRED');
        const cases = await db.support.cases(uid, { orderId, offset: page * 25 });
        if (active) { setRows(cases); setError(false); }
      } catch { if (active) setError(true); }
    }
    void refresh();
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 20_000);
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { active = false; clearInterval(timer); foreground.remove(); };
  }, [orderId, page, retry]));
  if (!error && !page && rows.length === 0) return null;
  return <View>
    {error && <Pressable accessibilityRole="button" style={styles.row} onPress={() => setRetry(n => n+1)}>
      <IconLabel icon="refresh" style={styles.text}>{t('orderHelp.loadError')} {t('common.retry')}</IconLabel>
    </Pressable>}
    {rows.slice(0,25).map(row => <Pressable key={row.id} accessibilityRole="button" style={styles.row}
      onPress={() => router.push({ pathname: '/support/case/[caseId]', params: { caseId: row.id } })}>
      <IconLabel icon="chat" style={styles.text}>{t('orderHelp.conversation')} · #{row.orderCode} · {t('orderHelp.'+(row.reason ?? 'other'))}</IconLabel>
      <Text style={[styles.detail,dir.text]}>{new Intl.DateTimeFormat(locale,{ dateStyle: 'medium', timeStyle: 'short' }).format(row.lastUpdate)}
        {row.unread > 0 ? ' · '+t('profile.unread',{count:row.unread}) : ''}</Text>
    </Pressable>)}
    {page > 0 && <Pressable accessibilityRole="button" style={styles.row} onPress={() => {setRows([]); setPage(n=>n-1);}}>
      <IconLabel icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} style={styles.text}>{t('common.back')}</IconLabel></Pressable>}
    {rows.length > 25 && <Pressable accessibilityRole="button" style={styles.row} onPress={() => {setRows([]); setPage(n=>n+1);}}>
      <IconLabel icon="chevronDown" style={styles.text}>{t('inbox.loadMore')}</IconLabel></Pressable>}
  </View>;
}

const useStyles = makeStyles(c => ({
  row: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  detail: { fontSize: font.sizes.sm, color: c.ink2 },
  text: { fontSize: font.sizes.lg, color: c.sea, fontWeight: font.weights.semibold },
}));
