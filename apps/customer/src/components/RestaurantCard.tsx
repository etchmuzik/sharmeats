import { restaurantCuisineLabel, restaurantPromotionLabel } from '../lib/catalogLanguage';
import { useState } from 'react';
import { CuisineArtwork } from './CuisineArtwork';
import { Icon } from './Icon';
import { IconLabel } from './IconLabel';
import { Image, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { radius, font, shadow } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { selection } from '../haptics';
import { PressableScale } from './PressableScale';
import { formatEgp, formatKm, formatNumber, formatPrepTime } from '../lib/format';
import { availabilityLabel, effectiveIsOpen } from '../lib/openHours';
import { useFavorite } from '../lib/favorites';
import type { Restaurant } from '../data/types';
import { OwnBrandBadge } from './OwnBrandBadge';
import { useT } from '../i18n';
import { useSession } from '../store/session';
import { useDirection } from '../lib/direction';

export function RestaurantCard({
  restaurant,
  onOpen,
}: {
  restaurant: Restaurant;
  /**
   * Side-effect to run just before navigating. Browse uses it to record a
   * search the user followed through on; the card itself stays responsible for
   * navigation so every caller behaves the same.
   */
  onOpen?: () => void;
}) {
  const colors = useThemeColors();
  const [failedCover, setFailedCover] = useState<string>();
  const styles = useStyles();
  const router = useRouter();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const open = effectiveIsOpen(restaurant);
  const cuisineLabel = restaurantCuisineLabel(restaurant, locale);
  const promotion = restaurantPromotionLabel(restaurant.promo, locale);
  const { isFav, toggle } = useFavorite(restaurant.id);
  return (
    <View style={[styles.card, dir.row]}>
      <PressableScale
        haptic="tap"
        onPress={() => {
          onOpen?.();
          router.push(`/restaurant/${restaurant.id}` as never);
        }}
        accessibilityRole="button"
        accessibilityLabel={[restaurant.name, cuisineLabel, t('restaurant.ratings', { count: restaurant.ratingCount }), promotion].filter(Boolean).join(', ')}
        style={[styles.cardBody, dir.row]}>
        {restaurant.coverImage && failedCover !== restaurant.coverImage ? (
          <Image accessible={false} source={{ uri: restaurant.coverImage }} style={styles.ph}
            onError={() => setFailedCover(restaurant.coverImage)} />
        ) : (
          <View style={[styles.ph, styles.coverFallback]}>
            {restaurant.verticalId === 'food' && restaurant.cuisines?.[0]
              ? <CuisineArtwork cuisine={restaurant.cuisines[0]} size={46} />
              : <Icon name={restaurant.verticalId === 'pharmacy' ? 'pill' : restaurant.verticalId === 'grocery' ? 'basket' : 'mealReady'} size={44} />}
          </View>
        )}
        <View style={styles.body}>
          {/* The name owns the full row: the closed/prayer pill lives in the
              badge row below so a long (especially Arabic) name never loses
              width to it. */}
          <Text style={[styles.name, dir.text, styles.nameWithHeart]} numberOfLines={2}>
            {restaurant.name}
          </Text>
          <Text style={[styles.cuisine, dir.text]}>{cuisineLabel}</Text>
          <View style={[styles.badgeRow, dir.row]}>
            {!open && (
              <View style={styles.closedPill}>
                <Text style={[styles.closedText, dir.text]}>
                  {t(availabilityLabel(restaurant))}
                </Text>
              </View>
            )}
            {open && restaurant.isOpen24h && !restaurant.availability?.scheduleConfigured && (
              <View style={styles.open24Pill}>
                <Text style={styles.open24Text}>{t('restaurant.open24h')}</Text>
              </View>
            )}
            {restaurant.isOwnBrand && <OwnBrandBadge />}
            {promotion && (
              <View style={styles.promoPill}>
                <Text style={styles.promoText}>{promotion}</Text>
              </View>
            )}
          </View>
          <View style={[styles.metrics, dir.row]}>
            <IconLabel icon="star" style={styles.rating} size={13}>{formatNumber(restaurant.rating, locale)}</IconLabel>
            <Text style={[styles.metric, dir.text]}>({formatNumber(restaurant.ratingCount, locale)})</Text>
            <View style={styles.dot} />
            <Text style={[styles.metric, dir.text]}>{formatPrepTime(restaurant.prepTimeLow, restaurant.prepTimeHigh, locale)}</Text>
            <View style={styles.dot} />
            <Text style={[styles.metric, dir.text]}>{formatEgp(restaurant.deliveryFeeEgp, locale)}</Text>
            {restaurant.distanceMeters > 0 && (
              <>
                <View style={styles.dot} />
                <Text style={[styles.metric, dir.text]}>{formatKm(restaurant.distanceMeters, locale)}</Text>
              </>
            )}
          </View>
        </View>
      </PressableScale>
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
  cardBody: {
    // The outer card is a flex row (dir.row); without flex: 1 this pressable
    // shrinks to content, its flex:1 body collapses to zero width, and every
    // text inside wraps letter-by-letter (broken since f859aa7).
    flex: 1,
    flexDirection: 'row',
    gap: 12,
    padding: 10,
  },
  coverFallback: { alignItems: 'center', justifyContent: 'center' },
  ph: { width: 96, height: 96, borderRadius: radius.md, backgroundColor: colors.bgSoft },
  body: { flex: 1, gap: 4 },
  name: { fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: colors.ink },
  nameWithHeart: { paddingEnd: 28 },
  cuisine: { fontSize: font.sizes.md, color: colors.ink2 },
  badgeRow: { flexDirection: 'row', gap: 6, marginTop: 2 },
  metrics: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 'auto', flexWrap: 'wrap' },
  rating: { fontSize: font.sizes.md, color: colors.ink, fontWeight: font.weights.bold },
  metric: { fontSize: font.sizes.md, color: colors.ink2 },
  dot: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: colors.ink3 },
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
