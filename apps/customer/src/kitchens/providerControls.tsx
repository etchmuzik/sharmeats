import { useSession } from '../store/session';
import { providerText, type ProviderLabel } from './providerCopy';

export function useProviderLanguage() {
  const locale = useSession(s => s.locale);
  return { locale, word: (key: ProviderLabel) => providerText(locale, key) };
}
