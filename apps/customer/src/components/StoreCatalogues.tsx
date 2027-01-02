import { useCatalogueDelivery } from './useCatalogueDelivery';
import type { Storefront } from '../lib/ownedStorefronts';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { listStoreCatalogues, type StoreCatalogue } from '../data/supabase/storeCatalogues';
import { formatLocalizedNumber, useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { catalogueParams, storeLinks, type StoreLink } from './storeDirectory';
import { tap } from '../haptics';
import { readWithDeadline } from '../lib/readWithDeadline';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { makeStyles } from '../themeProvider';
import { StoreBrand } from './StoreBrand';

export function useStoreCatalogues(revision: number, checkDelivery = false) {
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [catalogues, setCatalogues] = useState<StoreCatalogue[]>([]);
  useFocusEffect(useCallback(() => {
    let current = true;
    setPending(true);
    setFailed(false);
    readWithDeadline(listStoreCatalogues)
      .then(rows => { if (current) setCatalogues(rows); })
      .catch(() => {
        if (current) { setCatalogues([]); setFailed(true); }
      })
      .finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, [revision, attempt]));
  const delivery = useCatalogueDelivery(checkDelivery ? revision + attempt : null);
  return { rows: catalogues, pending, failed, delivery, retry: () => setAttempt(n => n + 1) };
}

export function HomeStoreCatalogues({ rows, failed, retry, matches, delivery }: ReturnType<typeof useStoreCatalogues> & {
  matches?: StoreLink[];
}) {
  const t = useT();
  const styles = useStyles();
  if (failed) return (
    <Pressable accessibilityRole="button" testID="catalogues-retry" onPress={retry}
      style={{ paddingHorizontal: 18, paddingVertical: 14 }}>
      <Text style={styles.label}>{t('retail.stores')} · {t('common.retry')}</Text>
    </Pressable>
  );
  if (!rows.length || matches?.length === 0) return null;
  return (
    <View style={matches ? styles.inBrowse : styles.onHome}>
      <StoreCatalogues rows={rows} matches={matches} delivery={delivery ?? null} />
    </View>
  );
}

export function StoreCatalogues({ rows, matches, delivery = [] }: { rows: StoreCatalogue[]; matches?: StoreLink[]; delivery?: Storefront[] | null }) {
  const t = useT();
  const locale = useSession(s => s.locale);
  const dir = useDirection();
  const styles = useStyles();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const links = matches ?? storeLinks(rows, t);
  const mixed = links.some(link => delivery?.includes(link.row.store));
  const scaledWidth = width / Math.max(1, fontScale);
  const large = scaledWidth < (locale === 'de' ? 380 : 350);
  const columns = large ? 1 : scaledWidth >= 760 ? 4 : 2;
  const titleRoom = (locale === 'de' ? 124 : 111) * Math.max(1, fontScale);
  const size = large ? 54 : Math.max(42, Math.min(70, Math.floor((width - 46) / columns - titleRoom)));
  return (
    <View>
      <View style={[styles.titleRow, dir.row]}>
        <Text accessibilityRole="header" style={[styles.title, dir.text]}>{t('retail.stores')}</Text>
        {delivery && !mixed && <Text style={[styles.label, dir.text]}>{t('restaurant.closed')}</Text>}
      </View>
      {links.map((link, i) => i % columns === 0 && (
        <View key={link.mark} style={[styles.line, dir.row]}>
          {links.slice(i, i + columns).map(entry => {
            const { mark, row } = entry;
            const name = t('retail.' + mark + 'Name');
            const status = delivery?.includes(row.store) ? t('store.checkAvailability')
              : delivery ? t('restaurant.closed') : '';
            const hint = t('retail.' + mark + 'Hint');
            const products = mark === 'bakery' ? t('retail.groceriesName')
              : t('retail.products', { count: formatLocalizedNumber(row.count, locale) });
            return (
              <Pressable key={mark} accessibilityRole="button" testID={'catalogue-' + mark}
                accessibilityLabel={[name, hint, products, status].filter(Boolean).join(', ')}
                accessibilityHint={t('retail.viewCatalogue')}
                onPress={() => {
                  tap();
                  router.push({ pathname: '/catalogue/[store]', params: catalogueParams(entry) });
                }}
                style={({ pressed }) => [styles.card, dir.row, styles[mark], pressed && styles.pressed]}>
                <View style={styles.copy}>
                  <Text style={[styles.name, locale === 'de' && styles.longName, dir.text]}>{name}</Text>
                  <Text style={[styles.hint, dir.text]}>{hint}</Text>
                  {mixed && <Text style={[styles.hint, dir.text]}>{status}</Text>}
                </View>
                <StoreBrand store={mark} size={size} />
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles(c => ({
  onHome: { marginHorizontal: 18, marginTop: 8, marginBottom: 18 },
  inBrowse: { marginBottom: 16 },
  titleRow: { alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 3 },
  title: { fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: c.ink },
  label: { color: c.ink2, fontSize: font.sizes.sm, fontWeight: font.weights.semibold },
  line: { marginTop: 8, gap: 8 },
  card: { flex: 1, alignItems: 'center', paddingHorizontal: 9, paddingVertical: 8, gap: 2, borderRadius: radius.xl },
  pressed: { opacity: 0.72 },
  copy: { flex: 1, gap: 3, paddingHorizontal: 3 },
  // Fixed, high-contrast brand inks on the four illustration backgrounds.
  name: { fontSize: font.sizes.lg, fontWeight: font.weights.extrabold, color: '#173C31' },
  longName: { fontSize: font.sizes.base },
  hint: { fontSize: font.sizes.xs, fontWeight: font.weights.medium, color: '#344C40' },
  market: { backgroundColor: '#F7E6CE' },
  groceries: { backgroundColor: '#DFEECF' },
  bakery: { backgroundColor: '#FCEBC7' },
  pharmacy: { backgroundColor: '#D6EDE6' },
}));
