import { DiscoveryLocation } from '../../src/hooks/DiscoveryLocation';
import { TabsClearanceContext, TabsScrollContext } from '../../src/navigation/TabsScroll';
import { tabClearance } from '../../src/navigation/tabScrollState';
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
  const [compact, setCompact] = useState(false);
  const [bannerHeight, setBannerHeight] = useState(0);
  const cartLineCount = useCart((s) => s.lines.length);
  const floating = showsFloatingOrderBanner(pathname, cartLineCount);
  const clearance = tabClearance(insets.bottom, menuHeight, floating ? bannerHeight : 0);
  return (
    <View style={{ flex: 1 }}>
      <TabsScrollContext.Provider value={setCompact}>
        <TabsClearanceContext.Provider value={clearance}>
          <DiscoveryLocation><Slot /></DiscoveryLocation>
        </TabsClearanceContext.Provider>
      </TabsScrollContext.Provider>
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
      {floating && <ActiveOrderBanner menuHeight={menuHeight} onHeightChange={setBannerHeight} />}
      <TabBar compact={compact} onHeightChange={setMenuHeight} />
      {/* Versioned ToS consent checkpoint — overlays the app for a signed-in
          user whose recorded acceptance is missing/stale; no-op otherwise. */}
      <TermsConsentGate />
    </View>
  );
}
