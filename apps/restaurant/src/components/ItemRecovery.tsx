import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Text, TextInput, View } from 'react-native';
import { canSubmitPreview, getItemRecovery, matchesSubmittedPreview, previewItemRecovery, recipeLabel, sendReviewedItemRecovery,
  type ItemRecoveryRequest, type RecoveryPreview } from '../itemRecovery';
import { getMenuItems, type MenuItem } from '../menu';
import type { RestaurantOrder } from '../orders';
import { kitchenTime } from '../kitchenTime';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';

export function ItemRecovery({ order, onHold, onResolution, onChecking }: {
  order: RestaurantOrder; onHold: (id: string) => void; onResolution: (id: string) => Promise<void>; onChecking: (checking: boolean) => void;
}) {
  const { locale, direction } = useLocale();
  const text = (en: string, ar: string) => locale === 'ar' ? ar : en;
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ItemRecoveryRequest | null>(null);
  const [read, setRead] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [menu, setMenu] = useState<MenuItem[] | null>(null);
  const [menuFailed, setMenuFailed] = useState(false);
  const [line, setLine] = useState(0);
  const [replacement, setReplacement] = useState<string | null>();
  const [query, setQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [preview, setPreview] = useState<RecoveryPreview | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [submitted, setSubmitted] = useState<RecoveryPreview | null>(null);
  const [unmatched, setUnmatched] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { onChecking(saving || submitted !== null); }, [onChecking, saving, submitted]);
  const lock = useRef(false);
  const readGeneration = useRef(0);
  const mounted = useRef(true);
  const eligible = (order.status === 'accepted' || order.status === 'preparing') &&
    (order.payment_method === 'cash_on_delivery' && order.payment_status === 'pending' || order.payment_method === 'card' && order.payment_status === 'paid');
  const held = history?.status === 'pending' || history?.status === 'expired';
  const visible = open || !!order.item_recovery_id || held || !!submitted;
  const checkHistory = visible || !eligible;
  const canDraft = eligible && open && !submitted && read === 'ready' && (!held || history?.status === 'expired')
    && (!order.item_recovery_id || history?.id === order.item_recovery_id);
  const selectedLine = held && history ? history.line_index : line;
  const snapshot = order.items[selectedLine];
  const refresh = () => setVersion(v => v + 1);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!checkHistory) return;
    const generation = ++readGeneration.current;
    let active = true;
    void getItemRecovery(order.id).then(result => {
      if (!active || generation !== readGeneration.current) return;
      setHistory(result); setRead('ready');
      if (result?.status === 'pending' || result?.status === 'expired') setOpen(true);
      if (result && result.id === order.item_recovery_id && result.status !== 'pending' && result.status !== 'expired') {
        // Re-read this ticket's authoritative status and actual replacement
        // recipe if the customer decision overtook its Realtime order update.
        void onResolution(result.id).catch(() => { if (active) setRead('failed'); });
      }
      if (submitted) {
        if (matchesSubmittedPreview(result, submitted)) {
          setSubmitted(null); setUnmatched(false); setReplacement(undefined);
          if (result.status === 'pending' || result.status === 'expired') onHold(result.id);
        } else setUnmatched(true);
      }
    }).catch(() => { if (active && generation === readGeneration.current) { setRead('failed'); setUnmatched(false); } });
    return () => { active = false; };
  }, [order.id, order.item_recovery_id, checkHistory, submitted, version, onHold, onResolution]);

  useEffect(() => {
    if (!checkHistory) return;
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    if (typeof window !== 'undefined') window.addEventListener?.('online', refresh);
    const timer = held || !!order.item_recovery_id || submitted || read === 'failed' ? setInterval(refresh, 15_000) : undefined;
    return () => { foreground.remove(); clearInterval(timer); if (typeof window !== 'undefined') window.removeEventListener?.('online', refresh); };
  }, [checkHistory, held, order.item_recovery_id, submitted, read]);

  useEffect(() => {
    if (!canDraft) return;
    let active = true;
    void getMenuItems(order.restaurant_id).then(items => {
      if (active) { setMenu(items.filter(it => it.is_available)); setMenuFailed(false); }
    }).catch(() => { if (active) { setMenu(null); setMenuFailed(true); } });
    return () => { active = false; };
  }, [canDraft, order.restaurant_id, version]);

  useEffect(() => {
    let active = true;
    setPreview(null); setPreviewFailed(false);
    if (canDraft && replacement !== undefined && snapshot) {
      void previewItemRecovery(order, selectedLine, replacement).then(value => {
        if (active) setPreview(value);
      }).catch(() => { if (active) setPreviewFailed(true); });
    }
    return () => { active = false; };
  }, [canDraft, replacement, snapshot, order.id, order.total_egp, selectedLine, history?.id, version]);

  const verified = canDraft && canSubmitPreview(order, selectedLine, replacement, history?.id ?? null, preview);
  async function send() {
    if (!verified || !preview || lock.current) return;
    lock.current = true; onChecking(true); setSaving(true); ++readGeneration.current;
    try {
      const result = await sendReviewedItemRecovery(order, preview);
      if (!mounted.current) return;
      setReplacement(undefined); setPreview(null);
      if (result) {
        setHistory(result); setRead('ready');
        if (result.status === 'pending' || result.status === 'expired') onHold(result.id);
      } else { setSubmitted(preview); setUnmatched(true); }
    } catch {
      if (mounted.current) { setSubmitted(preview); setUnmatched(false); setRead('failed'); }
    } finally { lock.current = false; if (mounted.current) setSaving(false); }
  }

  const labelStyle = { color: colors.ink, writingDirection: direction };
  function action(label: string, onPress: () => void, selected?: boolean, disabled = false, testID?: string) {
    const blocked = saving || disabled;
    return <Pressable accessibilityRole="button" disabled={blocked} accessibilityState={{ selected, disabled: blocked }}
      testID={testID} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm, backgroundColor: selected ? colors.accentSoft : undefined }} onPress={onPress}>
      <Text style={{ color: blocked ? colors.ink3 : colors.accentText, writingDirection: direction, fontWeight: '700' }}>{label}</Text>
    </Pressable>;
  }
  if (!visible && eligible) return action(text('Item unavailable', 'صنف غير متوفر'), () => { setRead('loading'); setOpen(true); });
  if (!visible && !history && read !== 'failed') return null;
  if (!visible && !history) return action(text('Check item decision history', 'تحقق من قرارات الأصناف'), () => { setOpen(true); refresh(); });
  const ineligibleReason = preview?.reason === 'different_price' ? text('The replacement has a different price.', 'سعر البديل مختلف.')
    : preview?.reason === 'unavailable' ? text('The replacement is unavailable.', 'البديل غير متاح.')
    : text('This change requires a new checkout.', 'يتطلب هذا التغيير إتمام طلب جديد.');
  const deadline = history?.expires_at ? kitchenTime(history.expires_at, locale, true) : null;
  return <View testID={'kitchen-item-recovery-' + order.id} style={{ gap: spacing.xs, padding: spacing.sm, borderColor: colors.line, borderWidth: 1 }}>
    <Text accessibilityRole="header" style={[labelStyle, { fontWeight: '700' }]}>{text('Unavailable item', 'صنف غير متوفر')}</Text>
    {history && <View accessibilityLiveRegion="polite" style={{ gap: spacing.xs }}>
      <Text style={labelStyle}>{recipeLabel(history.original_line, history.line_index, locale)}</Text>
      {history.replacement_line && <Text style={labelStyle}>{text('Suggested replacement', 'البديل المقترح')} · {history.replacement_line.name}</Text>}
      <Text style={labelStyle}>{history.status === 'expired' ? text('Decision overdue. The order remains on hold.', 'انتهت المهلة. ما زال الطلب معلقًا.')
        : history.status === 'pending' ? text('Waiting for the customer. Preparation and pickup are on hold.', 'ننتظر قرار العميل. تم تعليق التحضير والاستلام.')
        : history.status === 'approved' ? text('Customer approved the replacement', 'وافق العميل على البديل')
        : history.status === 'cancelled' ? text('The customer cancelled the order.', 'ألغى العميل الطلب.') : text('Request replaced', 'تم استبدال الطلب')}</Text>
      {held && <Text style={labelStyle}>{history.mode === 'replace' ? text('Customer decision: replace this line', 'قرار العميل: استبدال هذا الصنف')
        : text('Customer decision: cancel this order', 'قرار العميل: إلغاء الطلب بالكامل')}</Text>}
      {held && deadline && <Text style={labelStyle}>{text('Decision deadline', 'آخر موعد للقرار')} · {deadline} {text('(Cairo time)', 'بتوقيت القاهرة')}</Text>}
    </View>}
    {submitted ? <View accessibilityLiveRegion="polite">
      <Text style={labelStyle}>{unmatched ? text('No matching request was found. Review your choice again before sending.', 'لم نجد طلبًا مطابقًا. راجع اختيارك مجددًا قبل الإرسال.')
        : text('Checking whether the request reached the customer. Sending is paused.', 'نتحقق من وصول الطلب إلى العميل. تم إيقاف الإرسال مؤقتًا.')}</Text>
      {action(text('Check request', 'تحقق من الطلب'), refresh)}
      {unmatched && read === 'ready' && action(text('Review again', 'راجع مجددًا'), () => { setSubmitted(null); setUnmatched(false); setReplacement(undefined); refresh(); })}
    </View> : read === 'failed' ? action(text('Could not confirm the request. Tap to refresh.', 'تعذر تأكيد الطلب. اضغط للتحديث.'), refresh)
      : read === 'loading' ? <ActivityIndicator color={colors.accent} /> : null}
    {canDraft && <>
      <Text style={labelStyle}>{text('Unavailable line', 'الصنف غير المتوفر')}</Text>
      {order.items.map((item,i) => (!held || i === selectedLine) && <View key={i}>{action(recipeLabel(item, i, locale),
        () => { setLine(i); setReplacement(undefined); setPreview(null); }, selectedLine === i, false, 'kitchen-recovery-line-' + i)}</View>)}
      <Text style={labelStyle}>{text('Suggested replacement', 'البديل المقترح')}</Text>
      {menuFailed && <View><Text style={labelStyle}>{text('Replacement menu unavailable. You can still review a cancellation request.', 'قائمة البدائل غير متاحة. يمكنك مراجعة طلب إلغاء.')}</Text>
        {action(text('Retry menu','أعد تحميل القائمة'), refresh)}</View>}
      <TextInput accessibilityLabel={text('Find a replacement', 'ابحث عن بديل')} placeholder={text('Search menu', 'ابحث في القائمة')}
        value={query} onChangeText={value => { setQuery(value); setReplacement(undefined); setPreview(null); }} style={{ minHeight:44, color: colors.ink, borderColor: colors.line, borderWidth: 1, paddingHorizontal: spacing.sm }} />
      {action(text('No replacement · ask to cancel', 'لا يوجد بديل · طلب الإلغاء'), () => setReplacement(null), replacement === null)}
      {(menu ?? []).filter(it => it.id !== snapshot?.itemId && it.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).slice(0,8)
        .map(it => <View key={it.id}>{action(it.name + ' · ' + it.price_egp + ' ' + text('EGP','ج.م.'), () => setReplacement(it.id), replacement === it.id)}</View>)}
      {replacement !== undefined && <View accessibilityLiveRegion="polite">
        {previewFailed ? action(text('Could not verify this choice. Try again.', 'تعذّر التحقق من هذا الاختيار. حاول مرة أخرى.'), refresh)
          : !preview ? <ActivityIndicator color={colors.accent} /> : preview.previous_id !== (history?.id ?? null)
            ? action(text('The decision changed. Refresh this ticket.', 'تغيّر القرار. حدّث هذا الطلب.'), refresh) : <Text style={labelStyle}>{verified
            ? replacement === null ? text('The customer will be asked to cancel the entire order.', 'سيُطلب من العميل إلغاء الطلب بالكامل.')
              : text('This replacement keeps the order total unchanged.', 'يبقى إجمالي الطلب كما هو مع هذا البديل.')
            : ineligibleReason + ' ' + text('Choose another dish or explicitly ask to cancel.', 'اختر صنفًا آخر أو اطلب الإلغاء صراحةً.')}</Text>}
      </View>}
      {action(text('Send to customer', 'إرسال للعميل'), send, undefined, !verified, 'kitchen-send-item-decision')}
    </>}
    {eligible && !held && !order.item_recovery_id && !submitted && action(text('Close', 'إغلاق'), () => { setOpen(false); setReplacement(undefined); })}
  </View>;
}
