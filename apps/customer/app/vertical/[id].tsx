import { readWithDeadline } from '../../src/lib/readWithDeadline';
import { verticalLabel } from '../../src/lib/catalogLanguage';
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { PlayGlyph, ServiceReel } from '../../src/components/ServiceReel';
import { StoreCatalogues, useStoreCatalogues } from '../../src/components/StoreCatalogues';
import { storefronts, ownedStoreKey } from '../../src/lib/ownedStorefronts';
import { StorefrontList } from '../../src/components/StorefrontList';
import { SkeletonRestaurantCard } from '../../src/components/SkeletonRestaurantCard';
import { EmptyState } from '../../src/components/EmptyState';
import { ThemedStatusBar, makeStyles } from '../../src/themeProvider';
import { font } from '../../src/theme';
import { db } from '../../src/data';
import type { Restaurant, Vertical, VerticalId } from '../../src/data/types';
import { useT } from '../../src/i18n';
import { useSession } from '../../src/store/session';
import { useDirection } from '../../src/lib/direction';

/**
 * Vertical landing: the merchant list for one non-food vertical (grocery,
 * pharmacy). The server controls which stores and categories are visible.
 */
export default function VerticalLanding() {
  const styles = useStyles();
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const dir = useDirection();
  const [vertical, setVertical] = useState<Vertical | null>(null);
  const [merchants, setMerchants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  // Published reference products are independent of the private ordering
  // service. Never expose branches, duplicate a live store or infer stock.
  const catalogues = useStoreCatalogues(revision).rows.filter(c =>
    storefronts[c.store].vertical === id && !merchants.some(r => ownedStoreKey(r) === c.store));
  const [watching, setWatching] = useState(false);

  useFocusEffect(useCallback(() => {
    if (!id) return;
    let mounted = true;
    setLoading(true);
    setFailed(false);
    setVertical(null);
    setMerchants([]);
    // Resolve the vertical from the user-visible list: a deep link into a
    // vertical this account cannot see resolves null and renders the empty
    // state — indistinguishable from an empty shelf, matching the server's
    // denial behavior for hidden verticals.
    readWithDeadline(() => Promise.all([
      db.verticals.list().then((vs) => vs.find((v) => v.id === id) ?? null),
      db.restaurants.list({ verticalId: id as VerticalId }),
    ]))
      .then(([v, rs]) => {
        if (mounted) {
          setVertical(v);
          setMerchants(v ? rs : []);
        }
      })
      .catch(() => {
        if (mounted) {
          setFailed(true);
          setVertical(null);
          setMerchants([]);
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
      setWatching(false);
    };
  }, [id, revision]));

  const title = vertical ? verticalLabel(vertical, locale) : id === 'grocery' ? t('vertical.grocery') :
    catalogues.length ? t('retail.stores') : '';
  const channel = id === 'grocery' || (id === 'pharmacy' && vertical?.id === id) ? id : null;

  return (
    <View style={styles.screen}>
      <ThemedStatusBar />
      <View style={[styles.nav, dir.row, { paddingTop: insets.top + 6 }]}>
        <BackButton />
        <Text style={[styles.title, dir.text]} numberOfLines={1}>
          {title}
        </Text>
        {channel ? (
          <Pressable testID={'vertical-watch-' + channel} onPress={() => setWatching(true)}
            accessibilityRole="button" accessibilityLabel={t('services.watch', { service: title })}
            style={styles.watch}>
            <PlayGlyph />
          </Pressable>
        ) : <View style={{ width: 44 }} />}
      </View>
      {watching && channel && (
        <Modal visible animationType="fade" onRequestClose={() => setWatching(false)}>
          <ServiceReel initial={channel} label={() => title} onClose={() => setWatching(false)} />
        </Modal>
      )}
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 12, paddingBottom: 40 + insets.bottom }}>
        {!loading && catalogues.length > 0 && <StoreCatalogues rows={catalogues} />}
        {loading ? (
          [0, 1, 2].map((i) => <SkeletonRestaurantCard key={i} />)
        ) : failed ? (
          <EmptyState icon="openStore" title={t('common.error')}
            cta={{ label: t('common.retry'), onPress: () => setRevision(n => n + 1) }} />
        ) : merchants.length === 0 ? catalogues.length ? null : (
          <EmptyState icon={vertical?.id === 'pharmacy' ? 'pill' : id === 'grocery' ? 'basket' : 'openStore'}
            title={t('empty.generic.title')} body={id === 'grocery' ? t('grocery.empty') :
              vertical?.id === 'pharmacy' ? t('pharmacy.empty') : undefined}
            cta={{ label: t('common.retry'), onPress: () => setRevision(n => n + 1) }} />
        ) : (
          <StorefrontList restaurants={merchants} />
        )}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1 },
  watch: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.inkDeep,
    alignItems: 'center', justifyContent: 'center' },
  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  title: {
    flex: 1,
    textAlign: 'center',
    fontSize: font.sizes['2xl'],
    fontWeight: font.weights.bold,
    color: colors.ink,
  },
}));
