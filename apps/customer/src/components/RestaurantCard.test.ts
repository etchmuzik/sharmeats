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
  expect(body.props.accessibilityLabel).toBe('Example, Italian, restaurant.closed');
  expect(visibleContent(card).filter(text => !['View', 'Text'].includes(text))).toEqual([
    'PressableScale', 'RestaurantThumbnail', 'Example', 'Italian', 'restaurant.closed',
  ]);
  body.props.onPress();
  expect(push).toHaveBeenCalledWith('/restaurant/' + venue.id);
});

it('shows the same card and accessible label for a managed branch and a standard restaurant', () => {
  const standard = RestaurantCard({ restaurant: { ...venue, id: 'partner', isOwnBrand: false } });
  const managed = RestaurantCard({ restaurant: { ...venue, isOwnBrand: false } });
  expect(visibleContent(managed)).toEqual(visibleContent(standard));
  expect(visibleContent(managed)).toEqual(expect.arrayContaining(['journey.prep', 'Special offer']));
  expect(managed.props.children[0].props.accessibilityLabel).toEqual(standard.props.children[0].props.accessibilityLabel);
});

it('keeps any sponsored label without presenting the restaurant as a Sharm Eats store', () => {
  const card = RestaurantCard({ restaurant: { ...venue, isOwnBrand: true }, sponsored: true });
  expect(visibleContent(card)).toContain('restaurant.sponsored');
  expect(visibleContent(card)).not.toContain('OwnBrandBadge');
  expect(card.props.children[0].props.accessibilityLabel).toContain('restaurant.sponsored');
});

it('shows and announces one availability status without internal routing or ownership badges', () => {
  for (const [changes, key] of [
    [{ isOpen: false }, 'restaurant.closed'],
    [{ isOpen: true, isOpen24h: false }, 'restaurant.open'],
    [{ isOpen: true, isOpen24h: true }, 'restaurant.open24h'],
    [{ availability: null }, 'restaurant.availabilityUnknown'],
  ] as const) {
    const card = RestaurantCard({ restaurant: { ...venue, ...changes, isOwnBrand: true } });
    const text = visibleContent(card);
    expect(text.filter(s => s === key)).toHaveLength(1);
    expect(card.props.children[0].props.accessibilityLabel).toContain(key);
    expect(text).not.toContain('purchase.paused');
    expect(text).not.toContain('restaurant.ownStore');
  }
});

it('omits zero ratings and never offers prep estimates or promotions while closed', () => {
  const unrated = RestaurantCard({ restaurant: { ...venue, ratingCount: 0, rating: 0 } });
  expect(unrated.props.children[0].props.accessibilityLabel).not.toContain('restaurant.ratings');
  expect(visibleContent(unrated)).toContain('journey.prep');
  for (const state of [{ isOpen: false }, { availability: null }]) {
    const card = RestaurantCard({ restaurant: { ...venue, ratingCount: 2, ...state } });
    expect(card.props.children[0].props.accessibilityLabel).not.toContain('restaurant.ratings');
    expect(visibleContent(card)).not.toContain('journey.prep');
    expect(visibleContent(card)).not.toContain('Special offer');
  }
});
