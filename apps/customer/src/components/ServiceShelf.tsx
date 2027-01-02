import { kitchens } from '../data/kitchens';
import { track } from '../lib/analytics';
import { readWithDeadline } from '../lib/readWithDeadline';
import { useCallback, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { StoreCatalogue } from '../data/supabase/storeCatalogues';
import { storefronts } from '../lib/ownedStorefronts';
import type { Vertical } from '../data/types';
import { db } from '../data';
import { tap } from '../haptics';
import { useT } from '../i18n';
import { verticalLabel } from '../lib/catalogLanguage';
import { useDirection } from '../lib/direction';
import { homeServices, listedHomeServices, serviceDestination, storeAvailability, type HomeService } from '../lib/homeServices';
import type { ReelChannel } from '../lib/serviceReels';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';
import { PlayGlyph, ServiceReel } from './ServiceReel';

const artwork = {
  food: require('../../assets/services/food.png'),
  grocery: require('../../assets/services/grocery.png'),
  meals: require('../../assets/services/meals.png'),
  chef: require('../../assets/services/chef.png'),
};

export function ServiceShelf({ revision, foodAvailable, catalogues }: {
  revision: number; foodAvailable?: boolean; catalogues: StoreCatalogue[];
}) {
  const t = useT();
  const router = useRouter();
  const locale = useSession(s => s.locale);
  const dir = useDirection();
  const colors = useThemeColors();
  const styles = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const [verticals, setVerticals] = useState<Vertical[]>([]);
  const [watching, setWatching] = useState<ReelChannel | null>(null);

  const [stores, setStores] = useState<Partial<Record<'grocery' | 'pharmacy', boolean>>>({});
  const [supply, setSupply] = useState<{ meals: boolean; chef: boolean }>();

  useFocusEffect(useCallback(() => {
    let active = true;
    readWithDeadline(() => db.verticals.list()).then(rows => {
      if (!active) return;
      setVerticals(rows);
      for (const verticalId of ['grocery', 'pharmacy'] as const) {
        void storeAvailability(verticalId, rows, () => db.restaurants.list({ verticalId })).then(status => {
          if (active) setStores(current => ({ ...current, [verticalId]: status }));
        });
      }
    }).catch(() => {
      if (active) { setVerticals([]); setStores({}); }
    });
    readWithDeadline(() => kitchens.catalog()).then(catalog => {
      if (active) setSupply({
        meals: catalog.batches.some(b => !b.closed && b.portions_left > 0 && Date.parse(b.cutoff_at) > Date.now()),
        chef: catalog.providers.some(p => p.offers_chef),
      });
    }).catch(() => { if (active) setSupply(undefined); });
    return () => {
      active = false;
      setWatching(null);
      setVerticals([]);
      setSupply(undefined);
      setStores({});
    };
  }, [revision]));

  const available: Partial<Record<HomeService, boolean>> = {
    food: foodAvailable, ...stores, ...supply,
  };
  const services = homeServices(verticals);
  const listedServices = listedHomeServices(services, catalogues.some(c => c.store === 'pharmacy'));
  const space = width - 36 - 8 * (listedServices.length - 1);
  const minWidth = Math.ceil((locale === 'de' ? 118 : 82) * Math.max(1, fontScale));
  const cardWidth = Math.max(minWidth, Math.floor(space / listedServices.length));
  const imageSize = Math.min(96, cardWidth - 10);
  const compact = cardWidth < 100 * fontScale;

  function open(service: HomeService) {
    tap();
    track('service_opened', { service, entry_point: watching ? 'reel' : 'shelf', available: available[service] });
    setWatching(null);
    router.push(serviceDestination(service));
  }

  function label(service: HomeService) {
    if (service === 'chef' || service === 'meals') return t('kitchens.' + service);
    if (service === 'grocery' && catalogues.some(c => c.store === 'market')) return t('retail.martAndGrocery');
    const row = verticals.find(v => v.id === service);
    return row ? verticalLabel(row, locale) : t('vertical.' + service);
  }

  return (
    <View style={styles.wrap}>
      <View style={[styles.heading, dir.row]}>
        <Text accessibilityRole="header" style={[styles.title, dir.text]}>{t('services.title')}</Text>
        <Pressable testID="services-watch-tour" accessibilityRole="button" hitSlop={6}
          accessibilityLabel={t('services.watch', { service: t('services.tour') })}
          onPress={() => { tap(); setWatching('tour'); }}
          style={({ pressed }) => [styles.tour, dir.row, pressed && styles.pressed]}>
          <PlayGlyph />
          <Text style={styles.tourText}>{t('services.tour')}</Text>
        </Pressable>
      </View>
      {foodAvailable === false && <Text accessibilityRole="alert" style={[styles.notice, dir.text]}>{t('services.closedNow')}</Text>}
      <ScrollView key={dir.isRtl ? 'rtl' : 'ltr'} horizontal showsHorizontalScrollIndicator={false}
        style={{ direction: dir.isRtl ? 'rtl' : 'ltr' }} contentContainerStyle={styles.row}>
        {listedServices.map(service => {
          const publicOnly = service === 'pharmacy' && !services.includes(service);
          const kitchen = service === 'meals' || service === 'chef';
          const name = label(service);
          const canBrowse = catalogues.some(row => storefronts[row.store].vertical === service);
          const status = canBrowse && available[service] !== true ? t('retail.browseOnly') :
            available[service] === false ? t('services.unavailable') : '';
          return (
            <View key={service} style={[styles.card, styles[service], { width: cardWidth }]}>
              <Pressable testID={kitchen ? 'kitchens-open-' + service : 'services-open-' + service}
                accessibilityRole="button" accessibilityLabel={status ? [name, status].join(', ') : name}
                accessibilityHint={kitchen ? t('kitchens.' + service + 'Hint') : undefined}
                onPress={() => publicOnly
                  ? router.push({ pathname: '/catalogue/[store]', params: { store: 'pharmacy' } })
                  : open(service)}
                style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
                <View style={{ height: imageSize, justifyContent: 'center' }}>
                  {service === 'pharmacy'
                    ? <Icon name="pill" color={colors.ink} size={44} />
                    : <Image accessible={false} source={artwork[service]} resizeMode="contain"
                        style={{ width: imageSize, height: imageSize }} />}
                </View>
                <Text style={[styles.label, compact && styles.smallLabel, service === 'chef' && styles.chefText,
                  service === 'pharmacy' && { color: colors.ink }]}>{name}</Text>
                {!!status && <Text style={[styles.status, service === 'chef' && styles.chefText, dir.text]}>{status}</Text>}
              </Pressable>
              {!publicOnly && (
                <Pressable testID={'services-watch-' + service} accessibilityRole="button"
                  accessibilityLabel={t('services.watch', { service: name })}
                  onPress={() => { tap(); setWatching(service); }}
                  style={({ pressed }) => [styles.watch, dir.isRtl ? { left: 0 } : { right: 0 }, pressed && styles.pressed]}>
                  <View style={[styles.disc, compact && styles.smallDisc, compact && { transform: [
                    { translateX: dir.isRtl ? -4 : 4 }, { translateY: -4 },
                  ] }]}><PlayGlyph /></View>
                </Pressable>
              )}
            </View>
          );
        })}
      </ScrollView>
      {watching && (
        <Modal visible animationType="fade" onRequestClose={() => setWatching(null)}>
          <ServiceReel initial={watching} services={services} label={label}
            onOpen={open} onClose={() => setWatching(null)} />
        </Modal>
      )}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  wrap: { marginTop: 6, marginBottom: 8 },
  heading: { marginHorizontal: 18, alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: colors.ink },
  tour: { maxWidth: '48%', backgroundColor: colors.inkDeep, borderRadius: radius.pill,
    paddingHorizontal: 13, paddingVertical: 8, alignItems: 'center', gap: 8 },
  tourText: { flexShrink: 1, color: colors.white, fontSize: font.sizes.sm, fontWeight: font.weights.bold },
  row: { paddingHorizontal: 18, paddingVertical: 9, gap: 8 },
  card: { borderRadius: radius.xl },
  // Fixed brand backdrops paired with fixed high-contrast ink in both themes.
  food: { backgroundColor: '#FFC64E' },
  grocery: { backgroundColor: '#C4DFAB' },
  meals: { backgroundColor: '#FFB195' },
  chef: { backgroundColor: colors.inkDeep },
  pharmacy: { backgroundColor: colors.seaSoft },
  link: { flex: 1, alignItems: 'center', paddingTop: 9, paddingHorizontal: 5, paddingBottom: 10, gap: 5 },
  label: { textAlign: 'center', fontSize: font.sizes.md, fontWeight: font.weights.bold, color: '#1D3327' },
  notice: { color: colors.ink2, marginTop: 6, marginHorizontal: 18, fontSize: font.sizes.sm },
  status: { textAlign: 'center', color: '#273D2D', fontSize: font.sizes.xs, fontWeight: font.weights.semibold },
  smallLabel: { fontSize: font.sizes.sm },
  chefText: { color: colors.white },
  watch: { position: 'absolute', top: 0, height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  disc: {
    backgroundColor: colors.inkDeep, borderWidth: 2, borderColor: colors.white,
    width: 30, height: 30, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
  },
  smallDisc: { width: 26, height: 26 },
  pressed: { opacity: 0.74 },
}));
