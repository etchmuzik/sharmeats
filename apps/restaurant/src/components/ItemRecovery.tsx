import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { getMenuItems, type MenuItem } from '../menu';
import { getItemRecovery, proposeItemRecovery, type ItemRecoveryRequest, type RestaurantOrder } from '../orders';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';

export function ItemRecovery({ order }: { order: RestaurantOrder }) {
  const { locale } = useLocale();
  const text = (en: string, ar: string) => locale === 'ar' ? ar : en;
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [proposal, setProposal] = useState<ItemRecoveryRequest | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuFailed, setMenuFailed] = useState(false);
  const [line, setLine] = useState(0);
  const [replacement, setReplacement] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const held = proposal?.status === 'pending' || proposal?.status === 'expired';
  const visible = open || !!order.item_recovery_id || held;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    Promise.all([getItemRecovery(order.id), getMenuItems(order.restaurant_id).catch(() => null)])
      .then(([history, items]) => {
        if (!active) return;
        const available = items?.filter(i => i.is_available) ?? [];
        setProposal(history); setMenu(available); setMenuFailed(items === null); setFailed(false);
        setReplacement(selected => available.some(item => item.id === selected) ? selected : null);
        if (history?.status === 'pending' || history?.status === 'expired') { setLine(history.line_index); setOpen(true); }
      }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order.id, order.restaurant_id, order.item_recovery_id, visible, version]);
  useEffect(() => {
    if (!held) return;
    const timer = setInterval(() => setVersion(v => v + 1), 20_000);
    return () => clearInterval(timer);
  }, [held]);

  async function send() {
    if (lock.current || !order.items[line]) return;
    lock.current = true; setSaving(true);
    try {
      const data = await proposeItemRecovery(order, line, replacement, proposal?.id ?? null);
      setProposal(data); setReplacement(null); setQuery(''); setFailed(false);
    } catch { setFailed(true); }
    finally { lock.current = false; setSaving(false); }
  }
  function action(label: string, onPress: () => void, selected?: boolean) {
    return <Pressable key={label} accessibilityRole="button" disabled={saving} accessibilityState={{ selected, disabled: saving }}
      style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm, backgroundColor: selected ? colors.accentSoft : undefined }} onPress={onPress}>
      <Text style={{ color: colors.accentText, fontWeight: '700' }}>{label}</Text>
    </Pressable>;
  }
  if (!visible) return action(text('Item unavailable', 'صنف غير متوفر'), () => setOpen(true));
  return <View style={{ gap: spacing.xs, padding: spacing.sm, borderColor: colors.line, borderWidth: 1 }}>
    <Text style={{ color: colors.ink, fontWeight: '700' }}>{text('Unavailable item', 'صنف غير متوفر')}</Text>
    {failed ? action(text('Could not confirm the request. Tap to refresh.', 'تعذر تأكيد الطلب. اضغط للتحديث.'), () => setVersion(v => v + 1)) :
      loading ? <ActivityIndicator color={colors.accent} /> : <>
        {held && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink }}>
          {proposal.status === 'expired' ? text('Decision overdue. The order remains on hold.', 'انتهت المهلة. ما زال الطلب معلقًا.') :
            text('Waiting for the customer. Preparation and pickup are on hold.', 'ننتظر قرار العميل. تم تعليق التحضير والاستلام.')}
          {proposal.replacement_line?.name ? ' · '+proposal.replacement_line.name : ''}
        </Text>}
        {proposal?.status === 'approved' && <Text accessibilityLiveRegion="polite" style={{color:colors.ink}}>
          {text('Customer approved the replacement', 'وافق العميل على البديل')} · {proposal.replacement_line?.name}
        </Text>}
        {proposal?.status === 'cancelled' && <Text accessibilityLiveRegion="polite" style={{color:colors.ink}}>{text('The customer cancelled the order.', 'ألغى العميل الطلب.')}</Text>}
        {proposal?.status !== 'cancelled' && (!held || proposal.status === 'expired') && <>
          <Text style={{ color: colors.ink }}>{text('Unavailable line', 'الصنف غير المتوفر')}</Text>
          {order.items.map((item,i) => (!held || i === line) && <View key={i}>{action(`${i+1}. ${item.quantity}× ${item.name} ${[...(item.modifierChoices ?? []).map(choice => choice.optionName), item.notes].filter(Boolean).join(' · ')}`,
            () => { setLine(i); setReplacement(null); }, line===i)}</View>)}
          <Text style={{ color: colors.ink }}>{text('Suggested replacement', 'البديل المقترح')}</Text>
          {menuFailed && <View>
            <Text accessibilityLiveRegion="polite" style={{color:colors.ink}}>{text('The replacement menu is unavailable. You can still ask the customer to cancel.', 'قائمة البدائل غير متاحة. لا يزال بإمكانك طلب الإلغاء من العميل.')}</Text>
            {action(text('Retry menu','أعد تحميل القائمة'), () => setVersion(v => v + 1))}
          </View>}
          <TextInput accessibilityLabel={text('Find a replacement', 'ابحث عن بديل')} placeholder={text('Search menu', 'ابحث في القائمة')}
            value={query} onChangeText={value => { setQuery(value); setReplacement(null); }} style={{ minHeight:44, color: colors.ink, borderColor: colors.line, borderWidth: 1, paddingHorizontal:spacing.sm }} />
          {action(text('No replacement · ask to cancel', 'لا يوجد بديل · طلب الإلغاء'), () => setReplacement(null), replacement===null)}
          {menu.filter(it => it.id !== order.items[line]?.itemId && it.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).slice(0,8)
            .map(it => <View key={it.id}>{action(it.name+' · '+it.price_egp+' '+text('EGP','ج.م.'), () => setReplacement(it.id), replacement===it.id)}</View>)}
          <Text style={{ color: colors.ink2 }}>{text('The customer has 10 minutes to review. Changes to price or customization require a new checkout.', 'لدى العميل ١٠ دقائق للمراجعة. تغيير السعر أو التخصيص يتطلب طلبًا جديدًا.')}</Text>
          {action(text('Send to customer', 'إرسال للعميل'), send)}
        </>}
      </>}
    {!held && !order.item_recovery_id && action(text('Close', 'إغلاق'), () => setOpen(false))}
  </View>;
}
