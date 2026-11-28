import { useT } from '../i18n';
import type english from '../i18n/locales/en.json';
import { useSession } from '../store/session';

type LabelSuffix<Key, Scope extends string> = Key extends `kitchens.${Scope}.${infer Label}` ? Label : never;
export type KitchenLabelFor<Scope extends 'customer' | 'provider'> = LabelSuffix<keyof typeof english, Scope>;
export type KitchenLabel = KitchenLabelFor<'customer'>;

export function useKitchenCopy() {
  const locale = useSession(s => s.locale);
  const translate = useT();
  return { locale, label: (key: KitchenLabel) => translate(`kitchens.customer.${key}`) };
}
