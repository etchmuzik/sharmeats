import { createElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { StoreProductCard, StoreProductDetails } from './StoreProductCard';

const { renderToStaticMarkup }: { renderToStaticMarkup: (element: ReactNode) => string } = require('react-dom/server');
const state = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('react-native', () => {
  const container = ({ children }: { children: ReactNode }) => children;
  return {
    View: container, Text: container, ScrollView: container, Modal: container,
    Image: ({ resizeMode }: { resizeMode: string }) => resizeMode,
    Pressable: ({ children, accessibilityLabel }: { children: ReactNode; accessibilityLabel: string }) =>
      createElement('button', { 'aria-label': accessibilityLabel }, children),
  };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('../themeProvider', () => ({ makeStyles: () => () => ({}), useThemeColors: () => ({}) }));
vi.mock('../store/session', () => ({ useSession: () => state.locale }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({ isRtl: state.locale === 'ar' }) }));
vi.mock('../i18n', () => ({ useT: () => (key: string) => key }));
vi.mock('./StoreBrand', () => ({ StoreBrand: ({store}: {store: string}) => 'mark-' + store }));
vi.mock('./Icon', () => ({ Icon: () => null }));

const product = {
  name: 'Sensitive skin wash', sku: 'wash', unit: '250 ml', priceEgp: 170, image: 'photo',
  section: 'Face care', sectionAr: 'عناية بالوجه',
  description: 'Gentle face wash', descriptionAr: 'غسول لطيف للوجه',
};

it('labels a whole product photo with the pack and reference price and falls back on missing photos', () => {
  state.locale = 'en';
  const card = (image: string) => renderToStaticMarkup(createElement(StoreProductCard, {
    product: { ...product, image }, store: 'pharmacy', width: 170, onOpen: vi.fn(),
  }));
  expect(card('photo')).toContain('aria-label="Sensitive skin wash, 250 ml, retail.price, EGP 170"');
  expect(card('photo')).toContain('contain');
  expect(card('')).toContain('retail.noPhoto');
  expect(card('')).toContain('mark-pharmacy');
  expect(card('photo')).not.toContain('mark-pharmacy');
});

it('shows Arabic product facts with a reference price and no operational banner in the detail sheet', () => {
  state.locale = 'ar';
  const close = vi.fn();
  const props = { product, store: 'pharmacy' as const, onClose: close };
  const sheet = renderToStaticMarkup(createElement(StoreProductDetails, props));
  for (const value of [product.name, '250 مل', product.sectionAr, product.descriptionAr, 'retail.price']) {
    expect(sheet).toContain(value);
  }
  expect(sheet).not.toContain('retail.notice');
  expect(sheet).not.toContain('retail.pharmacy');
  expect(sheet).not.toContain(product.description);
  expect(sheet.match(/aria-label="[^"]+"/g)).toEqual(['aria-label="retail.close"']);
  StoreProductDetails(props).props.onRequestClose();
  expect(close).toHaveBeenCalledOnce();
});
