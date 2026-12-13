import { Image } from 'react-native';
import { useThemeScheme } from '../themeProvider';

export function CoastalWordmark({ compact = false }: { compact?: boolean } = {}) {
  const dark = useThemeScheme() === 'dark';
  return (
    <Image
      accessible accessibilityLabel="Sharm Eats"
      source={dark ? require('../../assets/coastal/wordmark-green-cream.png') : require('../../assets/coastal/wordmark-green-ink.png')}
      resizeMode="contain" style={{ width: compact ? 98 : 132, height: 32 }}
    />
  );
}
