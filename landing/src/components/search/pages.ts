import { catalogMeta, restaurantSlugs } from './Catalog';
import { guideMeta, pilots } from './guideData';
import type { Lang } from './routes';

export const searchPaths = [
  '',
  'delivery-areas',
  'hotel-delivery',
  'restaurants',
  'how-it-works',
  ...Object.keys(pilots).map((slug) => 'areas/' + slug),
  ...restaurantSlugs.map((slug) => 'restaurants/' + slug),
];
export const publicPaths = [...searchPaths, 'order', 'cook'];

export function pageInfo(lang: Lang, path: string) {
  if (path === 'restaurants' || path.startsWith('restaurants/')) {
    return catalogMeta(lang, path.split('/')[1]);
  }
  const guide = guideMeta(lang, path);
  return { title: guide.title, description: guide.summary };
}
