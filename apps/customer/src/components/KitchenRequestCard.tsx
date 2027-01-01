import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { db } from '../data';
import { allowedItemDecisions, confirmItemDecision, readCurrentItemRecovery, remainingOrderItems, type ItemDecision, type ItemRecovery, type RecoveryLine } from '../data/orderItemRecovery';
import type { Order } from '../data/types';
import { useReorder } from '../hooks/useReorder';
import { useT } from '../i18n';
import { trackingCopy } from '../lib/trackingCopy';
import { useDirection } from '../lib/direction';
import { formatEgp, formatNumber } from '../lib/format';
import { confirmedDeliveryTime } from '../lib/openHours';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import type { IconName } from './Icon';
import { IconLabel } from './IconLabel';
import { makeStyles } from '../themeProvider';

export function KitchenRequestCard({ order, now, onChanged }: { order: Order; now: number; onChanged: (decision: ItemRecovery) => void }) {
  const { id: orderId, restaurantId, status } = order;
  const { checking, review } = useReorder('kitchen_cancellation');
  const t = trackingCopy(useT(), order.verticalId, restaurantId);
  const dir = useDirection();
  const locale = useSession(s => s.locale);
  const router = useRouter();
  const styles = useStyles();
  const [proposal, setProposal] = useState<ItemRecovery | null>(null);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; decision: ItemDecision } | null>(null);
  const [sending, setSending] = useState(false);
  const sequence = useRef(0);
  const writing = useRef<object | null>(null);
  const consumed = useRef<typeof confirm>(null);
  const mounted = useRef(false);
  const lastConfirmed = useRef('');
  const onOrderChanged = useRef(onChanged);
  useEffect(() => { onOrderChanged.current = onChanged; }, [onChanged]);
  const updateReceipt = useCallback((current: ItemRecovery | null) => {
    if (current?.status !== 'approved' && current?.status !== 'cancelled') return;
    const receipt = current.id + '/' + current.status;
    if (lastConfirmed.current === receipt) return;
    lastConfirmed.current = receipt;
    onOrderChanged.current(current);
  }, []);

  const refresh = useCallback(async () => {
    if (writing.current) return;
    const version = ++sequence.current;
    try {
      const current = await readCurrentItemRecovery(db.orders, orderId);
      if (!mounted.current || version !== sequence.current) return;
      setProposal(current);
      updateReceipt(current);
      setError(false);
      setConfirm(selected => selected?.id === current?.id ? selected : null);
    } catch {
      if (!mounted.current || version !== sequence.current) return;
      setConfirm(null);
      setError(true);
    }
  }, [orderId, updateReceipt]);

  useEffect(() => {
    mounted.current = true;
    lastConfirmed.current = '';
    setProposal(null);
    setConfirm(null);
    setSending(false);
    setError(false);
    return () => { mounted.current = false; writing.current = null; sequence.current++; };
  }, [orderId]);

  useEffect(() => {
    void refresh();
    const resume = () => { if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') void refresh(); };
    const timer = setInterval(resume, 30_000);
    const state = AppState.addEventListener('change', value => { if (value === 'active') void refresh(); });
    if (typeof window !== 'undefined') window.addEventListener?.('online', resume);
    return () => {
      clearInterval(timer);
      state.remove();
      if (typeof window !== 'undefined') window.removeEventListener?.('online', resume);
    };
  }, [refresh, status]);

  const submit = async () => {
    if (writing.current || !proposal || !confirm || consumed.current === confirm || confirm.id !== proposal.id
      || proposal.order_id !== orderId || !allowedItemDecisions(proposal, Date.now()).includes(confirm.decision)) return;
    const intent = confirm;
    writing.current = intent;
    consumed.current = intent;
    ++sequence.current;
    setSending(true);
    setError(false);
    const isCurrent = () => mounted.current && writing.current === intent;
    try {
      const result = await confirmItemDecision(db.orders, orderId, intent.id, intent.decision, isCurrent);
      if (!isCurrent()) return;
      setProposal(result.proposal);
      setConfirm(null);
      setError(result.attempted && !result.confirmed && result.proposal?.id === intent.id);
      if (result.confirmed) updateReceipt(result.proposal);
    } catch {
      if (!isCurrent()) return;
      setConfirm(null);
      setError(true);
    } finally {
      if (isCurrent()) { writing.current = null; setSending(false); }
    }
  };

  if (!proposal && !error) return null;
  if (proposal && proposal.order_id !== orderId) return null;
  const actions = proposal && !error ? allowedItemDecisions(proposal, now) : [];
  const pending = proposal?.status === 'pending';
  const expired = proposal?.status === 'expired' || (pending && Date.parse(proposal.expires_at) <= now);
  const selected = confirm && actions.includes(confirm.decision) && confirm.id === proposal?.id ? confirm.decision : null;
  const remaining = proposal && !error ? remainingOrderItems(order, proposal) : [];
  const button = (icon: IconName, label: string, onPress: () => void, primary = false, disabled = false) => (
    <Pressable onPress={onPress} disabled={sending || disabled} accessibilityState={{ disabled: sending || disabled }} accessibilityRole="button" accessibilityLabel={label}
      style={[styles.action, primary && styles.primary]}>
      <IconLabel icon={icon} style={[styles.label, primary && styles.primaryLabel]}>{label}</IconLabel>
    </Pressable>
  );
  const line = (heading: string, value: RecoveryLine) => (
    <View style={styles.line}><Text style={[styles.caption, dir.text]}>{heading}</Text>
      <Text style={[styles.text, dir.text]}>{formatNumber(value.quantity, locale)} × {value.name}</Text>
      {!!value.description && <Text style={[styles.text, dir.text]}>{value.description}</Text>}
      {!!value.flags?.length && <Text style={[styles.text, dir.text]}>{value.flags.map(flag => t('flag.' + flag)).join(' · ')}</Text>}
      {(value.modifierChoices ?? []).map((choice, index) => (
        <Text key={index} style={[styles.text, dir.text]}>{choice.modifierName} · {choice.optionName}</Text>
      ))}
      {!!value.notes && <Text style={[styles.text, dir.text]}>{value.notes}</Text>}
    </View>
  );

  return <View testID="order-kitchen-request" style={styles.card}>
    <Text accessibilityRole="header" style={[styles.heading, dir.text]}>{t('substitution.title')}</Text>
    {error && <View accessibilityLiveRegion="polite">
      <Text style={[styles.text, dir.text]}>{t('substitution.syncError')}</Text>
      {button('refresh', t('common.retry'), () => void refresh())}
    </View>}
    {proposal && <>
      {!error && <Text accessibilityLiveRegion="polite" style={[styles.text, dir.text]}>{t(
        proposal.status === 'approved' ? 'substitution.approved' : proposal.status === 'cancelled' ? 'substitution.cancelled'
        : expired ? 'substitution.expired' : proposal.mode === 'replace' ? 'substitution.pending' : 'substitution.unavailable'
      )}</Text>}
      {line(t('substitution.original'), proposal.original_line)}
      {proposal.mode === 'replace' && proposal.replacement_line && line(t('substitution.suggested'), proposal.replacement_line)}
      <Text style={[styles.text, dir.text]}>{t('substitution.originalTotal', { total: formatEgp(proposal.order_total_egp, locale) })}</Text>
      {proposal.mode === 'replace' && proposal.proposed_total_egp !== null && (
        <Text style={[styles.label, dir.text]}>{t('substitution.newTotal', { total: formatEgp(proposal.proposed_total_egp, locale) })}</Text>
      )}
      {!error && pending && !expired && <Text style={[styles.caption, dir.text]}>
        {t('substitution.deadline', { time: confirmedDeliveryTime(Date.parse(proposal.expires_at), locale) })}
      </Text>}
      {!error && proposal.refund_status !== 'not_needed' && <Text style={[styles.text, dir.text]}>
        {t(proposal.refund_status === 'refunded' ? 'substitution.refunded' : proposal.refund_status === 'processing' ? 'substitution.refundProcessing' : 'substitution.refundReview')}
      </Text>}
      {selected ? <>
        <Text style={[styles.text, dir.text]}>{t(selected === 'approve' ? 'substitution.confirmApproval' : 'substitution.confirmCancellation')}</Text>
        {button(selected === 'approve' ? 'check' : 'close', t(selected === 'approve' ? 'substitution.approve' : 'substitution.cancel'), () => void submit(), true)}
        {button(dir.isRtl ? 'chevronForward' : 'chevronBack', t('common.back'), () => setConfirm(null))}
      </> : <>
        {actions.includes('approve') && button('orderReceipt', t('substitution.reviewReplacement'), () => setConfirm({ id: proposal.id, decision: 'approve' }), true)}
        {actions.includes('cancel_order') && button('warning', t('substitution.reviewCancellation'), () => setConfirm({ id: proposal.id, decision: 'cancel_order' }))}
      </>}
      {remaining.length > 0 && <>
        <Text style={[styles.text, dir.text]}>{t('substitution.remainingHint')}</Text>
        {button('cart', t('substitution.reviewRemaining'), () => void review({ ...order, items: remaining }), true, checking !== null)}
      </>}
      {!error && proposal.status === 'cancelled' && button('dish', t('orders.reorderOpenMenu'), () => router.push(`/restaurant/${restaurantId}`))}
    </>}
  </View>;
}

const useStyles = makeStyles(colors => ({
  card: { padding: 16, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, marginBottom: 14, gap: 8 },
  line: { paddingVertical: 6, gap: 2 },
  heading: { color: colors.ink, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
  text: { color: colors.ink, fontSize: font.sizes.base },
  caption: { color: colors.ink2, fontSize: font.sizes.sm },
  action: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: radius.md },
  primary: { backgroundColor: colors.ink },
  label: { color: colors.ink, fontWeight: font.weights.bold },
  primaryLabel: { color: colors.onInk },
}));
