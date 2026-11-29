import { Text, View } from 'react-native';
import { useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

export function DriverBrand({ inverted = false }: { inverted?: boolean }) {
  const colors = useThemeColors();
  const foreground = inverted ? colors.onHarbor : colors.ink;
  return (
    <View accessible accessibilityLabel="Sharm Eats" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, direction: 'ltr' }}>
      <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: inverted ? colors.onHarbor : colors.harbor }}>
        <Icon name="navigate" size={17} color={inverted ? colors.harbor : colors.onHarbor} />
      </View>
      <Text style={{ color: foreground, fontSize: 19, fontWeight: '800', letterSpacing: -0.7 }}>Sharm Eats</Text>
    </View>
  );
}
