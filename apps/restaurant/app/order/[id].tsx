import { EditorialTitle } from '../../src/components/CoastalType';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToast } from '../../src/components/Toast';
import { Icon } from '../../src/components/Icon';
import { ItemRecovery } from '../../src/components/ItemRecovery';
import { HandoffRequest } from '../../src/components/HandoffRequest';
import { KitchenTargets } from '../../src/components/KitchenTargets';
import { AllergenBanner } from '../../src/components/AllergenBanner';
import { ContactButtons } from '../../src/components/ContactButtons';
import {
  advanceStatus,
  isVisible,
  kitchenAddress,
  kitchenChoices,
  getMyKitchen,
  getOrder,
  subscribeOrders,
  type RestaurantOrder,
} from '../../src/orders';
import { font, radius, spacing } from '../../src/theme';
import { makeStyles, useThemeColors } from '../../src/themeProvider';
import { useLocale } from '../../src/locale';
import { kitchenTime } from '../../src/kitchenTime';
import { captureError } from '../../src/lib/crash';
import { operationalErrorKey } from '../../src/operationalErrors';

/**
 * Full order detail for the kitchen: the authoritative allergen briefing, every
 * line with its modifiers / per-item allergens / notes, the order-wide kitchen
 * note, delivery address, and contact entry points (call + in-app chat).
 */
