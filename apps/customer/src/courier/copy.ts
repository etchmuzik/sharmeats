import { useSession } from '../store/session';
import { courierCopy, type CourierLabel } from './text';

export { isCourierLabel, type CourierLabel } from './text';

export function useCourierCopy() {
  const locale = useSession(s => s.locale);
  const label = (key: CourierLabel, values: Record<string, string | number> = {}) =>
    courierCopy[locale][key].replace(/\{(\w+)\}/g, (blank, name: string) => String(values[name] ?? blank));
  return { locale, label };
}
