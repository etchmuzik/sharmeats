import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Image } from 'react-native';
import { RestaurantThumbnail } from './RestaurantThumbnail';
import { MenuPhoto, PhotoFrame } from './MenuPhoto';
import { CuisineArtwork } from './CuisineArtwork';
import { Icon } from './Icon';

const state = vi.hoisted(() => ({ status: 'loading' }));
vi.mock('react', () => ({
  useState: () => [state.status, (status: string) => { state.status = status; }],
}));
vi.mock('react-native', () => ({ Image: 'Image', View: 'View' }));
vi.mock('../themeProvider', () => ({ useThemeColors: () => ({ bgSoft: '#fff' }) }));
vi.mock('./CuisineArtwork', () => ({ CuisineArtwork: 'CuisineArtwork' }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));

describe('restaurant and menu photos', () => {
  beforeEach(() => { state.status = 'loading'; });
  const frame = (coverImage: string) => MenuPhoto(RestaurantThumbnail({
    restaurant: { coverImage, cuisines: ['egyptian'], verticalId: 'food' }, size: 48,
  }).props);

  it('hides recycled images until the requested source loads and resets for each URL', () => {
    const instance = frame('cover');
    expect(instance.key).not.toBe(frame('new-cover').key);
    const [placeholder, image] = PhotoFrame(instance.props).props.children;
    expect(placeholder.type).toBe(CuisineArtwork);
    expect(image.type).toBe(Image);
    expect(image.props).toMatchObject({ source: { uri: 'cover' }, accessible: false, style: { opacity: 0 } });
    image.props.onLoad();
    const [hidden, loaded] = PhotoFrame(instance.props).props.children;
    expect(hidden).toBeFalsy();
    expect(loaded.props.style.opacity).toBe(1);
  });

  it('keeps cuisine artwork for failed and missing covers', () => {
    PhotoFrame(frame('cover').props).props.children[1].props.onError();
    for (const url of ['cover', '']) {
      const [fallback, photo] = PhotoFrame(frame(url).props).props.children;
      expect(photo).toBeFalsy();
      expect(fallback.type).toBe(CuisineArtwork);
      expect(fallback.props).toMatchObject({ cuisine: 'egyptian', size: 38 });
    }
  });

  it.each([['food', 'mealReady'], ['pharmacy', 'pill'], ['grocery', 'basket']] as const)(
    'uses the correct service artwork for %s without a cuisine',
    (verticalId, name) => {
      const thumb = RestaurantThumbnail({ restaurant: { coverImage: '', cuisines: [], verticalId }, size: 96 });
      const fallback = PhotoFrame(MenuPhoto(thumb.props).props).props.children[0];
      expect(fallback.type).toBe(Icon);
      expect(fallback.props).toMatchObject({ name, size: 46 });
    },
  );
});
