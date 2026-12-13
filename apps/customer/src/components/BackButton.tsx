import { Platform, StyleSheet } from 'react-native';
import type { Href } from 'expo-router';
import { makeStyles, useThemeColors } from '../themeProvider';
import { useGoBack } from '../lib/navigation';
import { useDirection } from '../lib/direction';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { PressableScale } from './PressableScale';
import { GlassControl } from './GlassSurface';

type Props = {
  size?: number;
  onPress?: () => void;
  /** Where to land if there is no screen to pop back to (deep link / first route). */
  fallback?: Href;
  accessibilityLabel?: string;
  tint?: 'dark' | 'light';
  /** Use a dark scrim over photos and a theme-aware material in navigation. */
  material?: 'solid' | 'glass' | 'toolbar';
};

export function BackButton({
  size = 38,
  onPress,
  fallback,
  accessibilityLabel,
  tint = 'dark',
  material = Platform.OS === 'ios' && tint === 'dark' ? 'toolbar' : 'solid',
}: Props) {
  const colors = useThemeColors();
  const styles = useStyles();
  const goBack = useGoBack(fallback);
  const dir = useDirection();
  const t = useT();
  const resolvedAccessibilityLabel = accessibilityLabel ?? t('common.back');
  // Keep the visual circle at `size` but guarantee a >=44pt effective tap target (HIG minimum).
  const slop = Math.max(4, Math.ceil((44 - size) / 2));
  const handlePress = () => {
    if (onPress) onPress();
    else goBack();
  };

  if (material !== 'solid') {
    const overlay = material === 'glass';
    // Over a photo or map the theme is irrelevant — the ground is the image.
    // Fixed dark glass + near-white glyph stays legible on any photo in both
    // themes; a theme-following glyph went invisible in light mode.
    return (
      <GlassControl
        size={Math.max(44, size)}
        role={overlay ? 'overlayControl' : 'toolbar'}
        tone={overlay ? 'dark' : undefined}
        hitSlop={slop}
        haptic="tap"
        onPress={handlePress}
        accessibilityLabel={resolvedAccessibilityLabel}>
        <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={22} color={overlay ? colors.onAccent : colors.ink} />
      </GlassControl>
    );
  }

  return (
    <PressableScale
      haptic="tap"
      hitSlop={slop}
      onPress={handlePress}
      accessibilityLabel={resolvedAccessibilityLabel}
      accessibilityRole="button"
      style={[
        styles.btn,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: tint === 'dark' ? colors.sand : 'rgba(255,255,255,0.95)',
        },
      ]}>
      {/* Chevron points toward "back" in the current reading direction. */}
      <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={22} color={colors.ink} />
    </PressableScale>
  );
}

const useStyles = makeStyles((colors) => ({
  btn: { alignItems: 'center', justifyContent: 'center' },
}));
