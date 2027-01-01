import { restaurantCuisineLabel, restaurantPromotionLabel } from '../lib/catalogLanguage';
import { RestaurantThumbnail } from './RestaurantThumbnail';
import { Icon } from './Icon';
import { IconLabel } from './IconLabel';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { radius, font, shadow } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { selection } from '../haptics';
import { PressableScale } from './PressableScale';
import { formatEgp, formatKm, formatNumber, formatPrepTime } from '../lib/format';
import { availabilityLabel, effectiveIsOpen } from '../lib/openHours';
import { useFavorite } from '../lib/favorites';
import type { Restaurant } from '../data/types';
import { PurchaseNotice } from './PurchaseNotice';
import { isIndependentPurchase } from '../lib/independentPurchase';
import { OwnBrandBadge } from './OwnBrandBadge';
import { useT } from '../i18n';
import { useSession } from '../store/session';
import { useDirection } from '../lib/direction';

export function RestaurantCard({
  restaurant,
  onOpen,
  sponsored = false,
}: {
  restaurant: Restaurant;
  sponsored?: boolean;
  /**
   * Side-effect to run just before navigating. Browse uses it to record a
   * search the user followed through on; the card itself stays responsible for
   * navigation so every caller behaves the same.
   */
  onOpen?: () => void;
}) {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const { menuOnly } = restaurant;
  const open = effectiveIsOpen(restaurant);
  const cuisineLabel = restaurantCuisineLabel(restaurant, locale);
  const promotion = !menuOnly && restaurantPromotionLabel(restaurant.promo, locale);
  const independent = !menuOnly && isIndependentPurchase(restaurant.id);
  const disclosure = sponsored && !menuOnly ? t('restaurant.sponsored') : null;
  const { isFav, toggle } = useFavorite(restaurant.id);
  return (
    <View style={[styles.card, sponsored && !menuOnly && styles.sponsored, dir.row]}>
      <PressableScale
        haptic="tap"
        onPress={() => {
          onOpen?.();
          router.push(`/restaurant/${restaurant.id}` as never);
        }}
        accessibilityRole="button"
        accessibilityLabel={[
          disclosure, restaurant.name, independent && t('purchase.badge'), cuisineLabel,
          menuOnly ? t('restaurant.menuOnly') : t('restaurant.ratings', { count: restaurant.ratingCount }), promotion,
        ].filter(Boolean).join(', ')}
        style={[styles.cardBody, dir.row]}>
        <RestaurantThumbnail restaurant={restaurant} size={96} />
        <View style={styles.body}>
          {disclosure && (
            <Text style={[styles.disclosure, dir.text, dir.isRtl ? { paddingLeft: 32 } : { paddingRight: 32 }]}>
              {disclosure}
            </Text>
          )}
          {/* The name owns the full row: the closed/prayer pill lives in the
              badge row below so a long (especially Arabic) name never loses
              width to it. */}
          <Text style={[styles.name, dir.text, !menuOnly && (dir.isRtl ? styles.nameRtl : styles.nameLtr)]} numberOfLines={2}>
            {restaurant.name}
          </Text>
          <Text style={[styles.cuisine, dir.text]}>{cuisineLabel}</Text>
          {independent && <PurchaseNotice variant="badge" restaurantId={restaurant.id} />}
          <View style={[styles.badgeRow, dir.row]}>
            {!open && (
              <View style={menuOnly ? styles.guidePill : styles.closedPill}>
                <Text style={[menuOnly ? styles.guideText : styles.closedText, dir.text]}>
                  {t(availabilityLabel(restaurant))}
                </Text>
              </View>
            )}
            {open && restaurant.isOpen24h && !restaurant.availability?.scheduleConfigured && (
              <View style={styles.open24Pill}>
                <Text style={styles.open24Text}>{t('restaurant.open24h')}</Text>
              </View>
            )}
            {!menuOnly && !independent && restaurant.isOwnBrand && <OwnBrandBadge store={restaurant.verticalId !== 'food'} />}
            {promotion && (
              <View style={styles.promoPill}>
                <Text style={styles.promoText}>{promotion}</Text>
              </View>
            )}
          </View>
          {!menuOnly && (
            <View style={[styles.metrics, dir.row]}>
              <IconLabel icon="star" style={styles.rating} size={13}>{formatNumber(restaurant.rating, locale)}</IconLabel>
              <Text style={[styles.metric, dir.text]}>({formatNumber(restaurant.ratingCount, locale)})</Text>
              <View style={styles.dot} />
              <Text style={[styles.metric, dir.text]}>{t('journey.prep', { time: formatPrepTime(restaurant.prepTimeLow, restaurant.prepTimeHigh, locale) })}</Text>
              <View style={styles.dot} />
              <Text style={[styles.metric, dir.text]}>≈ {formatEgp(restaurant.deliveryFeeEgp, locale)}</Text>
              {restaurant.distanceMeters > 0 && (
                <>
                  <View style={styles.dot} />
                  <Text style={[styles.metric, dir.text]}>{formatKm(restaurant.distanceMeters, locale)}</Text>
                </>
              )}
            </View>
          )}
        </View>
      </PressableScale>
      {!menuOnly && (
        <Pressable
          onPress={() => {
            selection();
            toggle();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityState={{ selected: isFav }}
          accessibilityLabel={isFav ? t('fav.remove') : t('fav.add')}
          style={[styles.heartBtn, dir.isRtl ? styles.heartBtnRtl : styles.heartBtnLtr]}>
          <Icon name="favorite" active={isFav} size={21} color={isFav ? colors.accent : colors.ink3} />
        </Pressable>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    ...shadow.soft,
  },
  sponsored: { backgroundColor: colors.accentSoft, borderColor: colors.line2 },
  disclosure: { fontSize: font.sizes.sm, color: colors.accentText, fontWeight: font.weights.bold },
  cardBody: {
    // The outer card is a flex row (dir.row); without flex: 1 this pressable
    // shrinks to content, its flex:1 body collapses to zero width, and every
    // text inside wraps letter-by-letter (broken since f859aa7).
    flex: 1,
    flexDirection: 'row',
    gap: 12,
    padding: 10,
  },
  body: { flex: 1, gap: 4 },
  name: { fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: colors.ink },
  nameLtr: { paddingRight: 28 },
  nameRtl: { paddingLeft: 28 },
  cuisine: { fontSize: font.sizes.md, color: colors.ink2 },
  badgeRow: { flexDirection: 'row', gap: 6, marginTop: 2 },
  metrics: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 'auto', flexWrap: 'wrap' },
  rating: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
  metric: { fontSize: font.sizes.md, color: colors.ink2 },
  dot: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: colors.ink3 },
  guidePill: {
    backgroundColor: colors.accentSoft, borderRadius: radius.sm, flexShrink: 1,
    paddingHorizontal: 9, paddingVertical: 5,
  },
  guideText: { fontSize: font.sizes.sm, color: colors.accentText, fontWeight: font.weights.bold },
  closedPill: {
    backgroundColor: colors.bgSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
  },
  closedText: { fontSize: font.sizes.xs, color: colors.ink2, fontWeight: font.weights.bold },
  heartBtn: { position: 'absolute', top: 10, padding: 6 },
  heartBtnLtr: { right: 10 },
  heartBtnRtl: { left: 10 },
  promoPill: {
    backgroundColor: colors.accentSoft,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 5,
  },
  promoText: { fontSize: font.sizes.xs, color: colors.accentText, fontWeight: font.weights.bold },
  open24Pill: {
    backgroundColor: colors.green,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 5,
  },
  open24Text: { fontSize: font.sizes.xs, color: colors.onStatus, fontWeight: font.weights.bold, letterSpacing: 0.3 },
}));