export default function OrderDetail() {
  const colors = useThemeColors();
  const styles = useDetailStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { toast } = useToast();
  const { direction, t, locale } = useLocale();

  const [order, setOrder] = useState<RestaurantOrder | null>(null);
  const [brandTag, setBrandTag] = useState<string | undefined>(undefined);

  // Same rule as the queue: only multi-brand kitchens tag; a single-brand
  // merchant never sees a chip. Failure means no chip, never a broken screen.
  useEffect(() => {
    if (!order?.restaurant_id) return;
    getMyKitchen()
      .then((k) => {
        if (k?.isMultiBrand) {
          setBrandTag(k.brands.find((b) => b.restaurantId === order.restaurant_id)?.shortName);
        }
      })
      .catch(() => {});
  }, [order?.restaurant_id]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [accepting, setAccepting] = useState(false);
  const acceptLock = useRef(false);

  useEffect(() => {
    let current = true;
    setOrder(null);
    setLoadFailed(false);
    setLoading(true);
    async function load() {
      try {
        const row = id ? await getOrder(id) : null;
        if (current) setOrder(row);
      } catch (error) {
        captureError(error, { where: 'restaurant.order.load', orderId: id });
        if (current) setLoadFailed(true);
      } finally {
        if (current) setLoading(false);
      }
    }
    void load();
    return () => { current = false; };
  }, [id, retry]);

  async function accept(orderId: string) {
    if (acceptLock.current) return;
    acceptLock.current = true;
    setAccepting(true);
    try {
      await advanceStatus(orderId, 'accepted');
      setOrder(previous => previous?.id === orderId && previous.status === 'placed'
        ? { ...previous, status: 'accepted' } : previous);
    } catch (error) {
      captureError(error, { where: 'restaurant.order.accept', orderId });
      toast(t(operationalErrorKey('orderUpdate')), 'error');
      setRetry(value => value + 1);
    } finally {
      acceptLock.current = false;
      setAccepting(false);
    }
  }

  // Keep the detail live: if the order changes (status, etc.) reflect it here.
  useEffect(() => {
    if (!order) return;
    const unsub = subscribeOrders(
      order.restaurant_id,
      `detail:${order.id}`,
      (row) => {
        if (row.id === order.id) setOrder((prev) => (prev ? { ...prev, ...row } : prev));
      },
      () => {
        getOrder(order.id)
          .then((row) => {
            if (row) setOrder(row);
          })
          .catch(() => {});
      },
    );
    return unsub;
  }, [order?.id, order?.restaurant_id]);

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }

  if (!order) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.bg, gap: spacing.md, direction }}>
        <Text style={{ fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink }}>{loadFailed ? t(operationalErrorKey('orderLoad')) : t('detail.notFound')}</Text>
        {loadFailed && <Pressable accessibilityRole="button" onPress={() => setRetry(value => value + 1)} style={{ padding: spacing.md }}>
          <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('home.retry')}</Text>
        </Pressable>}
        <Pressable onPress={() => router.back()} style={{ padding: spacing.md }}>
          <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('detail.goBack')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View testID={'kitchen-detail-' + order.id} style={{ flex: 1, backgroundColor: colors.bg, direction }}>
      <View style={{ backgroundColor: colors.masthead }}>
        <View style={styles.ticketHeader}>
          <View style={styles.ticketIdentity}>
            {brandTag && (
              <View accessibilityLabel={t('order.brandA11y', { brand: brandTag })} style={styles.brandTag}>
                <Text style={{ color: colors.accentDark, fontSize: font.sizes.sm, fontWeight: '700' }}>{brandTag}</Text>
              </View>
            )}
            <Text accessibilityRole="header" selectable style={styles.code}>{order.short_code}</Text>
            <Text style={[styles.metadata, { writingDirection: direction }]}>
              {kitchenTime(order.placed_at, locale)}
              {' · '}{t(`status.${order.status}`)}
            </Text>
            {order.scheduled_for && (
              <Text style={[styles.metadata, { writingDirection: direction }]}>
                {t('order.scheduled', { time: kitchenTime(order.scheduled_for, locale, true) })}
              </Text>
            )}
          </View>
          <Text selectable style={styles.total}>{order.total_egp} EGP</Text>
        </View>
      </View>

      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing.xxl }]}
      >
        {/* Allergy briefing — first, so it can't be missed. */}
        <AllergenBanner allergens={order.aggregate_allergens} />
        <KitchenTargets order={order} />

        {/* Items */}
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.md }}>
          <EditorialTitle accessibilityRole="header" style={[styles.sectionTitle, { writingDirection: direction }]}>
            {t('detail.items')}
          </EditorialTitle>
          {order.items?.map((it, i) => (
            <View key={i} testID={`kitchen-line-${i}`} style={[styles.item, i > 0 && styles.divider]}>
              <Text selectable style={{ fontSize: font.sizes.lg, fontWeight: '600', color: colors.ink, writingDirection: direction }}>
                <Text style={{ color: colors.accentText, fontWeight: '800' }}>{it.quantity}× </Text>
                {it.name}
              </Text>
              {it.modifierChoices && it.modifierChoices.length > 0 ? (
                <Text style={{ fontSize: font.sizes.sm, color: colors.ink3, marginStart: spacing.md }}>
                  {kitchenChoices(it).join(direction === 'rtl' ? '، ' : ', ')}
                </Text>
              ) : null}
              {it.allergens && it.allergens.length > 0 ? (
                <Text style={{ fontSize: font.sizes.sm, color: colors.redText, marginStart: spacing.md, fontWeight: '700' }}>
                  {t('detail.contains', {
                    allergens: it.allergens.map((allergen) => t(`allergen.${allergen}`)).join(', '),
                  })}
                </Text>
              ) : null}
              {/* Matches the allergen warning's shape deliberately: staff already
                  scan this column for "something about this line needs care".
                  States the ACTION, not just the property — the person packing
                  the bag needs to know to verify, not merely that it is Rx. */}
              {it.requiresPrescription ? (
                <Text
                  style={{ fontSize: font.sizes.sm, color: colors.redText, marginStart: spacing.md, fontWeight: '800' }}
                  accessibilityRole="text">
                  {t('detail.rx')}
                </Text>
              ) : null}
              {it.notes ? (
                <Text style={{ fontSize: font.sizes.sm, color: colors.amberText, marginStart: spacing.md }}>
                  “{it.notes}”
                </Text>
              ) : null}
            </View>
          ))}
        </View>

        {/* Kitchen note */}
        {order.kitchen_notes ? (
          <View style={{ backgroundColor: colors.amberSoft, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm }}>
            <Text style={{ fontSize: font.sizes.xs, fontWeight: '700', color: colors.amberText }}>{t('detail.kitchenNote')}</Text>
            <Text style={{ fontSize: font.sizes.base, color: colors.amberText }}>{order.kitchen_notes}</Text>
          </View>
        ) : null}

        {order.handoff_issue_id && ['accepted','preparing','ready'].includes(order.status) &&
          <HandoffRequest key={order.handoff_issue_id} orderId={order.id} issueId={order.handoff_issue_id} />}
        {['accepted', 'preparing'].includes(order.status) && <ItemRecovery order={order} />}

        {order.status === 'placed' && isVisible(order) && (
          <Pressable accessibilityRole="button" disabled={accepting}
            accessibilityLabel={t('order.acceptA11y', { code: order.short_code })} onPress={() => accept(order.id)}
            style={{ alignItems: 'center', backgroundColor: colors.accentDark, borderRadius: radius.md, padding: spacing.md }}>
            <Text style={{ color: colors.onInk, fontWeight: '800' }}>{t('order.acceptNow')}</Text>
          </Pressable>
        )}

        {/* Delivery */}
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.sm }}>
          <EditorialTitle accessibilityRole="header" style={[styles.sectionTitle, { writingDirection: direction }]}>
            {t('detail.delivery')}
          </EditorialTitle>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon name="location" size={14} color={colors.ink3} />
            <Text style={{ flex: 1, fontSize: font.sizes.base, color: colors.ink }}>{kitchenAddress(order.address_snapshot, t)}</Text>
          </View>
          <Text style={{ fontSize: font.sizes.xs, color: colors.ink3 }}>
            {order.fulfillment_type === 'self_delivery'
              ? t('fulfillment.selfLabel')
              : t('fulfillment.platformLabel')}{' '}
            ·{' '}
            {order.payment_method === 'cash_on_delivery'
              ? t('payment.cashLabel')
              : t('payment.cardLabel', {
                  status: t(`payment.status.${order.payment_status}`),
                })}
          </Text>
        </View>

        {/* Contact */}
        <View style={{ gap: spacing.sm }}>
          <EditorialTitle accessibilityRole="header" style={[styles.sectionTitle, { writingDirection: direction }]}>
            {t('detail.contact')}
          </EditorialTitle>
          <ContactButtons orderId={order.id} customerPhone={order.customer_phone} />
        </View>
      </ScrollView>
    </View>
  );
}

const useDetailStyles = makeStyles((colors) => ({
  ticketHeader: {
    width: '100%', maxWidth: 840, alignSelf: 'center', flexDirection: 'row',
    alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md,
    paddingVertical: spacing.lg, paddingHorizontal: spacing.xl,
  },
  ticketIdentity: { flex: 1, minWidth: 0, gap: spacing.xs },
  brandTag: {
    alignSelf: 'flex-start', borderRadius: radius.sm, backgroundColor: colors.accentSoft,
    paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
  },
  code: { fontSize: font.sizes.xxxl, fontWeight: '800', color: colors.mastheadText, writingDirection: 'ltr' },
  total: {
    maxWidth: '43%', color: colors.mastheadText, fontSize: font.sizes.xxl, fontWeight: '700',
    fontVariant: ['tabular-nums'], writingDirection: 'ltr',
  },
  metadata: { fontSize: font.sizes.base, color: colors.mastheadMuted },
  body: { width: '100%', maxWidth: 840, alignSelf: 'center', padding: spacing.lg, gap: spacing.lg },
  sectionTitle: { fontSize: 23, fontWeight: '700', color: colors.ink },
  item: { gap: spacing.xs },
  divider: { paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.line },
}));
