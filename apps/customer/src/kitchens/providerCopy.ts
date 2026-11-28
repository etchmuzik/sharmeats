import { translateForLocale } from '../i18n';
import type { Locale } from '../store/session';
import type { KitchenLabelFor } from './copy';

export type ProviderLabel = KitchenLabelFor<'provider'>;
export const providerText = (locale: Locale, key: ProviderLabel) =>
  translateForLocale(locale, `kitchens.provider.${key}`);
