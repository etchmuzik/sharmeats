import type { HomeService } from './homeServices';

export type ReelChannel = HomeService | 'tour';
export const previewTabs = ['tour', 'grocery', 'pharmacy'] as const;

// Metro needs literal resource paths. Resolve just the selected pair when
// opening the player, never on the Home screen's initial render.
const media = {
  'food': () => ({
    en: require('../../assets/services/food-en.mp4'),
    ar: require('../../assets/services/food-ar.mp4'),
  }),
  'meals': () => ({
    en: require('../../assets/services/meals-en.mp4'),
    ar: require('../../assets/services/meals-ar.mp4'),
  }),
  'chef': () => ({
    en: require('../../assets/services/chef-en.mp4'),
    ar: require('../../assets/services/chef-ar.mp4'),
  }),
  'tour': () => ({
    en: require('../../assets/services/tour-en.mp4'),
    ar: require('../../assets/services/tour-ar.mp4'),
  }),
  'grocery': () => ({
    en: require('../../assets/services/grocery-en.mp4'),
    ar: require('../../assets/services/grocery-ar.mp4'),
  }),
  'match-night': () => ({
    en: require('../../assets/services/branded/match-night-en.mp4'),
    ar: require('../../assets/services/branded/match-night-ar.mp4'),
  }),
  'ice-cold': () => ({
    en: require('../../assets/services/branded/ice-cold-en.mp4'),
    ar: require('../../assets/services/branded/ice-cold-ar.mp4'),
  }),
  'breakfast': () => ({
    en: require('../../assets/services/branded/breakfast-en.mp4'),
    ar: require('../../assets/services/branded/breakfast-ar.mp4'),
  }),
  'fruit-break': () => ({
    en: require('../../assets/services/branded/fruit-break-en.mp4'),
    ar: require('../../assets/services/branded/fruit-break-ar.mp4'),
  }),
  'market-run': () => ({
    en: require('../../assets/services/branded/market-run-en.mp4'),
    ar: require('../../assets/services/branded/market-run-ar.mp4'),
  }),
  'beach-bag': () => ({
    en: require('../../assets/services/branded/beach-bag-en.mp4'),
    ar: require('../../assets/services/branded/beach-bag-ar.mp4'),
  }),
  'after-swim': () => ({
    en: require('../../assets/services/branded/after-swim-en.mp4'),
    ar: require('../../assets/services/branded/after-swim-ar.mp4'),
  }),
  'travel-essentials': () => ({
    en: require('../../assets/services/branded/travel-essentials-en.mp4'),
    ar: require('../../assets/services/branded/travel-essentials-ar.mp4'),
  }),
};

export const playlists = {
  tour: ['tour'],
  food: ['food'],
  meals: ['meals'],
  chef: ['chef'],
  grocery: ['match-night', 'ice-cold', 'breakfast', 'fruit-break', 'market-run', 'grocery'],
  pharmacy: ['beach-bag', 'after-swim', 'travel-essentials'],
} as const satisfies Record<ReelChannel, readonly (keyof typeof media)[]>;

export function reelAt(channel: ReelChannel, index: number) {
  const list = playlists[channel];
  const position = ((index % list.length) + list.length) % list.length;
  const id = list[position];
  return { id, position, count: list.length, source: media[id] };
}

// A promotional preview never grants access to an ordering route.
export function reelDestination(channel: ReelChannel, services: HomeService[]) {
  return channel !== 'tour' && services.includes(channel) ? channel : null;
}
