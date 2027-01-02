import { memo, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { StoreProduct } from '../data/supabase/storeCatalogues';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { formatEgp } from '../lib/format';
import { useSession } from '../store/session';
import { font, radius, shadow } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';
import type { Storefront } from '../lib/ownedStorefronts';
import { StoreBrand } from './StoreBrand';
import type { StoreMark } from './storeMarks';
import { isBakeryProduct, packLabel, productText } from './retailCatalogue';

function ProductPhoto({ product, store, large = false }: { product: StoreProduct; store: Storefront; large?: boolean }) {
  const uri = product.image;
  const mark: StoreMark = store === 'groceries' && isBakeryProduct(product) ? 'bakery' : store;
  const styles = useStyles();
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [original, setOriginal] = useState(false);
  const preview = '/storage/v1/render/image/public/retail-media/products/';
  // The CDN can decline very large originals. Try the source once in that case.
  const src = original ? uri.split('?')[0].replace(preview, '/storage/v1/object/public/retail-media/products/') : uri;
  return (
    <View style={[styles.frame, large && styles.largeFrame]} accessible={false}>
      {uri && !failed ? (
        <Image source={{ uri: src }} resizeMethod="resize" resizeMode="contain" accessible={false} fadeDuration={0}
          onError={() => {
            if (!original && uri.includes(preview)) setOriginal(true);
            else setFailed(true);
          }} style={styles.image} />
      ) : (
        <View style={styles.fallback}>
          <StoreBrand store={mark} size={large ? 84 : 48} />
          <Text style={styles.missing}>{t('retail.noPhoto')}</Text>
        </View>
      )}
    </View>
  );
}

type CardProps = {
  product: StoreProduct;
  store: Storefront;
  width: number;
  onOpen: (product: StoreProduct) => void;
};

export const StoreProductCard = memo(function StoreProductCard({ product, store, width, onOpen }: CardProps) {
  const styles = useStyles();
  const colors = useThemeColors();
  const t = useT();
  const dir = useDirection();
  const locale = useSession(s => s.locale);
  const price = formatEgp(product.priceEgp, locale);
  return (
    <Pressable accessibilityRole="button" accessibilityHint={t('retail.details')}
      accessibilityLabel={[product.name, packLabel(product.unit, locale), t('retail.price'), price].filter(Boolean).join(', ')}
      onPress={() => onOpen(product)}
      style={({ pressed }) => [styles.card, { width }, pressed && styles.pressed]}>
      <ProductPhoto key={product.image} product={product} store={store} />
      <View style={styles.copy}>
        <Text style={[styles.name, dir.text]} numberOfLines={2}>{product.name}</Text>
        {!!product.unit && <Text style={[styles.unit, dir.text]}>{packLabel(product.unit, locale)}</Text>}
        <View style={[styles.priceRow, dir.row]}>
          <Text style={[styles.price, dir.text]}>{price}</Text>
          <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={16} color={colors.sea} />
        </View>
      </View>
    </Pressable>
  );
});

export function StoreProductDetails({ product, store, onClose }: {
  product: StoreProduct;
  store: Storefront;
  onClose: () => void;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const locale = useSession(s => s.locale);
  const { section, description } = productText(product, locale);
  const dir = useDirection();
  const t = useT();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { paddingTop: insets.top + 12, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <Pressable accessible={false} onPress={onClose} style={styles.scrim} />
        <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={styles.sheet}>
          <View style={[styles.sheetHeader, dir.row]}>
            <Text accessibilityRole="header" style={[styles.sheetTitle, dir.text]}>{t('retail.details')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('retail.close')} onPress={onClose}
              style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
              <Icon name="close" size={20} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={[styles.sheetBody, { paddingBottom: insets.bottom + 24 }]}>
            <ProductPhoto key={product.image} product={product} store={store} large />
            <Text style={[styles.section, dir.text]}>{section}</Text>
            <Text accessibilityRole="header" style={[styles.fullName, dir.text]}>{product.name}</Text>
            {!!description && <Text style={[styles.description, dir.text]}>{description}</Text>}
            <View style={[styles.facts, dir.row]}>
              {!!product.unit && (
                <View style={styles.fact}>
                  <Text style={[styles.unit, dir.text]}>{t('retail.pack')}</Text>
                  <Text style={[styles.factValue, dir.text]}>{packLabel(product.unit, locale)}</Text>
                </View>
              )}
              <View style={styles.fact}>
                <Text style={[styles.unit, dir.text]}>{t('retail.price')}</Text>
                <Text style={[styles.factValue, dir.text]}>{formatEgp(product.priceEgp, locale)}</Text>
              </View>
            </View>
            {store === 'pharmacy' && <Text style={[styles.section, dir.text]}>{t('retail.pharmacy')}</Text>}
            <Text style={[styles.notice, dir.text]}>{t('retail.notice')}</Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles(colors => ({
  card: {
    backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.line,
    padding: 5, ...shadow.soft,
  },
  pressed: { opacity: 0.74 },
  frame: {
    width: '100%', aspectRatio: 1.26, maxHeight: 210, backgroundColor: '#FFFFFF',
    borderRadius: radius.md, padding: 10, justifyContent: 'center', alignItems: 'center',
  },
  largeFrame: { aspectRatio: 1.15, maxHeight: 310, padding: 18, marginBottom: 8, borderRadius: radius.xl },
  image: { width: '100%', height: '100%' },
  fallback: { alignItems: 'center', gap: 4 },
  missing: { color: '#465A49', fontSize: font.sizes.sm, textAlign: 'center' },
  copy: { flexGrow: 1, gap: 5, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 8 },
  name: { color: colors.ink, fontSize: font.sizes.base, fontWeight: font.weights.bold },
  unit: { color: colors.ink2, fontSize: font.sizes.sm },
  priceRow: { marginTop: 'auto', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, gap: 4 },
  price: { flexShrink: 1, color: colors.accentText, fontSize: font.sizes.xl, fontWeight: font.weights.extrabold },
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  scrim: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(8,25,19,0.52)' },
  sheet: {
    maxWidth: 580, width: '100%', maxHeight: '100%', flexShrink: 1, backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xxxl, borderTopRightRadius: radius.xxxl,
  },
  sheetHeader: { alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10, gap: 12 },
  sheetTitle: { flex: 1, fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: colors.ink2 },
  sheetBody: { paddingHorizontal: 20, gap: 10 },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgSoft },
  section: { color: colors.sea, fontSize: font.sizes.md, fontWeight: font.weights.bold },
  fullName: { color: colors.ink, fontSize: font.sizes['5xl'], fontWeight: font.weights.extrabold },
  description: { color: colors.ink2, fontSize: font.sizes.lg, lineHeight: 23 },
  facts: { backgroundColor: colors.accentSoft, padding: 16, marginVertical: 8, borderRadius: radius.lg, gap: 16, flexWrap: 'wrap' },
  fact: { flexGrow: 1, flexBasis: 110, gap: 6 },
  factValue: { color: colors.accentText, fontSize: font.sizes['2xl'], fontWeight: font.weights.bold },
  notice: { color: colors.ink2, fontSize: font.sizes.md, lineHeight: 20 },
}));
