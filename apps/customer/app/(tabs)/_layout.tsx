import { useState } from 'react';
import { Slot, usePathname } from 'expo-router';
import { View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TabBar } from '../../src/components/TabBar';
import { ActiveOrderBanner } from '../../src/components/ActiveOrderBanner';
import { TermsConsentGate } from '../../src/components/TermsConsentGate';
import { useThemeColors } from '../../src/themeProvider';
import { useCart } from '../../src/store/cart';
import { showsFloatingOrderBanner } from '../../src/navigation/mainNavigation';

export default function TabsLayout() {
  const pathname = usePathname();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [menuHeight, setMenuHeight] = useState(62);
  const cartLineCount = useCart((s) => s.lines.length);
  return (
    <View style={{ flex: 1 }}>
      <Slot />
      {/* Keep scrolling content visible through the menu and soften the home-indicator edge. */}
      <LinearGradient
        pointerEvents="none"
        colors={[`${colors.bg}00`, `${colors.bg}26`, `${colors.bg}BD`]}
        locations={[0, 0.68, 1]}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: Math.max(insets.bottom, 14) + menuHeight + 12,
        }}
      />
      {showsFloatingOrderBanner(pathname, cartLineCount) && <ActiveOrderBanner menuHeight={menuHeight} />}
      <TabBar onHeightChange={setMenuHeight} />
      {/* Versioned ToS consent checkpoint — overlays the app for a signed-in
          user whose recorded acceptance is missing/stale; no-op otherwise. */}
      <TermsConsentGate />
    </View>
  );
}
