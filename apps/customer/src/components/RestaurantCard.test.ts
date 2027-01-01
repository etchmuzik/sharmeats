import { Children, isValidElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { RESTAURANTS } from '../data/mock/restaurants';
import { RestaurantCard } from './RestaurantCard';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text', View: 'View' }));
vi.mock('../themeProvider', () => ({ makeStyles: () => () => ({}), useThemeColors: () => ({}) }));
vi.mock('../store/session', () => ({ useSession: () => 'en' }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({}) }));
vi.mock('../lib/favorites', () => ({ useFavorite: () => ({}) }));
vi.mock('../lib/catalogLanguage', () => ({
  restaurantCuisineLabel: () => 'Italian', restaurantPromotionLabel: (promo: string) => promo,
}));
vi.mock('../i18n', () => ({ useT: () => (key: string) => key }));
vi.mock('../haptics', () => ({ selection: vi.fn() }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));
vi.mock('./IconLabel', () => ({ IconLabel: 'IconLabel' }));
vi.mock('./RestaurantThumbnail', () => ({ RestaurantThumbnail: 'RestaurantThumbnail' }));
vi.mock('./PressableScale', () => ({ PressableScale: 'PressableScale' }));
vi.mock('./OwnBrandBadge', () => ({ OwnBrandBadge: 'OwnBrandBadge' }));
vi.mock('./PurchaseNotice', () => ({ PurchaseNotice: 'PurchaseNotice' }));

function visibleContent(node: ReactNode): string[] {
  const content: string[] = [];
  Children.forEach(node, child => {
    if (typeof child === 'string') content.push(child);
    if (isValidElement<{ children?: ReactNode }>(child)) {
      content.push(String(child.type), ...visibleContent(child.props.children));
    }
  });
  return content;
}

const venue = {
  ...RESTAURANTS[0], id: '783ea071-1baa-511e-877b-0ab3f66b448b', name: 'Example',
  promo: 'Special offer', isOpen: true, isOpen24h: true, availability: undefined,
};

it('opens a guide without showing or announcing delivery, purchasing or favorite controls', () => {
  const restaurant = { ...venue, menuOnly: true };
  const card = RestaurantCard({ restaurant });
  const [body] = card.props.children;
  expect(body.props.accessibilityLabel).toBe('Example, Italian, restaurant.menuOnly');
  expect(visibleContent(card).filter(text => !['View', 'Text'].includes(text))).toEqual([
    'PressableScale', 'RestaurantThumbnail', 'Example', 'Italian', 'restaurant.menuOnly',
  ]);
  body.props.onPress();
  expect(push).toHaveBeenCalledWith('/restaurant/' + venue.id);
});

it('preserves service disclosure and metrics on a regular purchase card', () => {
  const card = RestaurantCard({ restaurant: venue });
  expect(visibleContent(card)).toEqual(expect.arrayContaining(['PurchaseNotice', 'journey.prep', 'Special offer']));
  expect(card.props.children[0].props.accessibilityLabel).toContain('purchase.badge');
});
