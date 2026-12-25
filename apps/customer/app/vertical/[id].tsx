import { verticalLabel } from '../../src/lib/catalogLanguage';
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { RestaurantCard } from '../../src/components/RestaurantCard';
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
    Promise.all([
      db.verticals.list().then((vs) => vs.find((v) => v.id === id) ?? null),
      db.restaurants.list({ verticalId: id as VerticalId }),
    ])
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
    };
  }, [id, revision]));

  const title = vertical ? verticalLabel(vertical, locale) : id === 'grocery' ? t('vertical.grocery') : '';

  return (
    <View style={styles.screen}>
      <ThemedStatusBar />
      <View style={[styles.nav, dir.row, { paddingTop: insets.top + 6 }]}>
        <BackButton />
        <Text style={[styles.title, dir.text]} numberOfLines={1}>
          {title}
        </Text>
        <View style={{ width: 40 }} />
      </View>
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 12, paddingBottom: 40 + insets.bottom }}>
        {loading ? (
          [0, 1, 2].map((i) => <SkeletonRestaurantCard key={i} />)
        ) : failed ? (
          <EmptyState icon="openStore" title={t('common.error')}
            cta={{ label: t('common.retry'), onPress: () => setRevision(n => n + 1) }} />
        ) : merchants.length === 0 ? (
          <EmptyState icon={vertical?.id === 'pharmacy' ? 'pill' : id === 'grocery' ? 'basket' : 'openStore'}
            title={t('empty.generic.title')} body={id === 'grocery' ? t('grocery.empty') : undefined}
            cta={{ label: t('common.retry'), onPress: () => setRevision(n => n + 1) }} />
        ) : (
          merchants.map((r) => <RestaurantCard key={r.id} restaurant={r} />)
        )}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1 },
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
