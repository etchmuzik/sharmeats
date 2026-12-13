import type { ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { useDirection } from '../lib/direction';
import { Icon, type IconAppearance, type IconName } from './Icon';

type Props = {
  icon: IconName;
  appearance?: IconAppearance;
  children: ReactNode;
  size?: number;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
};

/** The visible text supplies the accessible name. The icon mirrors its position in Arabic. */
export function IconLabel({ icon, children, size = 16, appearance, style, numberOfLines }: Props) {
  const dir = useDirection();
  const color = StyleSheet.flatten(style)?.color;
  return (
    <View style={[styles.row, dir.row]}>
      <Icon name={icon} size={size} appearance={appearance} color={typeof color === 'string' ? color : undefined} />
      <Text numberOfLines={numberOfLines} style={[styles.text, dir.text, style]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', gap: 6, flexShrink: 1 },
  text: { flexShrink: 1 },
});
