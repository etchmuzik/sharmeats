import { EditorialTitle } from '../../src/components/CoastalType';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useToast } from '../../src/components/Toast';
import { Icon } from '../../src/components/Icon';
import { AllergenBanner } from '../../src/components/AllergenBanner';
import { ContactButtons } from '../../src/components/ContactButtons';
import {
  getMyKitchen,
  getOrder,
  subscribeOrders,
  type RestaurantOrder,
} from '../../src/orders';
import { font, radius, spacing } from '../../src/theme';
import { makeStyles, useThemeColors } from '../../src/themeProvider';
import { useLocale } from '../../src/locale';
import type { TranslationKey, TranslationParams } from '../../src/i18n';
import { captureError } from '../../src/lib/crash';
import { operationalErrorKey } from '../../src/operationalErrors';

/** Format the delivery address for the kitchen from its snapshot. */
type Translate = (key: TranslationKey, params?: TranslationParams) => string;

function addressLine(order: RestaurantOrder, t: Translate): string {
  const addr = order.address_snapshot;
  if (!addr) return t('order.address');
  if (addr.kind === 'hotel') {
    return `${addr.hotelName ?? t('order.hotel')} · ${t('order.room')} ${
      addr.roomNumber ?? '—'
    }`;
  }
  if (addr.kind === 'street') {
    return `${addr.streetText ?? ''} ${addr.building ?? ''}`.trim() || t('order.address');
  }
  if (addr.kind === 'beach_pin') return `${t('order.beach')} · ${addr.beachName ?? ''}`;
  return addr.label ?? t('order.address');
}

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
  const { direction, t } = useLocale();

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
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const row = await getOrder(id);
      if (!row) {
        setNotFound(true);
      } else {
        setOrder(row);
      }
    } catch (e) {
      captureError(e, { where: 'restaurant.order.load', orderId: id });
      toast(t(operationalErrorKey('orderLoad')), 'error');
    } finally {
      setLoading(false);
    }
  }, [id, toast, t]);

  useEffect(() => {
    load();
  }, [load]);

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

  if (notFound || !order) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.bg, gap: spacing.md, direction }}>
        <Text style={{ fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink }}>{t('detail.notFound')}</Text>
        <Pressable onPress={() => router.back()} style={{ padding: spacing.md }}>
          <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('detail.goBack')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction }}>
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
              {new Date(order.placed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              {' · '}{t(`status.${order.status}`)}
            </Text>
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

        {/* Items */}
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.md }}>
          <EditorialTitle accessibilityRole="header" style={[styles.sectionTitle, { writingDirection: direction }]}>
            {t('detail.items')}
          </EditorialTitle>
          {order.items?.map((it, i) => (
            <View key={i} style={[styles.item, i > 0 && styles.divider]}>
              <Text selectable style={{ fontSize: font.sizes.lg, fontWeight: '600', color: colors.ink, writingDirection: direction }}>
                <Text style={{ color: colors.accentText, fontWeight: '800' }}>{it.quantity}× </Text>
                {it.name}
              </Text>
              {it.modifierChoices && it.modifierChoices.length > 0 ? (
                <Text style={{ fontSize: font.sizes.sm, color: colors.ink3, marginStart: spacing.md }}>
                  {it.modifierChoices.map((m) => m.optionName).filter(Boolean).join(', ')}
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

        {/* Delivery */}
        <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.sm }}>
          <EditorialTitle accessibilityRole="header" style={[styles.sectionTitle, { writingDirection: direction }]}>
            {t('detail.delivery')}
          </EditorialTitle>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon name="location" size={14} color={colors.ink3} />
            <Text style={{ flex: 1, fontSize: font.sizes.base, color: colors.ink }}>{addressLine(order, t)}</Text>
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
