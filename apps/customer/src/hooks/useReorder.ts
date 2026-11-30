import { useCallback, useRef, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { useOrderAlert } from '../components/OrderAlert';
import { db } from '../data';
import type { Order, SavedOrder } from '../data/types';
import { success } from '../haptics';
import { useT } from '../i18n';
import { track } from '../lib/analytics';
import { formatEgp } from '../lib/format';
import { availabilityLabel, effectiveIsOpen } from '../lib/openHours';
import { isVerticalDenial, prepareReorder } from '../lib/prepareCart';
import { describeReorderChanges } from '../lib/reorderCheck';
import { decideReorder, reorderConsent, type ReorderConsent } from '../lib/reorderConsent';
import { useCart } from '../store/cart';
import { useSession } from '../store/session';

type RepeatOrder = Pick<SavedOrder, 'id' | 'restaurantId' | 'restaurantName' | 'items'> & Pick<Order, 'kitchenNotes' | 'aggregateAllergens'>;

export function useReorder(origin: 'orders_tab' | 'saved_preset' | 'kitchen_cancellation') {
  const router = useRouter();
  const t = useT();
  const alert = useOrderAlert();
  const [checking, setChecking] = useState<string | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  useFocusEffect(useCallback(() => {
    setChecking(null);
    return () => { generation.current++; busy.current = false; };
  }, []));

  async function review(order: RepeatOrder, consent?: ReorderConsent) {
    if (busy.current) return;
    const token = ++generation.current;
    const identity = useSession.getState();
    const active = () => generation.current === token && useSession.getState().phone === identity.phone
      && useSession.getState().isSignedIn === identity.isSignedIn;
    const cancel = { text: t('common.cancel'), style: 'cancel' as const };
    const retry = { text: t('common.retry'), onPress: () => { if (active()) void review(order); } };
    const menu = { text: t('orders.reorderOpenMenu'), onPress: () => {
      if (active()) router.push(`/restaurant/${order.restaurantId}`);
    } };
    const checkout = () => alert(t('orders.reorderTitle'), t('orders.reorderPending'), [
      cancel, { text: t('orders.reorderReviewCheckout'), onPress: () => { if (active()) router.push('/checkout'); } },
    ]);
    busy.current = true;
    setChecking(order.id);
    try {
      if (useCart.getState().checkoutKey) { checkout(); return; }
      if (order.items.some(item => (item.modifierChoices ?? []).some(choice => !choice.optionId))) {
        alert(t('orders.reorderTitle'), t('orders.reorderNeedsRebuild'), [cancel, menu]);
        return;
      }
      const [prepared, restaurant] = await Promise.all([
        prepareReorder(order.restaurantId, order.items, async () => (await db.menus.forRestaurant(order.restaurantId)).items),
        db.restaurants.get(order.restaurantId),
      ]);
      if (!active()) return;
      const cart = useCart.getState();
      const action = decideReorder(cart, prepared, consent);
      if (action === 'recover') { checkout(); return; }
      if (action === 'loading') { alert(t('orders.reorderTitle'), t('orders.reorderLoadingCart'), [cancel, retry]); return; }
      if (!restaurant) { alert(t('orders.reorderTitle'), t('orders.reorderUnavailableNow')); return; }
      if (!effectiveIsOpen(restaurant)) {
        alert(restaurant.name, t(availabilityLabel(restaurant)), [cancel, menu]); return;
      }
      if (!consent) track('reorder_prepared', {
        source: origin, prepared_by: prepared.source,
        outcome: prepared.allGone ? 'all_unavailable' : prepared.changes.length ? 'changed' : 'exact',
        change_count: prepared.changes.length, line_count: prepared.lines.length,
      });
      if (action === 'unavailable') { alert(t('orders.reorderTitle'), t('orders.reorderAllGone'), [cancel, menu]); return; }
      if (action === 'apply') {
        cart.loadFromOrder({
          restaurantId: order.restaurantId, restaurantName: restaurant.name, lines: prepared.lines,
          kitchenNotes: order.kitchenNotes, aggregateAllergens: order.aggregateAllergens,
        });
        if (origin === 'orders_tab') success();
        router.push('/(tabs)/cart');
        return;
      }
      const occupied = cart.lines.length > 0;
      const approved = reorderConsent(cart, prepared);
      const venueName = (name: string) => identity.locale === 'ar' ? '\u2068' + name + '\u2069' : name;
      const replacement = cart.restaurantId === order.restaurantId || !cart.restaurantName
        ? t('orders.reorderSameKitchen')
        : t('orders.reorderReplaceBody', { current: venueName(cart.restaurantName), next: venueName(restaurant.name) });
      const message = [
        occupied && replacement,
        describeReorderChanges(prepared.changes, t, amount => formatEgp(amount, identity.locale)),
      ].filter(Boolean).join('\n\n') || t('orders.reorderCartChanged');
      alert(t(occupied ? 'orders.reorderReplaceTitle' : 'orders.reorderChangesTitle'), message, [
        { text: t(occupied ? 'orders.reorderKeep' : 'common.cancel'), style: 'cancel' },
        { text: t(occupied ? 'orders.reorderReplace' : 'orders.reorderContinue'), onPress: () => {
          if (active()) void review(order, approved);
        } },
      ]);
    } catch (error) {
      if (!active()) return;
      if (isVerticalDenial(error)) alert(t('orders.reorderTitle'), t('orders.reorderUnavailableNow'));
      else alert(t('orders.reorderTitle'), t('orders.reorderCheckFailed'), [cancel, retry]);
    } finally {
      if (generation.current === token) { busy.current = false; setChecking(null); }
    }
  }
  return { review, checking };
}
