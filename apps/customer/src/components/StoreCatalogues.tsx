import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { listStoreCatalogues, type StoreCatalogue } from '../data/supabase/storeCatalogues';
import { formatLocalizedNumber, useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { storefronts } from '../lib/ownedStorefronts';
import { readWithDeadline } from '../lib/readWithDeadline';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { makeStyles } from '../themeProvider';
import { StoreBrand } from './StoreBrand';

export function useStoreCatalogues(revision: number) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [catalogues, setCatalogues] = useState<StoreCatalogue[]>([]);
  useFocusEffect(useCallback(() => {
    let current = true;
    setFailed(false);
    readWithDeadline(listStoreCatalogues)
      .then(rows => { if (current) setCatalogues(rows); })
      .catch(() => {
        if (current) { setCatalogues([]); setFailed(true); }
      });
    return () => { current = false; };
  }, [revision, attempt]));
  return { rows: catalogues, failed, retry: () => setAttempt(n => n + 1) };
}

export function HomeStoreCatalogues({ rows, failed, retry }: ReturnType<typeof useStoreCatalogues>) {
  const t = useT();
  const styles = useStyles();
  if (failed) return (
    <Pressable accessibilityRole="button" testID="catalogues-retry" onPress={retry}
      style={{ paddingHorizontal: 18, paddingVertical: 14 }}>
      <Text style={styles.label}>{t('retail.stores')} · {t('common.retry')}</Text>
    </Pressable>
  );
  if (!rows.length) return null;
  return <View style={{ marginHorizontal: 18, marginVertical: 14 }}><StoreCatalogues rows={rows} /></View>;
}

export function StoreCatalogues({ rows }: { rows: StoreCatalogue[] }) {
  const t = useT();
  const locale = useSession(s => s.locale);
  const dir = useDirection();
  const styles = useStyles();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const narrow = width < 355 || fontScale > 1.2;
  const size = narrow ? 89 : Math.min(110, Math.floor((width - 62) / 3));
  return (
    <View>
      <View style={[styles.titleRow, dir.row]}>
        <Text accessibilityRole="header" style={[styles.title, dir.text]}>{t('retail.stores')}</Text>
        <Text style={[styles.label, dir.text]}>{t('retail.browseOnly')}</Text>
      </View>
      <View style={narrow ? styles.stack : [styles.line, dir.row]}>
        {rows.map(({ store, count }) => {
          const products = t('retail.products', { count: formatLocalizedNumber(count, locale) });
          const pharmacy = store === 'pharmacy';
          return (
            <Pressable key={store} accessibilityRole="button" testID={'catalogue-' + store}
              accessibilityLabel={[storefronts[store].name, products, pharmacy && t('retail.pharmacy'),
                t('retail.browseOnly'), t('retail.viewCatalogue')].filter(Boolean).join(', ')}
              onPress={() => router.push({ pathname: '/catalogue/[store]', params: { store } })}
              style={({ pressed }) => [styles.card, narrow && dir.row, pressed && styles.pressed]}>
              <StoreBrand size={size} store={store} />
              <Text style={[styles.count, narrow && styles.stackedCount, narrow && dir.text]}>{products}</Text>
            </Pressable>
          );
        })}
      </View>
      {rows.some(r => r.store === 'pharmacy') &&
        <Text style={[styles.note, dir.text]}>{'Sharm Eats Pharmacy · '}{t('retail.pharmacy')}</Text>}
    </View>
  );
}
const useStyles = makeStyles(c => ({
  titleRow: { alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
  title: { fontSize: font.sizes['2xl'], fontWeight: font.weights.extrabold, color: c.ink },
  label: { color: c.ink2, fontSize: font.sizes.sm, fontWeight: font.weights.bold },
  stack: { gap: 8 },
  line: { gap: 8, alignItems: 'flex-start' },
  card: { alignItems: 'center', gap: 7, flexShrink: 1, borderRadius: radius.lg },
  pressed: { opacity: 0.7 },
  count: { color: c.ink2, fontSize: font.sizes.xs, fontWeight: font.weights.semibold, textAlign: 'center' },
  stackedCount: { flex: 1, fontSize: font.sizes.md },
  note: { color: c.ink2, fontSize: font.sizes.sm, marginTop: 10 },
}));
