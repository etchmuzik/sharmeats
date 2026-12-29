import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { OrderSupportThreads } from './OrderSupportThreads';
import { db } from '../data';
import { Icon } from './Icon';
import { IconLabel } from './IconLabel';
import { useT } from '../i18n';
import { trackingCopy } from '../lib/trackingCopy';
import type { Order } from '../data/types';
import { useDirection } from '../lib/direction';
import { orderSupportReasons, submitOrderReport, type OrderSupportReason } from '../lib/orderSupport';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';

export function OrderSupportForm({ orderId }: { orderId: string }) {
  const router = useRouter();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  const [order, setOrder] = useState<Pick<Order, 'shortCode' | 'verticalId'> | null>(null);
  const t = trackingCopy(useT(), order?.verticalId);
  const [lookup, setLookup] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [reason, setReason] = useState<OrderSupportReason | null>(null);
  const [detail, setDetail] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    let active = true;
    setLookup('loading');
    db.orders.get(orderId).then((item) => {
      if (!active) return;
      setOrder(item);
      setLookup(item ? 'ready' : 'missing');
    }).catch(() => { if (active) setLookup('error'); });
    return () => { active = false; };
  }, [orderId, attempt]);

  const send = async () => {
    if (!order || !reason || locked.current) return;
    locked.current = true;
    setSending(true);
    setFailed(false);
    try {
      const body = [t('orderHelp.' + reason), detail.trim()].filter(Boolean).join('\n');
      const receipt = await submitOrderReport(await db.auth.currentUserId(), { orderId, reason, body }, db.support.postOrderReport);
      router.replace({ pathname: '/support', params: { orderId, orderCode: order.shortCode, caseId: receipt.caseId, reason } });
    } catch {
      setFailed(true);
    } finally {
      locked.current = false;
      setSending(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={[styles.title, dir.text]}>
        {order ? t('orderHelp.title', { code: order.shortCode }) : t('orderHelp.report')}
      </Text>
      {lookup === 'loading' && <ActivityIndicator color={colors.accent} />}
      {lookup === 'missing' && <Text accessibilityRole="alert" style={[styles.label, dir.text]}>{t('order.notFoundBody')}</Text>}
      {lookup === 'error' && <>
        <Text accessibilityRole="alert" style={[styles.label, dir.text]}>{t('orderHelp.loadError')}</Text>
        <Pressable accessibilityRole="button" style={styles.button} onPress={() => setAttempt(n => n + 1)}>
          <IconLabel icon="refresh" style={styles.action}>{t('common.retry')}</IconLabel>
        </Pressable>
      </>}
      {lookup === 'ready' && <>
        <OrderSupportThreads orderId={orderId} verticalId={order?.verticalId} />
        <Text style={[styles.label, dir.text]}>{t('orderHelp.reason')}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('orderHelp.reason')} style={[styles.choices, dir.row]}>
          {orderSupportReasons.map(value => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: reason === value, disabled: sending }}
              style={[styles.choice, dir.row, reason === value && styles.selected]} disabled={sending}
              onPress={() => { setReason(value); setFailed(false); }}>
              {reason === value && <Icon name="check" size={16} color={colors.onInk} />}
              <Text style={[styles.label, reason === value && styles.selectedText]}>{t('orderHelp.' + value)}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={[styles.label, dir.text]}>{t('orderHelp.details')}</Text>
        <TextInput accessibilityLabel={t('orderHelp.details')} value={detail} onChangeText={setDetail}
          maxLength={1600} editable={!sending} multiline style={[styles.input, dir.text]} />
        {failed && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.error, dir.text]}>{t('orderHelp.sendError')}</Text>}
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: !reason || sending, busy: sending }}
          style={[styles.button, (!reason || sending) && styles.disabled]} disabled={!reason || sending} onPress={send}>
          {sending ? <ActivityIndicator color={colors.onInk} /> : <IconLabel icon="send" style={styles.action}>{t('orderHelp.send')}</IconLabel>}
        </Pressable>
      </>}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: radius.xl, padding: 16, gap: 12 },
  title: { color: c.ink, fontSize: font.sizes['2xl'], fontWeight: font.weights.bold },
  label: { color: c.ink, fontSize: font.sizes.lg },
  choices: { flexWrap: 'wrap', gap: 8 },
  choice: { alignItems: 'center', gap: 5, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', borderColor: c.line2, borderWidth: 1, borderRadius: radius.lg },
  selected: { backgroundColor: c.ink, borderColor: c.ink },
  selectedText: { color: c.onInk },
  input: { color: c.ink, backgroundColor: c.bg, minHeight: 72, padding: 12, textAlignVertical: 'top', borderWidth: 1, borderColor: c.line2, borderRadius: radius.lg },
  error: { color: c.red, fontSize: font.sizes.lg },
  button: { minHeight: 44, backgroundColor: c.ink, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 10, borderRadius: radius.lg },
  action: { color: c.onInk, fontWeight: font.weights.bold, fontSize: font.sizes.lg },
  disabled: { opacity: 0.5 },
}));
