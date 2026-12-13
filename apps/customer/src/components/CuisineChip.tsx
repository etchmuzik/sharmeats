import { Text, View } from 'react-native';
import { CuisineArtwork, type CuisineChoice } from './CuisineArtwork';
import { font, shadow } from '../theme';
import { makeStyles } from '../themeProvider';
import { PressableScale } from './PressableScale';

type Props = { label: string; cuisine: CuisineChoice; active?: boolean; onPress: () => void };

const SIZE = 56;

export function CuisineChip({ label, cuisine, active, onPress }: Props) {
  const styles = useStyles();
  return (
    <PressableScale
      haptic="selection"
      onPress={onPress}
      accessibilityRole="button"
      aria-pressed={Boolean(active)}
      accessibilityState={{ selected: !!active }}
      accessibilityLabel={label}
      style={styles.wrap}>
      <View style={[styles.circle, active && styles.circleActive]}>
        <CuisineArtwork cuisine={cuisine} size={44} />
      </View>
      <Text numberOfLines={1} style={[styles.label, active && styles.labelActive]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { alignItems: 'center', minWidth: 72, gap: 6 },
  circle: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.soft,
  },
  circleActive: { backgroundColor: colors.seaSoft, borderColor: colors.sea, borderWidth: 2 },
  label: { fontSize: font.sizes.sm, fontWeight: font.weights.bold, color: colors.ink2, textAlign: 'center' },
  labelActive: { color: colors.sea },
}));
