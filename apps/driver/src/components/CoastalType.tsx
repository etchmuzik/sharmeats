import { createContext, useContext, type ReactNode } from 'react';
import { Image, Text, type TextProps } from 'react-native';
import { useFonts } from 'expo-font';
import { useThemeScheme } from '../themeProvider';
import { useI18n } from '../i18n-context';

const Ready = createContext(false);
const fonts = { CoastalEditorial: require('../../assets/coastal/InstrumentSerif-Regular.ttf') };

export function CoastalTypeProvider({ children }: { children: ReactNode }) {
  const [ready] = useFonts(fonts);
  return <Ready.Provider value={ready}>{children}</Ready.Provider>;
}

export function EditorialTitle({ children, style, ...props }: TextProps) {
  const ready = useContext(Ready);
  const { locale } = useI18n();
  // Keep the system Arabic face for connected letterforms and mixed-script kitchen names.
  const arabic = locale === 'ar' || (typeof children === 'string' && /[\u0600-\u06ff]/.test(children));
  return (
    <Text {...props} style={[style, arabic ? { fontWeight: '700', letterSpacing: 0 } :
      ready ? { fontFamily: 'CoastalEditorial', fontWeight: '400', letterSpacing: -0.3 } : undefined]}>
      {children}
    </Text>
  );
}

export function CoastalWordmark({ inverted = false }: { inverted?: boolean }) {
  const dark = useThemeScheme() === 'dark';
  return (
    <Image accessible accessibilityLabel="Sharm Eats" resizeMode="contain"
      source={inverted || dark ? require('../../assets/coastal/wordmark-light.png') : require('../../assets/coastal/wordmark-dark.png')}
      style={{ width: 130, height: 31, maxWidth: '100%' }}
    />
  );
}
