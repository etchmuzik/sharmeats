import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Image } from 'react-native';
import { RestaurantLogo, RestaurantThumbnail } from './RestaurantThumbnail';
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

  it('shows a complete logo, falls back to the venue cover and resets on a different logo', () => {
    const card = (logo: string) => RestaurantThumbnail({
      restaurant: { logo, coverImage: 'cover', cuisines: ['pizza'], verticalId: 'food' }, size: 96,
    });
    const first = card('https://example.org/logo.png');
    expect(first.type).toBe(RestaurantLogo);
    expect(first.key).not.toBe(card('https://example.org/other.png').key);
    const render = () => RestaurantLogo(first.props) as { props: { children: { props: { onLoad: () => void; onError: () => void } } } };
    const image = render().props.children;
    expect(image.props).toMatchObject({ resizeMode: 'contain', source: { uri: first.key }, style: { opacity: 0 } });
    image.props.onLoad();
    expect(render().props.children.props).toMatchObject({ style: { opacity: 1 } });
    image.props.onError();
    expect(RestaurantLogo(first.props)).toMatchObject({ type: MenuPhoto, props: { uri: 'cover', cover: true } });
  });

  it('fits catalogue dishes without cropping, while venue covers still fill their frame', () => {
    const uri = 'https://example.org/storage/v1/object/public/catalog-media/dishes/product.png';
    const props = { uri, size: 40, style: { width: 100 } };
    expect(PhotoFrame(props).props.children[1].props.resizeMode).toBe('contain');
    expect(PhotoFrame({ ...props, cover: true }).props.children[1].props.resizeMode).toBe('cover');
    expect(PhotoFrame({ ...props, uri: 'https://example.org/photo.jpg' }).props.children[1].props.resizeMode).toBe('cover');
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
