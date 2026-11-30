import { Image } from 'react-native';
import { useThemeScheme } from '../themeProvider';

export function CoastalWordmark() {
  const dark = useThemeScheme() === 'dark';
  return (
    <Image
      accessible accessibilityLabel="Sharm Eats"
      source={dark ? require('../../assets/coastal/wordmark-light.png') : require('../../assets/coastal/wordmark-dark.png')}
      resizeMode="contain" style={{ width: 132, height: 32 }}
    />
  );
}
