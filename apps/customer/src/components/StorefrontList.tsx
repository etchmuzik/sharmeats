import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { db } from '../data';
import type { Restaurant } from '../data/types';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { toggleFavoriteRestaurant } from '../lib/favorites';
import { storeListings, storefronts, type Storefront } from '../lib/ownedStorefronts';
import { readWithDeadline } from '../lib/readWithDeadline';
import { useSession } from '../store/session';
import { font, radius, shadow } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { StoreBrand } from './StoreBrand';
import { Icon } from './Icon';
import { OwnBrandBadge } from './OwnBrandBadge';
import { PressableScale } from './PressableScale';
import { RestaurantCard } from './RestaurantCard';

export function StorefrontList({ restaurants }: { restaurants: Restaurant[] }) {
  return storeListings(restaurants).map(row => row.kind === 'merchant'
    ? <RestaurantCard key={row.restaurant.id} restaurant={row.restaurant} />
    : <StoreCard key={row.key} brand={row.key} ids={row.ids} />);
}

/** Resolve on tap, including in Saved. The original saved site is never a fallback.
 * The menu, inventory, quote and order all use the single ID returned by the server. */
function StoreCard({ brand, ids }: { brand: Storefront; ids: string[] }) {
  const store = storefronts[brand];
  const t = useT();
  const dir = useDirection();
  const styles = useStyles();
  const colors = useThemeColors();
  const router = useRouter();
  const addressId = useSession(s => s.selectedAddressId);
  const owner = useSession(s => s.favoriteIdentityVersion);
  const favorites = useSession(s => s.favoriteIds);
  const saved = ids.filter(id => favorites.includes(id));
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'unavailable' | 'failed'>('idle');

  useFocusEffect(useCallback(() => {
    setState('idle');
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [addressId, owner]));

  const chooseAddress = () => router.push('/address/picker');
  async function open() {
    if (active.current) return;
    if (!addressId) { chooseAddress(); return; }
    const request = new AbortController();
    active.current = request;
    const current = () => !request.signal.aborted && useSession.getState().selectedAddressId === addressId &&
      useSession.getState().favoriteIdentityVersion === owner;
    setState('loading');
    try {
      const id = await readWithDeadline(() => db.restaurants.resolveOwnedStore(brand, addressId), request.signal);
      if (!current()) return;
      setState(id ? 'idle' : 'unavailable');
      if (id) router.push({ pathname: '/restaurant/[id]', params: { id } });
    } catch {
      if (current()) setState('failed');
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  const busy = state === 'loading';
  const action = !addressId ? t('address.chooseAddress') : state === 'idle' ? t('store.open')
    : busy ? t('store.checking') : t('common.retry');
  return (
    <View style={styles.card} testID={'storefront-' + brand}>
      <View style={[styles.top, dir.row]}>
        <PressableScale haptic="tap" style={[styles.body, dir.row]} onPress={open}
          accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} disabled={busy}
          accessibilityLabel={[store.name, t('restaurant.ownStore'), t('store.' + brand), action].join(', ')}>
          <View style={styles.icon}><StoreBrand store={brand} size={48} /></View>
          <View style={styles.copy}>
            <Text style={[styles.name, dir.text]}>{store.name}</Text>
            <Text style={[styles.detail, dir.text]}>{t('store.' + brand)}</Text>
            <View style={[styles.action, dir.row]}>
              {busy ? <ActivityIndicator color={colors.accentText} /> : null}
              <Text style={styles.link}>{action}</Text>
              {!busy && <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} color={colors.accentText} size={15} />}
            </View>
          </View>
        </PressableScale>
        <Pressable hitSlop={6} style={styles.save} accessibilityRole="button"
          accessibilityLabel={t(saved.length ? 'fav.remove' : 'fav.add')} accessibilityState={{ selected: !!saved.length }}
          onPress={() => {
            // A prior save can belong to another zone. Remove all its aliases
            // together. Favorites still reference real merchant IDs for sync.
            for (const id of saved.length ? saved : [ids[0]]) void toggleFavoriteRestaurant(id);
          }}>
          <Icon name="favorite" size={21} active={!!saved.length} color={saved.length ? colors.accent : colors.ink3} />
        </Pressable>
      </View>
      <View style={[styles.badge, dir.row]}><OwnBrandBadge store /></View>
      {(state === 'failed' || state === 'unavailable') && (
        <View style={styles.notice}>
          <Text style={[styles.detail, dir.text]} accessibilityRole="alert">
            {t(state === 'failed' ? 'common.error' : 'store.unavailable')}
          </Text>
          {state === 'unavailable' && (
            <Pressable onPress={chooseAddress} accessibilityRole="button" style={styles.address}>
              <Text style={[styles.link, dir.text]}>{t('address.chooseAddress')}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  card: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, backgroundColor: colors.surface, ...shadow.soft },
  top: { alignItems: 'flex-start', padding: 12 },
  body: { flex: 1, alignItems: 'center', gap: 12 },
  icon: { height: 66, width: 66, backgroundColor: colors.bgSoft, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, gap: 5 },
  name: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  detail: { fontSize: font.sizes.md, color: colors.ink2 },
  action: { alignItems: 'center', gap: 4, marginTop: 4 },
  link: { flexShrink: 1, fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.accentText },
  save: { width: 38, height: 42, justifyContent: 'center', alignItems: 'center' },
  badge: { paddingHorizontal: 12, paddingBottom: 12 },
  notice: { padding: 14, borderTopWidth: 1, borderColor: colors.line },
  address: { paddingTop: 12 },
}));
