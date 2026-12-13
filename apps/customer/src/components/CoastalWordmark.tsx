import { useChristmas } from '../lib/useChristmas';
import { Image } from 'react-native';
import { useThemeScheme } from '../themeProvider';

export function CoastalWordmark({ compact = false }: { compact?: boolean } = {}) {
  const christmas = useChristmas();
  const dark = useThemeScheme() === 'dark';
  return (
    <Image
      accessible accessibilityLabel="Sharm Eats"
      source={christmas
        ? (dark ? require('../../assets/coastal/wordmark-green-cream.png') : require('../../assets/coastal/wordmark-green-ink.png'))
        : dark ? require('../../assets/coastal/wordmark-light.png') : require('../../assets/coastal/wordmark-dark.png')}
      resizeMode="contain" style={{ width: compact ? 98 : 132, height: 32 }}
    />
  );
}
