import type { ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useThemeColors, useThemeScheme } from '../themeProvider';

// The lit edge and the sage-to-sand field sit behind each screen. Text, photos and
// form cards keep their own contrast as the content scrolls over the background.
const washes = {
  light: {
    field: ['#CDDFC4', '#ECEEDA', '#FAF5E9', '#D6E6D9'],
    light: ['#FFF5DCC9', '#FFF5DC00', '#FFF5DC00'],
  },
  dark: {
    field: ['#23432F', '#192F25', '#101D17', '#203A2E'],
    light: ['#65754938', '#65754900', '#65754900'],
  },
} as const;

/**
 * Android draws the plain theme field instead of the two full-screen washes. With the
 * washes behind every stacked screen, the Android CI emulator (software GPU) died
 * seconds after the first screen settled; without them the native order flow passes.
 */
export function drawsCanvasWash(os: typeof Platform.OS): boolean {
  return os !== 'android';
}

export function CustomerCanvas({ children }: { children: ReactNode }) {
  const colors = useThemeColors();
  const wash = washes[useThemeScheme()];
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      {drawsCanvasWash(Platform.OS) && (
        <View pointerEvents="none" accessible={false} accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants" aria-hidden style={StyleSheet.absoluteFill}>
          <LinearGradient colors={wash.field} locations={[0, 0.32, 0.64, 1]}
            start={{ x: 0.86, y: 0 }} end={{ x: 0.22, y: 1 }} style={StyleSheet.absoluteFill} />
          <LinearGradient colors={wash.light} locations={[0, 0.62, 1]}
            start={{ x: 0, y: 0.08 }} end={{ x: 0.98, y: 0.48 }} style={StyleSheet.absoluteFill} />
        </View>
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1, minHeight: 0 } });
