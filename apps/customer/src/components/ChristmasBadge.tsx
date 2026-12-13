import { View } from 'react-native';
import { Icon } from './Icon';

export function ChristmasBadge({ name }: { name: 'gift' | 'check' }) {
  const size = name === 'gift' ? 56 : 48;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#214734',
        justifyContent: 'center', alignItems: 'center' }}>
      <Icon name={name} size={size / 2} color="#FFF7E2" />
      <View style={{ position: 'absolute', top: -5, right: -4 }}>
        <Icon name="star" size={16} color="#D4B66D" />
      </View>
      <View style={{ position: 'absolute', bottom: 2, left: -4 }}>
        <Icon name="star" size={10} color="#97B892" />
      </View>
    </View>
  );
}
