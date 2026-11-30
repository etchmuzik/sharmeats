import { useFonts } from 'expo-font';
import { Platform } from 'react-native';
import { useSession } from '../store/session';

const fonts = {
  CoastalDisplay: require('../../assets/coastal/InstrumentSerif-Regular.ttf'),
  CoastalItalic: require('../../assets/coastal/InstrumentSerif-Italic.ttf'),
};

export function useCoastalType() {
  const [ready] = useFonts(fonts);
  const locale = useSession((state) => state.locale);
  const fallback = Platform.select({ ios: 'Georgia', default: 'serif' });
  if (locale === 'ar' || locale === 'ru') return { regular: undefined, italic: undefined };
  return { regular: ready ? 'CoastalDisplay' : fallback, italic: ready ? 'CoastalItalic' : fallback };
}
